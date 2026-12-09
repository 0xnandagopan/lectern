/**
 * Segmentation (architecture.md §3.3): sentences and words from
 * `Intl.Segmenter`, run block by block on `TextMap.spokenText`, so a sentence
 * never crosses a heading, paragraph or list item.
 *
 * Fix-ups after `Intl.Segmenter`, each covered by a unit test:
 *
 * 1. Abbreviations. ICU ends a sentence at "." + space + capital letter, so
 *    "Dr. Smith" and "e.g. Chrome" split. A sentence that ends with a known
 *    abbreviation ({@link ABBREVIATIONS}) joins the next one.
 * 2. Initials. "J. R. R. Tolkien" splits after each initial. A sentence that
 *    ends with a single capital letter and "." joins the next one when that
 *    starts with a capital. Multi-letter initialisms ("U.S.") are left alone:
 *    "in the U.S. The next" is a real sentence end as often as not.
 * 3. Opening brackets. Without a space after "。", ICU keeps the next
 *    sentence's 「 or “ at the end of the previous one. Trailing opening
 *    punctuation moves to the sentence it opens.
 * 4. Fragments. A "sentence" with no letter or digit (a "* * *" scene
 *    break after a `<br>`) joins the previous sentence.
 *
 * Words are the segments with a letter or digit. `isWordLike` alone differs
 * between engines: Firefox marks some Japanese kana runs as not word-like.
 * Boundaries still differ by engine (Chromium splits "i.e." into "i" and
 * "e"; Node and Firefox keep it whole), so word counts are per browser.
 *
 * Decimals ("3.5"), ellipses followed by lower case, and closing smart quotes
 * after a full stop ("“Stop.” She") already come out right from ICU.
 */
import type { TextMap } from './text-map';
import type { Sentence, Word } from './types';

/** Abbreviations that rarely end a sentence. Matched case-sensitively. */
const ABBREVIATIONS = [
  'Mr', 'Mrs', 'Ms', 'Mx', 'Dr', 'Prof', 'St', 'Mt', 'Gen', 'Col', 'Lt', 'Sgt',
  'Capt', 'Rev', 'Hon', 'Gov', 'Sen', 'Rep', 'Fig', 'Figs', 'No', 'Nos', 'Vol',
  'Vols', 'Ch', 'Sec', 'Eq', 'pp', 'cf', 'vs', 'approx', 'e\\.g', 'E\\.g', 'i\\.e',
  'I\\.e', 'viz',
];
const ENDS_WITH_ABBREVIATION = new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${ABBREVIATIONS.join('|')})\\.$`, 'u');
const ENDS_WITH_INITIAL = /(?:^|[\s(\[“‘"'])\p{Lu}\.$/u;
const STARTS_WITH_CAPITAL = /^[\s(\[“‘"']*\p{Lu}/u;
const TRAILING_OPENERS = /[\p{Ps}\p{Pi}]+$/u;
const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

interface Span {
  start: number;
  end: number;
}

const segmenters = new Map<string, Intl.Segmenter>();

function segmenterFor(lang: string, granularity: 'sentence' | 'word'): Intl.Segmenter {
  const key = `${granularity}:${lang}`;
  let segmenter = segmenters.get(key);
  if (!segmenter) {
    try {
      segmenter = new Intl.Segmenter(lang, { granularity });
    } catch {
      // An invalid `lang` attribute throws a RangeError.
      segmenter = new Intl.Segmenter('en', { granularity });
    }
    segmenters.set(key, segmenter);
  }
  return segmenter;
}

/** Sentence spans in `text`, before and after the fix-ups. Exported for tests. */
export function sentenceSpans(text: string, lang: string, base = 0): Span[] {
  const raw: Span[] = [];
  for (const { segment, index } of segmenterFor(lang, 'sentence').segment(text)) {
    const span = trim(text, index, index + segment.length);
    if (span) raw.push(span);
  }
  return fixUp(text, raw).map(({ start, end }) => ({ start: start + base, end: end + base }));
}

function fixUp(text: string, spans: Span[]): Span[] {
  // 3. Move trailing opening brackets and quotes to the sentence they open.
  for (let i = 0; i + 1 < spans.length; i += 1) {
    const span = spans[i]!;
    const next = spans[i + 1]!;
    const openers = TRAILING_OPENERS.exec(text.slice(span.start, span.end));
    if (!openers || openers.index === 0 || span.end !== next.start) continue;
    span.end -= openers[0].length;
    next.start -= openers[0].length;
  }

  const out: Span[] = [];
  for (const span of spans) {
    const prev = out[out.length - 1];
    if (prev && shouldJoin(text.slice(prev.start, prev.end), text.slice(span.start, span.end))) {
      prev.end = span.end;
    } else {
      out.push({ ...span });
    }
  }
  return out;
}

function shouldJoin(prev: string, next: string): boolean {
  if (!HAS_LETTER_OR_DIGIT.test(next)) return true; // 4
  if (ENDS_WITH_ABBREVIATION.test(prev)) return true; // 1
  return ENDS_WITH_INITIAL.test(prev) && STARTS_WITH_CAPITAL.test(next); // 2
}

function trim(text: string, start: number, end: number): Span | null {
  while (start < end && /\s/.test(text[start]!)) start += 1;
  while (end > start && /\s/.test(text[end - 1]!)) end -= 1;
  return start < end ? { start, end } : null;
}

export interface Segmentation {
  sentences: Sentence[];
  words: Word[];
}

export function segment(textMap: TextMap): Segmentation {
  const sentences: Sentence[] = [];
  const words: Word[] = [];
  const { text, spokenText } = textMap;

  for (const block of textMap.blocks) {
    const blockText = spokenText.slice(block.start, block.end);
    const spans = sentenceSpans(blockText, block.lang, block.start);
    const wordSegments = segmenterFor(block.lang, 'word').segment(blockText);
    const blockWords: Span[] = [];
    for (const { segment: w, index, isWordLike } of wordSegments) {
      // Firefox marks some Japanese particles and kana runs as not word-like,
      // so a segment with any letter or digit counts as a word too.
      if (!isWordLike && !HAS_LETTER_OR_DIGIT.test(w)) continue;
      blockWords.push({ start: block.start + index, end: block.start + index + w.length });
    }

    let w = 0;
    for (const span of spans) {
      const sentenceIndex = sentences.length;
      const wordStart = words.length;
      while (w < blockWords.length && blockWords[w]!.start < span.start) w += 1;
      while (w < blockWords.length && blockWords[w]!.end <= span.end) {
        const { start, end } = blockWords[w]!;
        words.push({ index: words.length, start, end, text: text.slice(start, end), sentenceIndex });
        w += 1;
      }
      sentences.push({
        index: sentenceIndex,
        start: span.start,
        end: span.end,
        text: text.slice(span.start, span.end),
        blockIndex: block.index,
        wordStart,
        wordEnd: words.length,
      });
    }
  }
  return { sentences, words };
}

/**
 * Index of the sentence that contains `offset`, or of the next sentence when
 * the offset falls between two. Returns -1 past the last sentence. Pair it
 * with `TextMap.offsetAt` for click-to-seek.
 */
export function sentenceIndexAt(sentences: readonly Sentence[], offset: number): number {
  let lo = 0;
  let hi = sentences.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sentences[mid]!.end <= offset) lo = mid + 1;
    else hi = mid;
  }
  return lo < sentences.length ? lo : -1;
}
