/**
 * Helpers that turn player positions into highlight ranges over the TextMap.
 */
import type { TextMap } from '@/shared/text';

/**
 * One piece of text the player speaks: a sentence, or part of a sentence
 * longer than the protocol allows. Offsets are into `TextMap.text`.
 */
export interface SpokenSpan {
  /**
   * `TextMap.spokenText.slice(start, end)`: the same length as the source,
   * so a word boundary at `charIndex` is at `start + charIndex` in the page.
   */
  text: string;
  start: number;
  end: number;
  /** Index of the sentence in `ReadingModel.sentences`. */
  sentenceIndex: number;
}

/** Longest language tag the player protocol accepts. */
const MAX_LOCALE_LENGTH = 35;

/**
 * The first candidate that is a valid BCP 47 tag, canonicalised, else `en`.
 * Pages ship tags like `en_US` that make `Intl.Segmenter` throw, so each
 * candidate is also tried with underscores turned into hyphens.
 */
export function pickLocale(...candidates: (string | null | undefined)[]): string {
  for (const candidate of candidates) {
    const tag = candidate?.trim();
    if (!tag) continue;
    for (const variant of [tag, tag.replace(/_/g, '-')]) {
      try {
        const [locale] = Intl.getCanonicalLocales(variant);
        if (locale && locale.length <= MAX_LOCALE_LENGTH) return locale;
      } catch {
        // Not a valid tag; try the next form.
      }
    }
  }
  return 'en';
}

/**
 * Range for a word inside a span, from a Web Speech style boundary
 * (`charIndex` and `charLength` relative to the span text). A missing length
 * is read up to the next whitespace.
 */
export function wordRangeIn(
  textMap: Pick<TextMap, 'rangeFor'>,
  span: SpokenSpan,
  charIndex: number,
  charLength: number,
): Range | null {
  if (charIndex < 0 || charIndex >= span.text.length) return null;
  let length = charLength;
  if (length <= 0) {
    const match = /^\S+/.exec(span.text.slice(charIndex));
    length = match ? match[0].length : 0;
  }
  if (length <= 0) return null;
  const start = span.start + charIndex;
  return textMap.rangeFor(start, Math.min(start + length, span.end));
}
