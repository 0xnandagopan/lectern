/**
 * Test-only probe. The content script loads it only in the `--mode e2e`
 * build. It runs the text pipeline on the page and reports the result through
 * attributes on `<html>`, because tests can't read content-script variables.
 * Every name uses the `data-lectern-text-` prefix so it can't collide with the
 * player's page attributes (src/shared/player/page-attributes.ts).
 */
import { buildReadingModel } from './index';

export const TEXT_PROBE_ATTRIBUTES = {
  status: 'data-lectern-text-status',
  source: 'data-lectern-text-source',
  sentenceCount: 'data-lectern-text-sentence-count',
  wordCount: 'data-lectern-text-word-count',
  chunkCount: 'data-lectern-text-chunk-count',
  firstSentence: 'data-lectern-text-first-sentence',
  /** "true" when `rangeFor` on the first sentence gives back its exact text. */
  firstRangeMatches: 'data-lectern-text-first-range-matches',
  /** Sentences whose range text differs from the sentence text. */
  rangeMismatches: 'data-lectern-text-range-mismatches',
  error: 'data-lectern-text-error',
} as const;

export function reportReadingModel(doc: Document): void {
  const root = doc.documentElement;
  const set = (name: string, value: string | number) => root.setAttribute(name, String(value));
  try {
    const { textMap, sentences, words, chunks, extraction } = buildReadingModel(doc);
    const first = sentences[0];
    const mismatches = sentences.filter((s) => textMap.rangeFor(s.start, s.end).toString() !== s.text).length;
    set(TEXT_PROBE_ATTRIBUTES.source, extraction.source);
    set(TEXT_PROBE_ATTRIBUTES.sentenceCount, sentences.length);
    set(TEXT_PROBE_ATTRIBUTES.wordCount, words.length);
    set(TEXT_PROBE_ATTRIBUTES.chunkCount, chunks.length);
    set(TEXT_PROBE_ATTRIBUTES.firstSentence, first?.text ?? '');
    set(
      TEXT_PROBE_ATTRIBUTES.firstRangeMatches,
      String(first != null && textMap.rangeFor(first.start, first.end).toString() === first.text),
    );
    set(TEXT_PROBE_ATTRIBUTES.rangeMismatches, mismatches);
    set(TEXT_PROBE_ATTRIBUTES.status, 'ok');
  } catch (error) {
    set(TEXT_PROBE_ATTRIBUTES.error, String(error));
    set(TEXT_PROBE_ATTRIBUTES.status, 'error');
  }
}
