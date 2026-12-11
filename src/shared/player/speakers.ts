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
  /**
   * Optional. Changes the playback rate (1 is normal speed). It applies to
   * the sentence being spoken as soon as the speaker can, and to every
   * sentence after it.
   */
  setRate?(rate: number): void;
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

/** The sentence a WebSpeechSpeaker is reading, across restarts at a new rate. */
interface SpokenSentence {
  text: string;
  cb: SpeakCallbacks;
  /** Equals the speaker's token while this utterance is the live one. */
  token: number;
  /** `onStart` has fired. A restart doesn't fire it again. */
  started: boolean;
  /** Start of the last word reported, where a restart picks up. */
  word: number;
}

/**
 * `speechSynthesis`, one utterance per sentence. Pause cancels the utterance
 * and resume restarts the sentence: `speechSynthesis.pause()` is unreliable
 * across engines, and restarting keeps the highlight and audio in step.
 *
 * An utterance keeps the rate it was queued with, so a rate change cancels
 * it and speaks the rest of the sentence at the new rate, from the start of
 * the word being spoken. Boundary offsets stay relative to the whole
 * sentence, so the highlight stays on the right word.
 */
export class WebSpeechSpeaker implements SentenceSpeaker {
  #token = 0;
  #rate: number;
  #sentence: SpokenSentence | null = null;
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
  ) {
    this.#rate = options.rate ?? 1;
  }

  speak(text: string, cb: SpeakCallbacks): void {
    this.cancel();
    const sentence: SpokenSentence = { text, cb, token: ++this.#token, started: false, word: 0 };
    this.#sentence = sentence;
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
        if (sentence.token === this.#token) this.#utter(sentence, 0);
      });
      return;
    }
    this.#utter(sentence, 0);
  }

  setRate(rate: number): void {
    if (rate === this.#rate) return;
    this.#rate = rate;
    const sentence = this.#sentence;
    // A sentence still waiting for voices reads the new rate when it starts.
    if (!sentence || !this.#current) return;
    sentence.token = ++this.#token;
    clearTimeout(this.#startTimer);
    this.#current = null;
    this.synth.cancel();
    this.#utter(sentence, sentence.word);
  }

  /** Speaks `sentence.text` from char `from` to the end. */
  #utter(sentence: SpokenSentence, from: number): void {
    const { token, cb } = sentence;
    const live = () => token === this.#token;
    const utterance = new this.Utterance(from > 0 ? sentence.text.slice(from) : sentence.text);
    utterance.lang = this.options.lang;
    utterance.rate = this.#rate;
    this.#voice ??= pickVoice(this.synth.getVoices(), this.options.lang, this.options.voiceURI) ?? undefined;
    if (this.#voice) utterance.voice = this.#voice;

    let began = false;
    const begin = () => {
      if (began) return;
      began = true;
      clearTimeout(this.#startTimer);
      if (sentence.started) return;
      sentence.started = true;
      cb.onStart();
    };
    this.#startTimer = setTimeout(() => {
      if (!live() || began) return;
      this.cancel();
      cb.onError('speech-timeout', 'speechSynthesis did not start');
    }, this.options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS);

    utterance.addEventListener('start', () => {
      if (live()) begin();
    });
    utterance.addEventListener('boundary', (event) => {
      if (!live() || event.name === 'sentence') return;
      begin();
      const charIndex = from + event.charIndex;
      sentence.word = charIndex;
      cb.onBoundary(charIndex, event.charLength || wordLengthAt(sentence.text, charIndex));
    });
    utterance.addEventListener('end', () => {
      if (!live()) return;
      begin();
      this.#current = null;
      this.#sentence = null;
      cb.onEnd();
    });
    utterance.addEventListener('error', (event) => {
      if (!live() || IGNORED_SPEECH_ERRORS.has(event.error)) return;
      clearTimeout(this.#startTimer);
      this.#current = null;
      this.#sentence = null;
      cb.onError('speech-error', String(event.error ?? 'unknown'));
    });

    this.#current = utterance;
    this.synth.speak(utterance);
  }

  cancel(): void {
    this.#token++;
    clearTimeout(this.#startTimer);
    this.#sentence = null;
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
  /** Pace at 1x. */
  msPerChar: number;
  lang?: string;
  rate?: number;
}

/** The sentence a TimerSpeaker is pacing. */
interface TimedSentence {
  text: string;
  cb: SpeakCallbacks;
  words: Array<{ index: number; length: number }>;
  started: boolean;
  /** Position in `words` of the last word reported, so none is reported twice. */
  lastWord: number;
  /** Chars already covered at time `since`. */
  covered: number;
  since: number;
}

/**
 * Silent speaker that paces each sentence at `msPerChar` divided by the rate
 * and emits a boundary per word. It drives the highlighter where no voice
 * exists (headless test browsers) and stands in for a real engine in demos.
 * A rate change mid-sentence keeps the chars already covered and paces the
 * rest at the new rate.
 */
export class TimerSpeaker implements SentenceSpeaker {
  #timers: Timer[] = [];
  #rate: number;
  #sentence: TimedSentence | null = null;

  constructor(private readonly options: TimerSpeakerOptions) {
    this.#rate = options.rate ?? 1;
  }

  speak(text: string, cb: SpeakCallbacks): void {
    this.cancel();
    const segmenter = new Intl.Segmenter(this.options.lang ?? 'en', { granularity: 'word' });
    const words = [...segmenter.segment(text)]
      .filter((s) => s.isWordLike)
      .map((s) => ({ index: s.index, length: s.segment.length }));
    this.#sentence = { text, cb, words, started: false, lastWord: -1, covered: 0, since: Date.now() };
    this.#schedule(this.#sentence);
  }

  setRate(rate: number): void {
    if (rate === this.#rate) return;
    const sentence = this.#sentence;
    if (sentence) {
      const now = Date.now();
      sentence.covered = Math.min(sentence.text.length, sentence.covered + (now - sentence.since) / this.#msPerChar());
      sentence.since = now;
      this.#clearTimers();
    }
    this.#rate = rate;
    if (sentence) this.#schedule(sentence);
  }

  cancel(): void {
    this.#clearTimers();
    this.#sentence = null;
  }

  #msPerChar(): number {
    return this.options.msPerChar / this.#rate;
  }

  #schedule(sentence: TimedSentence): void {
    const ms = this.#msPerChar();
    const at = (delay: number, fn: () => void) => this.#timers.push(setTimeout(fn, delay));
    if (!sentence.started) {
      at(0, () => {
        sentence.started = true;
        sentence.cb.onStart();
      });
    }
    sentence.words.forEach((word, i) => {
      if (i <= sentence.lastWord) return;
      at(Math.max(1, (word.index - sentence.covered) * ms), () => {
        sentence.lastWord = i;
        sentence.cb.onBoundary(word.index, word.length);
      });
    });
    at(Math.max(2, (sentence.text.length - sentence.covered) * ms), () => {
      this.#timers = [];
      this.#sentence = null;
      sentence.cb.onEnd();
    });
  }

  #clearTimers(): void {
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers = [];
  }
}
