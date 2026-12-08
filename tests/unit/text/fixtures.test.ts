import { describe, expect, it } from 'vitest';
import { buildReadingModel } from '@/shared/text';
import { loadFixture, squash } from './helpers';

/** Text that must not be read, per fixture: site chrome, alt text, code, ads. */
const NOT_READ: Record<string, string[]> = {
  'simple-article': ['Home', 'A grey placeholder rectangle', 'Figure 1.', 'Subscribe', 'By A. Example'],
  'blog-with-noise': [
    'Vegetables', 'Share this', 'Sponsored link', '★', 'Get new posts', 'GreenThumb22',
    'Pigeons ate', 'About me', 'Popular posts', 'All rights reserved',
  ],
  'essay-footnotes': ['A long empty road', 'The road out of town', '↩', 'daily.1', 'looking.2'],
  'technical-post': [
    'Guides', 'Copy', 'function debounce', 'search.flush', 'Address lookup', 'Was this page helpful',
  ],
  'news-ja': ['トップ', '広告', '初月無料', '記者', '関連記事', '駅前再開発', '無断転載', 'えほん'],
};

const FIXTURES = Object.keys(NOT_READ);

describe.each(FIXTURES)('fixture %s', (name) => {
  it('extracts the article and matches the snapshot', () => {
    loadFixture(name);
    const { textMap, sentences, words, chunks, extraction } = buildReadingModel(document);

    for (const noise of NOT_READ[name]!) expect(textMap.text).not.toContain(noise);
    // Spans that cover skipped inline content (a ruby annotation, a marker
    // inside a sentence) are the only ones whose live range reads differently.
    const rangeMismatches = sentences
      .filter((s) => textMap.rangeFor(s.start, s.end).toString() !== s.text)
      .map((s) => squash(textMap.rangeFor(s.start, s.end).toString()));

    expect({
      extraction,
      sentenceCount: sentences.length,
      wordCount: words.length,
      firstSentences: sentences.slice(0, 5).map((s) => squash(s.text)),
      headings: textMap.blocks.filter((b) => b.kind === 'heading').map((b) => squash(textMap.text.slice(b.start, b.end))),
      blockKinds: [...new Set(textMap.blocks.map((b) => b.kind))],
      skipped: textMap.skipped.map((s) => `${s.reason}: ${squash(s.element.textContent ?? '').slice(0, 60)}`),
      chunks: chunks.map((c) => `${c.sentenceStart}-${c.sentenceEnd} (${c.text.length} chars)`),
      rangeMismatches,
    }).toMatchSnapshot();
  });
});

describe('caption option on a fixture', () => {
  it('reads the essay figure caption only when turned on', () => {
    loadFixture('essay-footnotes');
    const off = buildReadingModel(document);
    const on = buildReadingModel(document, { readFigureCaptions: true });

    expect(off.textMap.text).not.toContain('The road out of town');
    expect(on.sentences.map((s) => s.text)).toContain('The road out of town, photographed at walking pace.');
    expect(on.textMap.text).not.toContain('A long empty road');
  });

  it('reads the technical post table when turned on', () => {
    loadFixture('technical-post');
    const { textMap } = buildReadingModel(document, { readTables: true });

    expect(textMap.text).toContain('Address lookup');
    expect(textMap.text).not.toContain('function debounce');
  });
});
