import type { AudioLike, SynthesizedAudio } from '@/shared/player/group-speaker';
import type { TimingMark } from '@/shared/providers/types';

/** One mark per word, `secondsPerChar` per char of the text. */
export function marksFor(text: string, secondsPerChar = 0.1): TimingMark[] {
  return [...text.matchAll(/[\p{L}\p{N}']+/gu)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    t0: m.index * secondsPerChar,
    t1: (m.index + m[0].length) * secondsPerChar,
  }));
}

type Listener = () => void;

/** An audio element the test moves through time by hand. */
export class FakeAudio implements AudioLike {
  #src = '';
  currentTime = 0;
  duration = Number.NaN;
  paused = true;
  preload = '';
  playbackRate = 1;
  defaultPlaybackRate = 1;
  playCalls = 0;
  /** play() rejects with this, once. */
  playError: Error | null = null;
  readonly #listeners = new Map<string, Set<Listener>>();

  get src(): string {
    return this.#src;
  }

  /** Like a media element, a new source resets the rate to the default rate. */
  set src(value: string) {
    this.#src = value;
    this.playbackRate = this.defaultPlaybackRate;
  }

  async play(): Promise<void> {
    this.playCalls++;
    if (this.playError) {
      const error = this.playError;
      this.playError = null;
      throw error;
    }
    this.paused = false;
  }

  pause(): void {
    this.paused = true;
  }

  load(): void {}

  removeAttribute(name: string): void {
    if (name === 'src') this.src = '';
  }

  addEventListener(type: string, listener: Listener): void {
    if (!this.#listeners.has(type)) this.#listeners.set(type, new Set());
    this.#listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.#listeners.get(type)?.delete(listener);
  }

  emit(type: string): void {
    for (const listener of [...(this.#listeners.get(type) ?? [])]) listener();
  }

  /** Moves playback to `seconds` and fires `timeupdate`. */
  advance(seconds: number): void {
    this.currentTime = seconds;
    this.emit('timeupdate');
  }

  finish(): void {
    this.paused = true;
    this.emit('ended');
  }
}

export interface PendingSynthesis {
  text: string;
  signal: AbortSignal;
  resolve(value: SynthesizedAudio): void;
  reject(error: unknown): void;
}

/** A synthesizer whose requests the test answers by hand. */
export function fakeSynthesizer() {
  const calls: PendingSynthesis[] = [];
  const synthesize = (text: string, signal: AbortSignal) =>
    new Promise<SynthesizedAudio>((resolve, reject) => {
      calls.push({ text, signal, resolve, reject });
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
  /** Answers request `i` with audio and one mark per word. */
  const answer = (i: number, marks?: TimingMark[] | null) => {
    const call = calls[i]!;
    call.resolve({ blob: new Blob(['mp3'], { type: 'audio/mpeg' }), marks: marks === undefined ? marksFor(call.text) : marks });
  };
  return { calls, synthesize, answer };
}

/** Lets queued promise callbacks run. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}
