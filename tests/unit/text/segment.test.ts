import { describe, expect, it } from 'vitest';
import { buildReadingModel, sentenceIndexAt, sentenceSpans } from '@/shared/text';
import { loadBody } from './helpers';

function sentences(text: string, lang = 'en'): string[] {
  return sentenceSpans(text, lang).map(({ start, end }) => text.slice(start, end));
}

describe('sentence segmentation', () => {
  it('keeps abbreviations inside the sentence', () => {
    expect(sentences('Dr. Smith met Mr. Jones. They talked.')).toEqual([
      'Dr. Smith met Mr. Jones.',
      'They talked.',
    ]);
    expect(sentences('Use a browser, e.g. Firefox, to test. Then ship.')).toEqual([
      'Use a browser, e.g. Firefox, to test.',
      'Then ship.',
    ]);
    expect(sentences('It works, i.e. Chrome is fine. See Fig. 3 and No. 4 vs. Fig. 5 too.')).toEqual([
      'It works, i.e. Chrome is fine.',
      'See Fig. 3 and No. 4 vs. Fig. 5 too.',
    ]);
  });

  it('keeps initials with the name that follows', () => {
    expect(sentences('J. R. R. Tolkien wrote it. A. Smith agreed.')).toEqual([
      'J. R. R. Tolkien wrote it.',
      'A. Smith agreed.',
    ]);
  });

  it('leaves multi-letter initialisms to ICU', () => {
    // Lower case after "U.S." is not a break; upper case is, and stays one.
    expect(sentences('The U.S. economy grew. In the U.S. Army, ranks matter.')).toEqual([
      'The U.S. economy grew.',
      'In the U.S.',
      'Army, ranks matter.',
    ]);
  });

  it('does not split decimals, versions, times or money', () => {
    expect(sentences('It costs $3.50 at 7:30 a.m. on v2.3.1 with 3.5% off. Done.')).toEqual([
      'It costs $3.50 at 7:30 a.m. on v2.3.1 with 3.5% off.',
      'Done.',
    ]);
  });

  it('handles ellipses', () => {
    expect(sentences('Wait… what happened? I left... and came back. Then... Nothing.')).toEqual([
      'Wait… what happened?',
      'I left... and came back.',
      'Then...',
      'Nothing.',
    ]);
  });

  it('handles smart quotes', () => {
    expect(sentences('“Stop.” She said it twice. He said “go.” then left. ‘Fine,’ I said.')).toEqual([
      '“Stop.”',
      'She said it twice.',
      'He said “go.” then left.',
      '‘Fine,’ I said.',
    ]);
  });

  it('moves an opening bracket to the sentence it opens (Japanese)', () => {
    expect(sentences('名前はまだ無い。「どこで生れたか」とんと見当がつかぬ！本当か？', 'ja')).toEqual([
      '名前はまだ無い。',
      '「どこで生れたか」とんと見当がつかぬ！',
      '本当か？',
    ]);
  });

  it('joins punctuation-only fragments to the previous sentence', () => {
    // A line of only symbols, e.g. a scene break after a <br>.
    expect(sentences('First line.\n* * *\nSecond line.')).toEqual(['First line.\n* * *', 'Second line.']);
  });

  it('ends sentences at block boundaries even without punctuation', () => {
    loadBody('<h2>A heading</h2><ul><li>first item</li><li>second item</li></ul><p>Body text</p>');
    const model = buildReadingModel(document, { useReadability: false });

    expect(model.sentences.map((s) => s.text)).toEqual(['A heading', 'first item', 'second item', 'Body text']);
    expect(model.sentences.map((s) => s.blockIndex)).toEqual([0, 1, 2, 3]);
  });

  it('ignores source line breaks inside a paragraph', () => {
    loadBody('<p>A sentence that wraps\n      across lines. And another.</p>');
    const model = buildReadingModel(document, { useReadability: false });

    expect(model.sentences.map((s) => s.text)).toEqual(['A sentence that wraps\n      across lines.', 'And another.']);
  });
});

describe('words', () => {
  it('lists word-like segments with offsets and their sentence', () => {
    loadBody('<p>Dr. Smith paid $3.50, didn’t he? Yes.</p>');
    const { words, sentences, textMap } = buildReadingModel(document, { useReadability: false });

    expect(words.map((w) => w.text)).toEqual(['Dr', 'Smith', 'paid', '3.50', 'didn’t', 'he', 'Yes']);
    expect(words.map((w) => w.sentenceIndex)).toEqual([0, 0, 0, 0, 0, 0, 1]);
    for (const w of words) expect(textMap.text.slice(w.start, w.end)).toBe(w.text);
    expect(sentences[0]).toMatchObject({ wordStart: 0, wordEnd: 6 });
    expect(sentences[1]).toMatchObject({ wordStart: 6, wordEnd: 7 });
  });

  it('segments Japanese words with the dictionary', () => {
    loadBody('<p>吾輩は猫である。</p>', 'ja');
    const { words } = buildReadingModel(document, { useReadability: false });

    expect(words.map((w) => w.text)).toEqual(['吾輩', 'は', '猫', 'で', 'ある']);
  });
});

describe('sentenceIndexAt', () => {
  it('finds the sentence at an offset, or the next one', () => {
    loadBody('<p>One. Two.</p><p>Three.</p>');
    const { sentences } = buildReadingModel(document, { useReadability: false });

    expect(sentenceIndexAt(sentences, 0)).toBe(0);
    expect(sentenceIndexAt(sentences, 4)).toBe(1); // the space between sentences
    expect(sentenceIndexAt(sentences, 7)).toBe(1);
    expect(sentenceIndexAt(sentences, 10)).toBe(2); // inside the separator
    expect(sentenceIndexAt(sentences, 99)).toBe(-1);
  });
});
