/**
 * Sentence speakers: speak one sentence and report start, word boundaries,
 * end and errors. The engine chains them sentence by sentence.
 */
import type { PlayerErrorCode } from './protocol';

/** Errors a speaker can report. The engine adds `not-loaded` and `speech-unsupported`. */
export type SpeakerErrorCode = Exclude<PlayerErrorCode, 'not-loaded' | 'speech-unsupported'>;

export interface SpeakCallbacks {
  onStart(): void;
  /** Offsets relative to the sentence text. */
  onBoundary(charIndex: number, charLength: number): void;
  onEnd(): void;
  onError(code: SpeakerErrorCode, message: string): void;
}

export interface SentenceSpeaker {
  /**
   * `index` is the sentence's position in the loaded list. Speakers that
   * synthesize several sentences per request (ElevenLabs) need it.
   */
  speak(text: string, callbacks: SpeakCallbacks, index?: number): void;
  /** Stops the current sentence. Its callbacks never fire afterwards. */
  cancel(): void;
  /**
   * Optional. Like `cancel`, but the speaker may resume the same sentence
   * from where it stopped on the next `speak` of that index.
   */
  pause?(): void;
}

/** Length of the word at `charIndex`, for engines that report no charLength. */
export function wordLengthAt(text: string, charIndex: number): number {
  const match = /^\S+/.exec(text.slice(charIndex));
  return match ? match[0].replace(/[.,;:!?"'”’)\]]+$/u, '').length || match[0].length : 0;
}

type Timer = ReturnType<typeof setTimeout>;

export interface WebSpeechOptions {
  lang: string;
  rate?: number;
  /** The user's voice from settings, used when it speaks the page's language. */
  voiceURI?: string | null;
  /** No `start` within this time counts as a failure (no voices, no engine). */
  startTimeoutMs?: number;
  /** How long the first sentence waits for an empty voice list to fill. */
  voiceWaitMs?: number;
}

const DEFAULT_START_TIMEOUT_MS = 5_000;
const DEFAULT_VOICE_WAIT_MS = 1_500;
const IGNORED_SPEECH_ERRORS = new Set(['interrupted', 'canceled']);

/**
 * `speechSynthesis`, one utterance per sentence. Pause cancels the utterance
 * and resume restarts the sentence: `speechSynthesis.pause()` is unreliable
 * across engines, and restarting keeps the highlight and audio in step.
 */
export class WebSpeechSpeaker implements SentenceSpeaker {
  #token = 0;
  // Holding the utterance stops Chrome from garbage-collecting it mid-speech,
  // which drops its events.
  #current: SpeechSynthesisUtterance | null = null;
  #startTimer: Timer | undefined;
  // Once a matching voice is found, it stays for the session, so the voice
  // doesn't change mid-article. Until then each sentence looks again.
  #voice: SpeechSynthesisVoice | undefined;
  // Only the first sentence waits for voices; later ones check without waiting.
  #voiceWait: Promise<void> | undefined;
  #voiceWaitDone = false;

  constructor(
    private readonly synth: SpeechSynthesis,
    private readonly Utterance: typeof SpeechSynthesisUtterance,
    private readonly options: WebSpeechOptions,
  ) {}

  speak(text: string, cb: SpeakCallbacks): void {
    this.cancel();
    const token = ++this.#token;
    if (!this.#voice && !this.#voiceWaitDone && this.synth.getVoices().length === 0) {
      // Firefox fills the voice list after the first getVoices() call.
      // Speaking now would use the engine's default voice, often eSpeak on Linux.
      this.#voiceWait ??= waitForVoices(
        this.synth,
        this.options.voiceWaitMs ?? DEFAULT_VOICE_WAIT_MS,
      ).then(() => {
        this.#voiceWaitDone = true;
      });
      void this.#voiceWait.then(() => {
        if (token === this.#token) this.#utter(text, cb, token);
      });
      return;
    }
    this.#utter(text, cb, token);
  }

  #utter(text: string, cb: SpeakCallbacks, token: number): void {
    const live = () => token === this.#token;
    const utterance = new this.Utterance(text);
    utterance.lang = this.options.lang;
    utterance.rate = this.options.rate ?? 1;
    this.#voice ??= pickVoice(this.synth.getVoices(), this.options.lang, this.options.voiceURI) ?? undefined;
    if (this.#voice) utterance.voice = this.#voice;

    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      clearTimeout(this.#startTimer);
      cb.onStart();
    };
    this.#startTimer = setTimeout(() => {
      if (!live() || started) return;
      this.cancel();
      cb.onError('speech-timeout', 'speechSynthesis did not start');
    }, this.options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS);

    utterance.addEventListener('start', () => {
      if (live()) start();
    });
    utterance.addEventListener('boundary', (event) => {
      if (!live() || event.name === 'sentence') return;
      start();
      const length = event.charLength || wordLengthAt(text, event.charIndex);
      cb.onBoundary(event.charIndex, length);
    });
    utterance.addEventListener('end', () => {
      if (!live()) return;
      start();
      this.#current = null;
      cb.onEnd();
    });
    utterance.addEventListener('error', (event) => {
      if (!live() || IGNORED_SPEECH_ERRORS.has(event.error)) return;
      clearTimeout(this.#startTimer);
      this.#current = null;
      cb.onError('speech-error', String(event.error ?? 'unknown'));
    });

    this.#current = utterance;
    this.synth.speak(utterance);
  }

  cancel(): void {
    this.#token++;
    clearTimeout(this.#startTimer);
    if (this.#current) {
      this.#current = null;
      this.synth.cancel();
    }
  }
}

/** Resolves when the voice list is non-empty, or after `timeoutMs`. */
function waitForVoices(synth: SpeechSynthesis, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      synth.removeEventListener('voiceschanged', onChange);
      resolve();
    };
    const onChange = () => {
      if (synth.getVoices().length > 0) done();
    };
    const timer = setTimeout(done, timeoutMs);
    synth.addEventListener('voiceschanged', onChange);
  });
}

/**
 * The preferred voice when it matches the language, else the default voice
 * when it does, else the first match.
 */
export function pickVoice(
  voices: readonly SpeechSynthesisVoice[],
  lang: string,
  preferredURI?: string | null,
): SpeechSynthesisVoice | null {
  const base = lang.toLowerCase().split('-')[0];
  const matching = voices.filter((v) => v.lang.toLowerCase().split(/[-_]/)[0] === base);
  const preferred = preferredURI ? matching.find((v) => v.voiceURI === preferredURI) : undefined;
  return preferred ?? matching.find((v) => v.default) ?? matching[0] ?? null;
}

export interface TimerSpeakerOptions {
  msPerChar: number;
  lang?: string;
}

/**
 * Silent speaker that paces each sentence at `msPerChar` and emits a boundary
 * per word. It drives the highlighter where no voice exists (headless test
 * browsers) and stands in for a real engine in demos.
 */
export class TimerSpeaker implements SentenceSpeaker {
  #timers: Timer[] = [];

  constructor(private readonly options: TimerSpeakerOptions) {}

  speak(text: string, cb: SpeakCallbacks): void {
    this.cancel();
    const { msPerChar } = this.options;
    const at = (ms: number, fn: () => void) => this.#timers.push(setTimeout(fn, ms));
    at(0, () => cb.onStart());
    const words = new Intl.Segmenter(this.options.lang ?? 'en', { granularity: 'word' });
    for (const { segment, index, isWordLike } of words.segment(text)) {
      if (isWordLike) at(Math.max(1, index * msPerChar), () => cb.onBoundary(index, segment.length));
    }
    at(Math.max(2, text.length * msPerChar), () => {
      this.#timers = [];
      cb.onEnd();
    });
  }

  cancel(): void {
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers = [];
  }
}
