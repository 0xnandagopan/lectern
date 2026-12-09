// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { CharAlignment } from '@/shared/providers/elevenlabs/api';
import { mapAlignment, marksForRequest, refineWithNormalized } from '@/shared/providers/elevenlabs/alignment';
import { alignmentFixture, allAlignmentFixtures, paragraphTimings } from './fixtures';

function wordsOf(text: string, alignment: CharAlignment) {
  return mapAlignment(text, alignment).words.map((w) => ({ ...w, word: text.slice(w.start, w.end) }));
}

/** Builds an alignment from per-code-point entries with 0.1 s per entry. */
function synthetic(chars: string[]): CharAlignment {
  return {
    characters: chars,
    character_start_times_seconds: chars.map((_, i) => i / 10),
    character_end_times_seconds: chars.map((_, i) => (i + 1) / 10),
  };
}

describe('mapAlignment on live ElevenLabs recordings', () => {
  it.each(allAlignmentFixtures().map((f) => [f.id, f] as const))(
    '%s: `alignment` is the input, one entry per code point, fully timed',
    (_id, f) => {
      expect(f.alignment.characters.join('')).toBe(f.text);
      expect(f.alignment.characters).toEqual([...f.text]);

      const mapped = mapAlignment(f.text, f.alignment);
      expect(mapped.stats).toMatchObject({ exact: true, skippedAlignment: 0, estimatedWords: 0 });
      expect(mapped.stats.matched).toBe(f.text.length);
      for (let k = 1; k < mapped.words.length; k++) {
        expect(mapped.words[k]!.t0).toBeGreaterThanOrEqual(mapped.words[k - 1]!.t0);
      }
      for (const w of mapped.words) expect(w.t1).toBeGreaterThanOrEqual(w.t0);
    },
  );

  it('times "$1,234.50" as one span covering the spoken expansion', () => {
    const f = alignmentFixture('numbers');
    const money = wordsOf(f.text, f.alignment).find((w) => w.word === '1,234.50')!;
    // "one thousand two hundred thirty-four dollars and fifty cents" takes seconds, not a blink.
    expect(money.t1 - money.t0).toBeGreaterThan(1.5);
    // The "$" sits outside the word but still has a time, before the digits.
    const dollar = mapAlignment(f.text, f.alignment).charTimes[f.text.indexOf('$')];
    expect(dollar).not.toBeNull();
    expect(dollar!.t0).toBeLessThanOrEqual(money.t0);
  });

  it('counts an emoji with a skin-tone modifier as two entries but four UTF-16 units', () => {
    const f = alignmentFixture('emoji');
    expect(f.text.length - f.alignment.characters.length).toBe(3);
    const mapped = mapAlignment(f.text, f.alignment);
    expect(mapped.stats.matched).toBe(f.text.length);
    const after = wordsOf(f.text, f.alignment).find((w) => w.word === 'cheered')!;
    expect(after.start).toBe(f.text.indexOf('cheered'));
  });

  it('keeps smart quotes and the em dash at their own offsets', () => {
    const f = alignmentFixture('quotes');
    const words = wordsOf(f.text, f.alignment).map((w) => w.word);
    expect(words).toEqual(['Don’t', 'stop', 'she', 'said', 'it’s', 'fine', 'really']);
  });

  it('segments unspaced Japanese into timed words', () => {
    const f = alignmentFixture('japanese');
    const words = wordsOf(f.text, f.alignment);
    expect(words.length).toBeGreaterThan(1);
    expect(words.map((w) => w.word).join('')).toBe('東京は今日晴れです');
  });

  it.each(['v4-tag', 'v4turbo-tag', 'v3-tag'])('%s: the audio tag is aligned like text and dropped from request marks', (id) => {
    const f = alignmentFixture(id);
    const prefix = f.text.slice(0, f.text.indexOf(']') + 2);
    const words = mapAlignment(f.text, f.alignment).words;
    expect(f.text.slice(words[0]!.start, words[0]!.end)).toBe(prefix.slice(1, -2));

    const marks = marksForRequest(words, prefix.length);
    const request = f.text.slice(prefix.length);
    expect(marks.map((m) => request.slice(m.start, m.end))).toEqual(['Dr', 'Lee', 'paid', '1,234.50', 'today']);
  });

  it('stream and non-stream calls give the same characters for the same text', () => {
    const s = alignmentFixture('numbers');
    const n = alignmentFixture('numbers-nonstream');
    expect(n.alignment.characters).toEqual(s.alignment.characters);
    expect(n.normalized_alignment.characters).toEqual(s.normalized_alignment.characters);
  });
});

describe('normalized_alignment is not offset-compatible with the input', () => {
  it('flash pads with spaces and straightens typography', () => {
    const f = alignmentFixture('quotes');
    expect(f.normalized_alignment.characters.join('')).toBe(` "Don't stop," she said--'it's fine'... really. `);
  });

  it('flash drops emoji, collapses whitespace and rewrites symbols', () => {
    expect(alignmentFixture('emoji').normalized_alignment.characters.join('')).toBe(' We shipped it and the team cheered . ');
    expect(alignmentFixture('misc').normalized_alignment.characters.join('')).toBe(
      ' Version 2.0 shipped 12/08/2026 at 10:30 PM. It was 50degF outside. ',
    );
  });

  it('flash transliterates Japanese', () => {
    expect(alignmentFixture('japanese').normalized_alignment.characters.join('')).not.toContain('東');
  });

  it('apply_text_normalization=on spells numbers out', () => {
    const f = alignmentFixture('numbers-norm-on');
    expect(f.normalized_alignment.characters.join('')).toContain('one thousand two hundred thirty-four dollars and fifty cents');
  });

  it('v3 and v4 return it unchanged, tag included', () => {
    for (const id of ['v4-tag', 'v4turbo-tag', 'v3-tag']) {
      const f = alignmentFixture(id);
      expect(f.normalized_alignment.characters.join('')).toBe(f.text);
    }
  });

  it('the mapper still recovers from it: folded quotes match, expanded numbers get interpolated', () => {
    const q = alignmentFixture('quotes');
    const mq = mapAlignment(q.text, q.normalized_alignment);
    expect(mq.stats.estimatedWords).toBe(0);

    const n = alignmentFixture('numbers-norm-on');
    const words = wordsOf(n.text, n.normalized_alignment);
    const byWord = Object.fromEntries(words.map((w) => [w.word, w]));
    expect(byWord['cost']!.estimated).toBe(false);
    expect(byWord['quarter']!.estimated).toBe(false);
    expect(byWord['1,234.50']!.estimated).toBe(true);
    expect(byWord['1,234.50']!.t0).toBeGreaterThanOrEqual(byWord['cost']!.t1);
    expect(byWord['1,234.50']!.t1).toBeLessThanOrEqual(byWord['up']!.t0);
  });
});

describe('refineWithNormalized', () => {
  function refined(id: string) {
    const f = alignmentFixture(id);
    const raw = mapAlignment(f.text, f.alignment).words;
    const out = refineWithNormalized(f.text, raw, f.normalized_alignment);
    const at = (ws: typeof raw, word: string) => ws.find((w) => f.text.slice(w.start, w.end) === word)!;
    return { f, raw, out, at };
  }

  it.each(['numbers', 'abbrev', 'quotes', 'emoji', 'cyrillic', 'japanese', 'paragraph', 'v4-tag'])(
    '%s: leaves times alone when nothing was expanded or nothing lines up',
    (id) => {
      const { raw, out } = refined(id);
      expect(out).toEqual(raw);
    },
  );

  it('matches a repeated word to the right occurrence after an expanded number', () => {
    // "I bought 100 one-dollar bills." is spoken "I bought one hundred one-dollar bills."
    const { f, out, at } = refined('repeat-after-number');
    const norm = f.normalized_alignment;
    const text = norm.characters.join('');
    const secondOne = text.indexOf('one', text.indexOf('hundred'));
    expect(at(out, 'one').t0).toBeCloseTo(norm.character_start_times_seconds[secondOne]!, 3);
    // "100" spans "one hundred", from after "bought" to the second "one".
    expect(at(out, '100').t0).toBeCloseTo(at(out, 'bought').t1, 3);
    expect(at(out, '100').t1).toBeCloseTo(at(out, 'one').t0, 3);
  });

  it('matches a repeated word to the right occurrence before an expanded number', () => {
    // "Only one 100-page report." is spoken "Only one one hundred-page report."
    const { f, out, at } = refined('repeat-before-number');
    const norm = f.normalized_alignment;
    const firstOne = norm.characters.join('').indexOf('one');
    expect(at(out, 'one').t0).toBeCloseTo(norm.character_start_times_seconds[firstOne]!, 3);
    expect(at(out, '100').t0).toBeGreaterThanOrEqual(at(out, 'one').t1);
  });

  it('moves words after an expanded number to when they are spoken (normalization=on)', () => {
    const { f, raw, out, at } = refined('numbers-norm-on');
    const norm = f.normalized_alignment;
    const text = norm.characters.join('');
    const percentEnd = norm.character_end_times_seconds[text.indexOf('percent') + 'percent'.length - 1]!;
    // Raw alignment has "on" starting before "percent" is even said.
    expect(at(raw, 'on').t0).toBeLessThan(percentEnd);
    expect(at(out, 'on').t0).toBeGreaterThanOrEqual(percentEnd);
    // "12.5" now runs through "twelve point five percent", up to "on".
    expect(at(out, '12.5').t1).toBeGreaterThanOrEqual(percentEnd);
    expect(at(out, '12.5').t1).toBeLessThanOrEqual(at(out, 'on').t0);
    for (let k = 1; k < out.length; k++) expect(out[k]!.t0).toBeGreaterThanOrEqual(out[k - 1]!.t0);
    expect(out.every((w) => !w.estimated)).toBe(true);
  });
});

describe('mapAlignment drift handling (synthetic)', () => {
  it('skips alignment entries the input does not have', () => {
    const text = 'one two three';
    const m = mapAlignment(text, synthetic([...'one XYZtwo three']));
    expect(m.stats.skippedAlignment).toBe(3);
    expect(m.words.map((w) => [text.slice(w.start, w.end), w.estimated])).toEqual([
      ['one', false],
      ['two', false],
      ['three', false],
    ]);
  });

  it('leaves input the alignment lacks untimed and interpolates its words', () => {
    const text = '[whispers] Hello there';
    const m = mapAlignment(text, synthetic([...'Hello there']));
    expect(m.charTimes[0]).toBeNull();
    expect(m.stats.matched).toBe('Hello there'.length);
    const [tag, hello] = m.words;
    expect(tag!.estimated).toBe(true);
    expect(tag!.t1).toBeLessThanOrEqual(hello!.t0);
  });

  it('returns estimated words in order when nothing matches', () => {
    const text = 'alpha beta';
    const m = mapAlignment(text, synthetic([...'zzzzzz']));
    expect(m.stats.matched).toBe(0);
    expect(m.words.every((w) => w.estimated)).toBe(true);
    expect(m.words[1]!.t0).toBeGreaterThanOrEqual(m.words[0]!.t0);
  });

  it('accepts a custom word segmenter', () => {
    const text = 'ab cd';
    const m = mapAlignment(text, synthetic([...text]), () => [{ start: 0, end: 5 }]);
    expect(m.words).toEqual([{ start: 0, end: 5, t0: 0, t1: 0.5, estimated: false }]);
  });
});

describe('paragraph word-timing fixture for the highlighter demo', () => {
  it('has one ordered mark per word, inside the text', () => {
    const { text, marks } = paragraphTimings();
    expect(marks.length).toBe(text.match(/[\p{L}\p{N}]+/gu)!.length);
    expect(text.slice(marks[0]!.start, marks[0]!.end)).toBe('Lectern');
    expect(text.slice(marks.at(-1)!.start, marks.at(-1)!.end)).toBe('chore');
    for (let k = 1; k < marks.length; k++) {
      expect(marks[k]!.start).toBeGreaterThanOrEqual(marks[k - 1]!.end);
      expect(marks[k]!.t0).toBeGreaterThanOrEqual(marks[k - 1]!.t0);
    }
  });
});
