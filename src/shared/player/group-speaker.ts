/**
 * Plays a timed provider (ElevenLabs) in the player frame, while the engine
 * still drives it sentence by sentence.
 *
 * - Requests cover groups of consecutive sentences (synthesis-groups.ts).
 *   While one group plays, the next one is fetched (`lookahead` groups).
 * - Each group's audio is read in full into a Blob and played through its
 *   own `HTMLAudioElement` from an object URL. Word timings only arrive when
 *   the stream ends, so streaming the audio through MediaSource would start
 *   playback before the highlight could follow it. A Blob also seeks exactly
 *   for pause and seek, and plays MP3 the same way in Chrome and Firefox.
 *   The first group of a run is one sentence, which keeps the wait short.
 * - `sentence-start` fires when playback reaches a sentence's first word and
 *   `word-boundary` as each word starts, with offsets relative to the
 *   sentence.
 * - `cancel` (stop, seek, load) and `pause` abort requests in flight. Groups
 *   already fetched stay cached, so resuming or seeking back into them
 *   doesn't synthesize again. `pause` also remembers the audio position, and
 *   the next `speak` of that sentence resumes from it.
 * - Speed is the audio's `playbackRate`, set on every group's element and
 *   changed live on all of them. Timings come from `currentTime`, which is
 *   media time, so the highlight keeps pace at any rate without rescaling.
 */
import type { TTSProvider, TimingMark } from '../providers/types';
import { classifyProviderError, type ProviderFailure } from './provider-errors';
import type { SentenceSpeaker, SpeakCallbacks } from './speakers';
import {
  MAX_GROUP_CHARS,
  buildCues,
  buildGroup,
  groupBudget,
  groupEnd,
  type SentenceCue,
  type SentenceGroup,
} from './synthesis-groups';

/** The parts of `HTMLAudioElement` the speaker uses. */
export interface AudioLike {
  src: string;
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  preload: string;
  playbackRate: number;
  /** Loading a new `src` resets `playbackRate` to this. */
  defaultPlaybackRate: number;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  removeAttribute(name: string): void;
  addEventListener(type: 'ended' | 'error' | 'timeupdate' | 'loadedmetadata', listener: () => void): void;
  removeEventListener(type: 'ended' | 'error' | 'timeupdate' | 'loadedmetadata', listener: () => void): void;
}

export interface SynthesizedAudio {
  blob: Blob;
  /** Word timings into the request text, or null when the provider gave none. */
  marks: TimingMark[] | null;
}

export type SynthesizeGroup = (text: string, signal: AbortSignal) => Promise<SynthesizedAudio>;

export interface GroupSpeakerOptions {
  sentences: readonly string[];
  synthesize: SynthesizeGroup;
  createAudio: () => AudioLike;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  /** Largest group, in chars. */
  maxChars?: number;
  /** How often to check the playback position while playing. */
  tickMs?: number;
  /** Waits before each retry of a network error, 5xx or rate limit. */
  retryDelaysMs?: readonly number[];
  /** Fetched groups kept for seeking back, besides the current and next one. */
  cacheSize?: number;
  /** Playback rate of every group's audio. */
  rate?: number;
  /**
   * Groups fetched ahead of the one playing. One suits ElevenLabs, whose
   * groups grow. The built-in voice makes one sentence per request on this
   * computer, so a short sentence before a long one needs two.
   */
  lookahead?: number;
}

const DEFAULT_TICK_MS = 40;
const DEFAULT_RETRY_DELAYS_MS = [800, 2_400];
const DEFAULT_CACHE_SIZE = 3;
const DEFAULT_LOOKAHEAD = 1;
/** Timer and `currentTime` granularity. */
const EPSILON_S = 0.01;

interface Entry {
  group: SentenceGroup;
  /** Position in the playback run that requested it (see groupBudget). */
  step: number;
  controller: AbortController;
  status: 'loading' | 'ready' | 'failed';
  /** Settles once the request succeeds or fails. Never rejects. */
  done: Promise<void>;
  failure?: ProviderFailure;
  url?: string;
  audio?: AudioLike;
  marks: TimingMark[] | null;
  cues?: SentenceCue[];
  /** No speakable text: every sentence starts and ends at once. */
  silent: boolean;
  ended: boolean;
  lastUsed: number;
}

interface Current {
  entry: Entry;
  index: number;
  cb: SpeakCallbacks;
  started: boolean;
  wordCursor: number;
  /** True once `play()` resolved for this sentence's audio. */
  playing: boolean;
  /** Set when this sentence ended; the engine's next `speak` continues the same audio. */
  awaiting: number | null;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true },
    );
  });
}

export class GroupSpeaker implements SentenceSpeaker {
  readonly #o: Required<Omit<GroupSpeakerOptions, 'createObjectURL' | 'revokeObjectURL'>> &
    Pick<GroupSpeakerOptions, 'createObjectURL' | 'revokeObjectURL'>;
  /** Keyed by the group's first sentence. */
  readonly #entries = new Map<number, Entry>();
  #current: Current | null = null;
  #token = 0;
  #pausedAt: { index: number; time: number } | null = null;
  #timer: ReturnType<typeof setInterval> | undefined;
  #uses = 0;
  #rate: number;

  constructor(options: GroupSpeakerOptions) {
    this.#o = {
      maxChars: MAX_GROUP_CHARS,
      tickMs: DEFAULT_TICK_MS,
      retryDelaysMs: DEFAULT_RETRY_DELAYS_MS,
      cacheSize: DEFAULT_CACHE_SIZE,
      lookahead: DEFAULT_LOOKAHEAD,
      rate: 1,
      ...options,
    };
    this.#rate = this.#o.rate;
  }

  /** Applies at once to the audio playing now and to every fetched group. */
  setRate(rate: number): void {
    this.#rate = rate;
    for (const entry of this.#entries.values()) if (entry.audio) this.#applyRate(entry.audio);
  }

  #applyRate(audio: AudioLike): void {
    audio.defaultPlaybackRate = this.#rate;
    audio.playbackRate = this.#rate;
  }

  speak(_text: string, cb: SpeakCallbacks, index?: number): void {
    const count = this.#o.sentences.length;
    if (index === undefined || !Number.isInteger(index) || index < 0 || index >= count) {
      cb.onError('provider-error', `no sentence at index ${String(index)}`);
      return;
    }

    // The previous sentence just ended and this one follows it in the same audio.
    const previous = this.#current;
    if (previous && previous.awaiting === index && this.#contains(previous.entry, index)) {
      this.#current = { ...previous, index, cb, started: false, wordCursor: 0, awaiting: null };
      this.#tick();
      return;
    }

    this.#stopPlayback();
    const token = ++this.#token;
    const resumeAt = this.#pausedAt?.index === index ? this.#pausedAt.time : null;
    this.#pausedAt = null;

    const entry = this.#entryContaining(index) ?? this.#request(index, index + 1, 0);
    const current: Current = { entry, index, cb, started: false, wordCursor: 0, playing: false, awaiting: null };
    this.#current = current;
    entry.lastUsed = ++this.#uses;
    this.#prefetchAfter(entry);
    this.#prune(entry);

    void entry.done.then(() => {
      if (token !== this.#token) return;
      if (entry.status === 'failed') {
        this.#current = null;
        this.#entries.delete(entry.group.start);
        const failure = entry.failure!;
        cb.onError(failure.code, failure.message);
        return;
      }
      void this.#startAudio(current, resumeAt, token);
    });
  }

  /** A seek or a new load. Requests in flight are aborted; fetched groups stay cached. */
  cancel(): void {
    this.#pausedAt = null;
    this.#halt();
  }

  /** Like cancel, and the next `speak` of this sentence resumes where the audio stopped. */
  pause(): void {
    const current = this.#current;
    const audio = current?.entry.audio;
    const time = current?.playing && audio && !current.entry.ended ? audio.currentTime : null;
    this.#halt();
    this.#pausedAt = current && time !== null ? { index: current.index, time } : null;
  }

  /** Cancels and frees every fetched group. The speaker can't be used afterwards. */
  dispose(): void {
    this.cancel();
    for (const entry of this.#entries.values()) this.#release(entry);
    this.#entries.clear();
  }

  #halt(): void {
    this.#token++;
    this.#stopPlayback();
    for (const [start, entry] of this.#entries) {
      if (entry.status !== 'loading') continue;
      entry.controller.abort();
      this.#entries.delete(start);
    }
  }

  #stopPlayback(): void {
    const audio = this.#current?.entry.audio;
    if (audio && !audio.paused) audio.pause();
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#current = null;
  }

  #contains(entry: Entry, index: number): boolean {
    return entry.group.start <= index && index < entry.group.end;
  }

  #entryContaining(index: number): Entry | null {
    for (const [start, entry] of this.#entries) {
      if (!this.#contains(entry, index)) continue;
      if (entry.status !== 'failed') return entry;
      // A failed prefetch gets another try now that it is needed.
      this.#release(entry);
      this.#entries.delete(start);
    }
    return null;
  }

  /** Fetches the `lookahead` groups after `entry`, skipping any already cached or in flight. */
  #prefetchAfter(entry: Entry): void {
    let previous = entry;
    for (let i = 0; i < this.#o.lookahead; i++) {
      const start = previous.group.end;
      if (start >= this.#o.sentences.length) return;
      const step = previous.step + 1;
      previous =
        this.#entryContaining(start) ??
        this.#request(start, groupEnd(this.#o.sentences, start, groupBudget(step, this.#o.maxChars)), step);
    }
  }

  #request(start: number, wantedEnd: number, step: number): Entry {
    // Stop before a cached group so groups never overlap.
    let end = wantedEnd;
    for (const other of this.#entries.keys()) if (other > start && other < end) end = other;
    const group = buildGroup(this.#o.sentences, start, end);
    const controller = new AbortController();
    const entry: Entry = {
      group,
      step,
      controller,
      status: 'loading',
      done: Promise.resolve(),
      marks: null,
      silent: group.text.trim() === '',
      ended: false,
      lastUsed: ++this.#uses,
    };
    entry.done = this.#load(entry);
    this.#entries.set(start, entry);
    return entry;
  }

  async #load(entry: Entry): Promise<void> {
    if (entry.silent) {
      entry.cues = entry.group.offsets.map(() => ({ start: 0, seek: 0, words: [] }));
      entry.status = 'ready';
      return;
    }
    try {
      const { blob, marks } = await this.#withRetry(entry);
      const audio = this.#o.createAudio();
      audio.preload = 'auto';
      entry.url = (this.#o.createObjectURL ?? URL.createObjectURL)(blob);
      audio.src = entry.url;
      this.#applyRate(audio);
      entry.audio = audio;
      entry.marks = marks;
      if (marks) entry.cues = buildCues(entry.group, this.#o.sentences, marks);
      audio.addEventListener('ended', () => this.#onEnded(entry));
      audio.addEventListener('error', () => this.#onAudioError(entry));
      audio.addEventListener('timeupdate', () => {
        if (this.#current?.entry === entry) this.#tick();
      });
      entry.status = 'ready';
    } catch (error) {
      entry.status = 'failed';
      entry.failure = classifyProviderError(error) ?? { code: 'provider-error', message: 'cancelled', retryable: false };
    }
  }

  async #withRetry(entry: Entry): Promise<SynthesizedAudio> {
    const { signal } = entry.controller;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#o.synthesize(entry.group.text, signal);
      } catch (error) {
        const failure = classifyProviderError(error);
        const delay = this.#o.retryDelaysMs[attempt];
        if (!failure?.retryable || delay === undefined || signal.aborted) throw error;
        await sleep(delay, signal);
      }
    }
  }

  /** Keeps the current group and the `lookahead` after it, plus a few recent fetched ones; frees the rest. */
  #prune(current: Entry): void {
    const keep = new Set<Entry>([current]);
    let cursor = current;
    for (let i = 0; i < this.#o.lookahead; i++) {
      const next = [...this.#entries.values()].find((entry) => this.#contains(entry, cursor.group.end));
      if (!next) break;
      keep.add(next);
      cursor = next;
    }
    const others = [...this.#entries.values()]
      .filter((e) => !keep.has(e) && e.status === 'ready')
      .sort((a, b) => b.lastUsed - a.lastUsed)
      .slice(0, this.#o.cacheSize);
    for (const entry of others) keep.add(entry);
    for (const [start, entry] of this.#entries) {
      if (keep.has(entry)) continue;
      entry.controller.abort();
      this.#release(entry);
      this.#entries.delete(start);
    }
  }

  #release(entry: Entry): void {
    if (entry.audio) {
      entry.audio.pause();
      entry.audio.removeAttribute('src');
      entry.audio.load();
      entry.audio = undefined;
    }
    if (entry.url) (this.#o.revokeObjectURL ?? URL.revokeObjectURL)(entry.url);
    entry.url = undefined;
  }

  /** Cues need the duration when the provider gave no timings. */
  #cues(entry: Entry): SentenceCue[] | undefined {
    if (!entry.cues && entry.audio && Number.isFinite(entry.audio.duration)) {
      entry.cues = buildCues(entry.group, this.#o.sentences, null, entry.audio.duration);
    }
    return entry.cues;
  }

  async #startAudio(current: Current, resumeAt: number | null, token: number): Promise<void> {
    const { entry, index, cb } = current;
    const audio = entry.audio;
    if (!audio) {
      current.playing = true;
      this.#startTimer();
      this.#tick();
      return;
    }
    if (!this.#cues(entry)) {
      await new Promise<void>((resolve) => {
        const done = () => {
          audio.removeEventListener('loadedmetadata', done);
          audio.removeEventListener('error', done);
          resolve();
        };
        audio.addEventListener('loadedmetadata', done);
        audio.addEventListener('error', done);
      });
      if (token !== this.#token) return;
    }
    const cue = this.#cues(entry)?.[index - entry.group.start];
    audio.currentTime = resumeAt ?? cue?.seek ?? 0;
    this.#applyRate(audio);
    entry.ended = false;
    try {
      await audio.play();
    } catch (error) {
      if (token !== this.#token) return;
      this.#current = null;
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        cb.onError('audio-blocked', 'Click Play in the player to start the audio.');
      } else {
        cb.onError('audio-error', 'The audio could not be played.');
      }
      return;
    }
    if (token !== this.#token) {
      audio.pause();
      return;
    }
    current.playing = true;
    this.#startTimer();
    this.#tick();
  }

  #startTimer(): void {
    clearInterval(this.#timer);
    this.#timer = setInterval(() => this.#tick(), this.#o.tickMs);
  }

  #tick(): void {
    const current = this.#current;
    if (!current || !current.playing || current.awaiting !== null) return;
    const { entry } = current;
    const cues = this.#cues(entry);
    if (!cues) return;
    const local = current.index - entry.group.start;
    const cue = cues[local]!;
    const finishedAudio = entry.silent || entry.ended;
    const t = finishedAudio ? Number.POSITIVE_INFINITY : entry.audio!.currentTime + EPSILON_S;

    if (!current.started) {
      if (t < cue.start) return;
      current.started = true;
      current.cb.onStart();
      if (this.#current !== current) return;
    }

    // Report only the latest word reached, so a late tick doesn't send a burst.
    let latest = -1;
    while (current.wordCursor < cue.words.length && cue.words[current.wordCursor]!.t0 <= t) {
      latest = current.wordCursor++;
    }
    if (latest >= 0 && !finishedAudio) {
      const word = cue.words[latest]!;
      current.cb.onBoundary(word.charIndex, word.charLength);
      if (this.#current !== current) return;
    }

    const next = cues[local + 1];
    if (next ? t >= next.start : finishedAudio) {
      current.awaiting = current.index + 1;
      // The engine calls speak(index + 1) from here, or nothing after the last sentence.
      current.cb.onEnd();
      if (this.#current === current && finishedAudio) this.#stopPlayback();
    }
  }

  #onEnded(entry: Entry): void {
    entry.ended = true;
    if (this.#current?.entry === entry) this.#tick();
  }

  #onAudioError(entry: Entry): void {
    const current = this.#current;
    if (current?.entry !== entry) {
      // A prefetched group that can't play gets fetched again when needed.
      entry.status = 'failed';
      entry.failure = { code: 'audio-error', message: 'The audio could not be played.', retryable: false };
      return;
    }
    this.#stopPlayback();
    this.#token++;
    this.#entries.delete(entry.group.start);
    this.#release(entry);
    current.cb.onError('audio-error', 'The audio could not be played.');
  }
}

/** Reads a synthesis result in full: the audio as one Blob, plus the word timings. */
export function providerSynthesizer(
  provider: TTSProvider,
  voice: { voiceId: string; modelId?: string },
): SynthesizeGroup {
  return async (text, signal) => {
    const result = await provider.synthesize({ text, voiceId: voice.voiceId, modelId: voice.modelId, style: {}, signal });
    const audio =
      result.audio instanceof Blob
        ? Promise.resolve(result.audio)
        : new Response(result.audio).arrayBuffer().then((bytes) => new Blob([bytes], { type: result.mimeType }));
    const [blob, marks] = await Promise.all([audio, result.timings]);
    return { blob, marks };
  };
}
