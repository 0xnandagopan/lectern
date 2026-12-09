/**
 * Chunking for synthesis (architecture.md §3.4).
 *
 * - The first chunk is exactly the first sentence, for a fast first audio.
 * - Later chunks pack whole sentences, across paragraphs, up to
 *   `maxChars` (default 1,500) and, if set, `maxSentences`.
 * - A heading always starts a new chunk, so the player can pause before it.
 * - A sentence is split only when it alone is longer than `maxChars`. It then
 *   breaks after the last `, ; : ) —` or space that fits, or mid-word as a
 *   last resort. Those chunks have `partial: true`. A piece is never empty: a
 *   single character wider than the budget (an emoji with a budget of 1)
 *   gets a piece of its own.
 */
import type { TextMap } from './text-map';
import { DEFAULT_MAX_CHUNK_CHARS, type Chunk, type Sentence } from './types';

export interface ChunkOptions {
  maxChars?: number;
  maxSentences?: number;
}

export function chunkSentences(
  textMap: Pick<TextMap, 'spokenText' | 'blocks'>,
  sentences: readonly Sentence[],
  { maxChars = DEFAULT_MAX_CHUNK_CHARS, maxSentences = Infinity }: ChunkOptions = {},
): Chunk[] {
  const budget = Math.max(1, Math.floor(maxChars));
  const sentenceCap = Math.max(1, maxSentences);
  const chunks: Chunk[] = [];
  let open: { start: number; end: number; first: number; last: number } | null = null;

  const push = (start: number, end: number, first: number, last: number, partial: boolean) => {
    chunks.push({
      index: chunks.length,
      start,
      end,
      text: textMap.spokenText.slice(start, end),
      sentenceStart: first,
      sentenceEnd: last,
      partial,
    });
  };
  const flush = () => {
    if (open) push(open.start, open.end, open.first, open.last, false);
    open = null;
  };

  sentences.forEach((sentence, i) => {
    if (sentence.end - sentence.start > budget) {
      flush();
      for (const piece of splitLongSentence(textMap.spokenText, sentence, budget)) {
        push(piece.start, piece.end, i, i + 1, true);
      }
      return;
    }
    const startsHeading =
      textMap.blocks[sentence.blockIndex]?.kind === 'heading' &&
      sentences[i - 1]?.blockIndex !== sentence.blockIndex;
    if (
      open &&
      (startsHeading || sentence.end - open.start > budget || open.last - open.first >= sentenceCap)
    ) {
      flush();
    }
    if (open) {
      open.end = sentence.end;
      open.last = i + 1;
    } else {
      open = { start: sentence.start, end: sentence.end, first: i, last: i + 1 };
    }
    if (chunks.length === 0) flush(); // The first chunk is one sentence.
  });
  flush();
  return chunks;
}

const SOFT_BREAK = /[,;:)\]—–]/;

interface Piece {
  start: number;
  end: number;
}

function splitLongSentence(text: string, sentence: Sentence, budget: number): Piece[] {
  const pieces: Piece[] = [];
  let start = sentence.start;
  while (start < sentence.end) {
    while (start < sentence.end && text[start] === ' ') start += 1;
    if (sentence.end - start <= budget) {
      pieces.push({ start, end: sentence.end });
      break;
    }
    const limit = start + budget;
    let cut = -1;
    let space = -1;
    for (let i = limit; i > start; i -= 1) {
      if (text[i] !== ' ') continue;
      if (space < 0) space = i;
      if (SOFT_BREAK.test(text[i - 1]!)) {
        cut = i;
        break;
      }
    }
    // Prefer a soft break in the last third, then any space, then a hard cut.
    if (cut < start + budget / 3) cut = space > start ? space : -1;
    if (cut < 0) {
      cut = limit;
      if (/[\uDC00-\uDFFF]/.test(text[cut]!)) cut -= 1; // keep surrogate pairs whole
    }
    // Always advance by at least one character. With a budget of 1, an emoji
    // (two UTF-16 units) becomes a piece of its own, one unit over budget.
    if (cut <= start) cut = start + (text.codePointAt(start)! > 0xffff ? 2 : 1);
    let end = cut;
    while (end > start && text[end - 1] === ' ') end -= 1;
    pieces.push({ start, end });
    start = cut;
  }
  return pieces;
}
