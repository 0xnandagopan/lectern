import { describe, expect, it } from 'vitest';
import { DEFAULT_MAX_CHUNK_CHARS, buildReadingModel, chunkSentences, type ReadingOptions } from '@/shared/text';
import { loadBody } from './helpers';

function model(html: string, options: ReadingOptions = {}) {
  loadBody(html);
  return buildReadingModel(document, { useReadability: false, ...options });
}

/** Sentences per chunk, as [first, end) pairs. */
const spans = (chunks: { sentenceStart: number; sentenceEnd: number }[]) =>
  chunks.map((c) => [c.sentenceStart, c.sentenceEnd]);

describe('chunking', () => {
  it('defaults to the architecture budget of 1,500 characters', () => {
    expect(DEFAULT_MAX_CHUNK_CHARS).toBe(1500);
  });

  it('makes the first chunk exactly one sentence, then packs whole sentences', () => {
    const { chunks, sentences } = model('<p>One one. Two two. Three three. Four four. Five five.</p>', {
      maxChunkChars: 25,
    });

    expect(sentences).toHaveLength(5);
    expect(spans(chunks)).toEqual([[0, 1], [1, 3], [3, 5]]);
    expect(chunks.map((c) => c.text)).toEqual(['One one.', 'Two two. Three three.', 'Four four. Five five.']);
    expect(chunks.every((c) => !c.partial && c.text.length <= 25)).toBe(true);
  });

  it('packs across paragraphs but starts a new chunk at every heading', () => {
    const { chunks } = model('<p>Intro.</p><p>More.</p><p>Again.</p><h2>Section</h2><p>Body.</p><p>Tail.</p>');

    expect(spans(chunks)).toEqual([[0, 1], [1, 3], [3, 6]]);
    expect(chunks[1]!.text).toBe('More.\n\nAgain.');
    expect(chunks[2]!.text).toBe('Section\n\nBody.\n\nTail.');
  });

  it('caps sentences per chunk when asked', () => {
    const { chunks } = model('<p>A a. B b. C c. D d. E e. F f.</p>', { maxChunkSentences: 2 });

    expect(spans(chunks)).toEqual([[0, 1], [1, 3], [3, 5], [5, 6]]);
  });

  it('splits a sentence only when it alone exceeds the budget', () => {
    const long = 'This sentence is long, and it keeps going; it has clauses: many of them, until it ends.';
    const { chunks, sentences } = model(`<p>Short one. ${long} Short two.</p>`, { maxChunkChars: 40 });

    expect(sentences.map((s) => s.text)).toEqual(['Short one.', long, 'Short two.']);
    const pieces = chunks.filter((c) => c.partial);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((c) => c.sentenceStart === 1 && c.sentenceEnd === 2 && c.text.length <= 40)).toBe(true);
    // Pieces break after punctuation and cover the sentence with nothing lost.
    expect(pieces.map((c) => c.text)).toEqual([
      'This sentence is long,',
      'and it keeps going; it has clauses:',
      'many of them, until it ends.',
    ]);
    expect(chunks[0]!.text).toBe('Short one.');
    expect(chunks.at(-1)!.text).toBe('Short two.');
  });

  it('cuts a word longer than the budget without breaking a surrogate pair', () => {
    const { chunks } = model('<p>Hi. 😀😀😀😀😀😀</p>', { maxChunkChars: 5 });

    expect(chunks.map((c) => c.text)).toEqual(['Hi.', '😀😀', '😀😀', '😀😀']);
  });

  it('always makes progress, even with a budget smaller than one emoji', () => {
    const { chunks } = model('<p>😀a😀. Next.</p>', { maxChunkChars: 1 });

    expect(chunks.map((c) => c.text)).toEqual(['😀', 'a', '😀', '.', 'N', 'e', 'x', 't', '.']);
    expect(chunks.every((c) => c.text.length > 0)).toBe(true);
  });

  it('splits an oversized first sentence and keeps going', () => {
    const { chunks } = model('<p>Alpha beta gamma delta epsilon. Zeta.</p>', { maxChunkChars: 12 });

    expect(chunks.map((c) => [c.text, c.partial])).toEqual([
      ['Alpha beta', true],
      ['gamma delta', true],
      ['epsilon.', true],
      ['Zeta.', false],
    ]);
  });

  it('uses spoken text with the same offsets as the TextMap', () => {
    const { chunks, textMap } = model('<p>Line\n   wrapped. Next.</p><p>Para.</p>');

    for (const chunk of chunks) {
      expect(chunk.text).toHaveLength(chunk.end - chunk.start);
      expect(chunk.text).toBe(textMap.spokenText.slice(chunk.start, chunk.end));
      expect(chunk.text).not.toMatch(/[^\S \n]/);
    }
    expect(chunks[0]!.text).toBe('Line    wrapped.');
  });

  it('returns nothing for no sentences', () => {
    expect(chunkSentences({ spokenText: '', blocks: [] }, [])).toEqual([]);
  });
});
