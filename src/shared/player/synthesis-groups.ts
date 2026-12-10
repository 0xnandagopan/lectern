/**
 * Groups consecutive sentences into one synthesis request and maps the
 * provider's word timings back to sentences (architecture.md §3.4, §5.1).
 *
 * One request per group, not per sentence, gives the voice the context for
 * natural prosody across sentences and saves round trips. A playback run
 * starts small so the first audio comes quickly, then grows to the full
 * budget while earlier groups play.
 */
import type { TimingMark } from '../providers/types';

/** Upper bound for a group, before the provider's own limit (architecture.md §3.4). */
export const MAX_GROUP_CHARS = 1_500;

/**
 * Budgets by position in a playback run. The first group is one sentence
 * (fastest first audio); the next ones grow while the previous one plays.
 */
const RAMP_CHARS = [0, 250, 600];

export interface SentenceGroup {
  /** First sentence index. */
  start: number;
  /** One past the last sentence index. */
  end: number;
  /** The text sent to the provider. */
  text: string;
  /** Where each sentence starts in `text`, for sentences start..end-1. */
  offsets: number[];
}

/**
 * Sentences that end like this are joined with a space; others (headings)
 * with a newline. Text that already ends in a space (a piece of a long
 * sentence, see sentence-pieces.ts) needs no separator.
 */
const TERMINAL = /[.!?…:;]["'”’)\]]*$/u;

function separatorAfter(sentence: string): string {
  if (/\s$/u.test(sentence)) return '';
  return TERMINAL.test(sentence.trimEnd()) ? ' ' : '\n';
}

/** Budget for the group at `step` in a run (0 = the run's first group). */
export function groupBudget(step: number, maxChars: number): number {
  const ramp = RAMP_CHARS[step];
  return ramp === undefined ? maxChars : Math.min(ramp, maxChars);
}

/**
 * The end of a group that starts at `start`: whole sentences while the
 * joined text stays within `budget`, and always at least one sentence, even
 * one longer than the budget.
 */
export function groupEnd(sentences: readonly string[], start: number, budget: number): number {
  let end = start + 1;
  let length = sentences[start]?.length ?? 0;
  while (end < sentences.length) {
    const next = length + 1 + sentences[end]!.length;
    if (next > budget) break;
    length = next;
    end++;
  }
  return end;
}

export function buildGroup(sentences: readonly string[], start: number, end: number): SentenceGroup {
  let text = '';
  const offsets: number[] = [];
  for (let i = start; i < end; i++) {
    if (i > start) text += separatorAfter(sentences[i - 1]!);
    offsets.push(text.length);
    text += sentences[i]!;
  }
  return { start, end, text, offsets };
}

export interface WordCue {
  /** Seconds into the group's audio. */
  t0: number;
  /** Relative to the sentence. */
  charIndex: number;
  charLength: number;
}

export interface SentenceCue {
  /** Seconds where the sentence's first word starts. */
  start: number;
  /** Where to seek to play the sentence from its beginning, a little before `start`. */
  seek: number;
  /** In time order. */
  words: WordCue[];
}

/** Lead before a sentence's first word when seeking to it, so its onset isn't clipped. */
const SEEK_LEAD_S = 0.2;

/** Index of the last offset at or before `position`. */
function sentenceAt(offsets: readonly number[], position: number): number {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid]! <= position) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Per-sentence cues for one group's audio. With `marks` (word timings into
 * `group.text`), each sentence starts at its first word, and words become
 * sentence-relative char ranges. A sentence with no marks starts where the
 * previous one's speech ended. With no marks at all, sentences start in
 * proportion to their position in the text, which needs `duration`.
 */
export function buildCues(
  group: SentenceGroup,
  sentences: readonly string[],
  marks: readonly TimingMark[] | null,
  duration = Number.NaN,
): SentenceCue[] {
  const count = group.end - group.start;
  if (!marks || marks.length === 0) {
    const total = Math.max(1, group.text.length);
    const span = Number.isFinite(duration) ? duration : 0;
    return group.offsets.map((offset) => {
      const start = (offset / total) * span;
      return { start, seek: start, words: [] };
    });
  }

  const words: WordCue[][] = Array.from({ length: count }, () => []);
  const first: Array<number | null> = new Array(count).fill(null);
  const last: Array<number | null> = new Array(count).fill(null);
  for (const mark of marks) {
    const k = sentenceAt(group.offsets, mark.start);
    const sentenceStart = group.offsets[k]!;
    const sentenceEnd = sentenceStart + sentences[group.start + k]!.length;
    // Marks never cover the separators; skip anything that would.
    if (mark.start >= sentenceEnd) continue;
    const charLength = Math.min(mark.end, sentenceEnd) - mark.start;
    if (charLength <= 0) continue;
    words[k]!.push({ t0: mark.t0, charIndex: mark.start - sentenceStart, charLength });
    first[k] = first[k] === null ? mark.t0 : Math.min(first[k]!, mark.t0);
    last[k] = last[k] === null ? mark.t1 : Math.max(last[k]!, mark.t1);
  }

  const cues: SentenceCue[] = [];
  let previousEnd = 0;
  let previousStart = 0;
  for (let k = 0; k < count; k++) {
    const start = Math.max(first[k] ?? previousEnd, previousStart);
    const seek = k === 0 ? 0 : Math.min(start, Math.max(previousEnd, start - SEEK_LEAD_S));
    cues.push({ start, seek, words: words[k]!.sort((a, b) => a.t0 - b.t0) });
    previousStart = start;
    previousEnd = Math.max(previousEnd, last[k] ?? start);
  }
  return cues;
}
