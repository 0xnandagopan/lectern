import type { DriverName, FrameToPage, PlayerState } from './protocol';
import type { SentenceSpeaker } from './speakers';

export interface LoadOptions {
  sentences: string[];
  driver: DriverName;
  lang: string;
  msPerChar?: number;
}

export type SpeakerFactory = (options: LoadOptions) => SentenceSpeaker | null;

/**
 * Plays a list of sentences through a speaker, one at a time, and reports
 * progress as protocol events. Lives in the player frame.
 */
export class SentenceEngine {
  #sentences: string[] = [];
  #index = 0;
  #state: PlayerState = 'idle';
  #speaker: SentenceSpeaker | null = null;

  constructor(
    private readonly emit: (message: FrameToPage) => void,
    private readonly createSpeaker: SpeakerFactory,
  ) {}

  get state(): PlayerState {
    return this.#state;
  }

  get index(): number {
    return this.#index;
  }

  get loaded(): boolean {
    return this.#sentences.length > 0;
  }

  load(options: LoadOptions): void {
    this.#speaker?.cancel();
    this.#sentences = options.sentences;
    this.#index = 0;
    this.#speaker = this.createSpeaker(options);
    if (!this.#speaker) {
      this.#fail('speech-unsupported', `${options.driver} is not available here`);
      return;
    }
    this.#setState('idle');
  }

  play(): void {
    if (!this.#speaker || this.#sentences.length === 0) {
      this.#fail('not-loaded', 'nothing to play');
      return;
    }
    if (this.#state === 'playing') return;
    // After an error, Play retries the sentence that failed. A seek that
    // could not start speech (no user gesture in the frame yet) resumes there.
    if (this.#state === 'ended') this.#index = 0;
    this.#setState('playing');
    this.#speakCurrent();
  }

  /**
   * Jumps to sentence `index`: cancels the current speech, then plays from
   * there, or, with `play` false, waits there paused. Out-of-range indexes
   * are ignored.
   */
  seek(index: number, play = true): void {
    if (!this.#speaker || this.#sentences.length === 0) {
      this.#fail('not-loaded', 'nothing to play');
      return;
    }
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.#sentences.length) return;
    this.#speaker.cancel();
    this.#index = index;
    if (!play) {
      this.#setState('paused');
      return;
    }
    this.#setState('playing');
    this.#speakCurrent();
  }

  /**
   * Stops speech and keeps the position. Play restarts the sentence, or
   * resumes it mid-sentence when the speaker supports `pause`.
   */
  pause(): void {
    if (this.#state !== 'playing') return;
    if (this.#speaker?.pause) this.#speaker.pause();
    else this.#speaker?.cancel();
    this.#setState('paused');
  }

  toggle(): void {
    if (this.#state === 'playing') this.pause();
    else this.play();
  }

  stop(): void {
    this.#speaker?.cancel();
    this.#index = 0;
    this.#setState('idle');
  }

  #speakCurrent(): void {
    const index = this.#index;
    const text = this.#sentences[index] ?? '';
    this.#speaker!.speak(text, {
      onStart: () => this.emit({ type: 'sentence-start', index }),
      onBoundary: (charIndex, charLength) =>
        this.emit({ type: 'word-boundary', index, charIndex, charLength }),
      onEnd: () => {
        this.#index = index + 1;
        if (this.#index < this.#sentences.length) {
          this.#speakCurrent();
          return;
        }
        this.#index = 0;
        this.#setState('ended');
        this.emit({ type: 'ended' });
      },
      onError: (code, message) => this.#fail(code, message),
    }, index);
  }

  #fail(code: Extract<FrameToPage, { type: 'error' }>['code'], message: string): void {
    this.#speaker?.cancel();
    this.emit({ type: 'error', code, message });
    this.#setState('error');
  }

  #setState(state: PlayerState): void {
    if (this.#state === state) return;
    this.#state = state;
    this.emit({ type: 'state', state });
  }
}
