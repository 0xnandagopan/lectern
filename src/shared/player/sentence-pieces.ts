/**
 * Splits sentences that are too long for one provider request into pieces,
 * and drives a speaker over the pieces while the engine still sees whole
 * sentences. The content script already sends spans of at most 1,500
 * chars (page-session.ts), but a load may carry up to
 * `MAX_SENTENCE_LENGTH` (10,000) per sentence, while a single ElevenLabs
 * request can be limited to 5,000 (eleven_v3). This keeps that limit here.
 */
import type { SentenceSpeaker, SpeakCallbacks } from './speakers';

export interface Piece {
  /** Sentence this piece belongs to. */
  sentence: number;
  /** Start of the piece in the sentence text. */
  offset: number;
  text: string;
}

/** Splits `text` into pieces of at most `maxChars`, at a space when one is near the limit. */
export function splitSentence(text: string, maxChars: number): Array<{ offset: number; text: string }> {
  if (text.length <= maxChars) return [{ offset: 0, text }];
  const pieces: Array<{ offset: number; text: string }> = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length);
    if (end < text.length) {
      // Prefer the last space in the second half of the window.
      const space = text.lastIndexOf(' ', end - 1);
      if (space >= start + maxChars / 2) end = space + 1;
      // Never cut a surrogate pair in half.
      else if (/[\uDC00-\uDFFF]/.test(text[end] ?? '')) end -= 1;
    }
    pieces.push({ offset: start, text: text.slice(start, end) });
    start = end;
  }
  return pieces;
}

export function splitSentences(sentences: readonly string[], maxChars: number): Piece[] {
  return sentences.flatMap((text, sentence) =>
    splitSentence(text, maxChars).map((piece) => ({ sentence, ...piece })),
  );
}

type Inner = SentenceSpeaker & { dispose?(): void };

/**
 * A sentence speaker over the original sentences that speaks `pieces`
 * through `inner`, one after another for a long sentence. Word offsets are
 * moved back to the sentence, `onStart` fires on the first piece spoken and
 * `onEnd` after the sentence's last piece.
 */
export class PieceSpeaker implements SentenceSpeaker {
  readonly #pieces: readonly Piece[];
  /** First piece of each sentence. */
  readonly #first: number[] = [];
  readonly #inner: Inner;
  #token = 0;
  #active: { index: number; piece: number } | null = null;
  #paused: { index: number; piece: number } | null = null;

  constructor(pieces: readonly Piece[], inner: Inner) {
    this.#pieces = pieces;
    this.#inner = inner;
    pieces.forEach((piece, i) => {
      if (this.#first[piece.sentence] === undefined) this.#first[piece.sentence] = i;
    });
  }

  speak(_text: string, cb: SpeakCallbacks, index?: number): void {
    const first = index === undefined ? undefined : this.#first[index];
    if (index === undefined || first === undefined) {
      cb.onError('provider-error', `no sentence at index ${String(index)}`);
      return;
    }
    const resume = this.#paused?.index === index ? this.#paused.piece : first;
    this.#paused = null;
    const token = ++this.#token;
    this.#speakPiece(resume, index, cb, token, true);
  }

  #speakPiece(piece: number, index: number, cb: SpeakCallbacks, token: number, startsHere: boolean): void {
    this.#active = { index, piece };
    const { offset } = this.#pieces[piece]!;
    const live = () => token === this.#token;
    this.#inner.speak(
      this.#pieces[piece]!.text,
      {
        onStart: () => {
          if (live() && startsHere) cb.onStart();
        },
        onBoundary: (charIndex, charLength) => {
          if (live()) cb.onBoundary(offset + charIndex, charLength);
        },
        onEnd: () => {
          if (!live()) return;
          if (this.#pieces[piece + 1]?.sentence === index) this.#speakPiece(piece + 1, index, cb, token, false);
          else cb.onEnd();
        },
        onError: (code, message) => {
          if (live()) cb.onError(code, message);
        },
      },
      piece,
    );
  }

  cancel(): void {
    this.#token++;
    this.#paused = null;
    this.#active = null;
    this.#inner.cancel();
  }

  pause(): void {
    this.#token++;
    this.#paused = this.#active;
    this.#active = null;
    if (this.#inner.pause) this.#inner.pause();
    else this.#inner.cancel();
  }

  setRate(rate: number): void {
    this.#inner.setRate?.(rate);
  }

  dispose(): void {
    this.#inner.dispose?.();
  }
}
