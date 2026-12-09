/**
 * Temporary M0 helper: sentence ranges over one text node.
 *
 * The real pipeline (src/shared/text/: Readability, TextMap, segmentation)
 * replaces this at integration. Only the demo session and tests use it.
 */

export interface SentenceSpan {
  /**
   * The sentence as spoken: trimmed, with each whitespace character turned
   * into a space. Same length as `end - start`, so offsets map one to one.
   */
  text: string;
  /** Offsets into the text node's data. */
  start: number;
  end: number;
  range: Range;
}

const MIN_DEMO_PARAGRAPH_LENGTH = 80;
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

export function sentenceSpansInTextNode(node: Text, lang = 'en'): SentenceSpan[] {
  // ICU ends a sentence at every line break, and HTML source wraps lines
  // mid-sentence. Replacing whitespace one for one keeps the offsets valid.
  const data = node.data.replace(/\s/g, ' ');
  const segmenter = new Intl.Segmenter(lang, { granularity: 'sentence' });
  const spans: SentenceSpan[] = [];
  for (const { segment, index } of segmenter.segment(data)) {
    const lead = segment.length - segment.trimStart().length;
    const text = segment.trim();
    if (!text) continue;
    const start = index + lead;
    const end = start + text.length;
    const range = node.ownerDocument.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    spans.push({ text, start, end, range });
  }
  return spans;
}

/**
 * Range for a word inside a sentence, from a Web Speech style boundary
 * (`charIndex` and `charLength` relative to the sentence text). A missing
 * length is read up to the next whitespace.
 */
export function wordRangeIn(
  span: SentenceSpan,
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
  const node = span.range.startContainer;
  const start = span.start + charIndex;
  const end = Math.min(start + length, span.end);
  const range = node.ownerDocument!.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  return range;
}

/**
 * The first <p> whose first non-blank text node is long enough to hold a few
 * sentences. Good enough for the M0 demo on the fixture articles.
 */
export function findDemoTextNode(doc: Document): Text | null {
  for (const p of doc.querySelectorAll('article p, main p, p')) {
    for (const child of p.childNodes) {
      if (child.nodeType !== Node.TEXT_NODE) continue;
      const text = child as Text;
      if (text.data.trim().length >= MIN_DEMO_PARAGRAPH_LENGTH) return text;
      if (text.data.trim()) break;
    }
  }
  return null;
}
