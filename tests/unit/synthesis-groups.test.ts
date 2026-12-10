import { describe, expect, it } from 'vitest';
import type { TimingMark } from '@/shared/providers/types';
import { marksFor } from './player-fakes';
import {
  MAX_GROUP_CHARS,
  buildCues,
  buildGroup,
  groupBudget,
  groupEnd,
} from '@/shared/player/synthesis-groups';

describe('grouping', () => {
  const sentences = ['One two.', 'Three four.', 'Five six seven.', 'Eight.'];

  it('ramps from one sentence to the full budget', () => {
    expect([0, 1, 2, 3, 9].map((step) => groupBudget(step, MAX_GROUP_CHARS))).toEqual([0, 250, 600, 1500, 1500]);
    expect(groupBudget(3, 400)).toBe(400);
    expect(groupBudget(2, 400)).toBe(400);
  });

  it('packs whole sentences up to the budget, always at least one', () => {
    expect(groupEnd(sentences, 0, 0)).toBe(1);
    // "One two. Three four." is 20 chars.
    expect(groupEnd(sentences, 0, 20)).toBe(2);
    expect(groupEnd(sentences, 0, 19)).toBe(1);
    expect(groupEnd(sentences, 1, 1500)).toBe(4);
    expect(groupEnd(['x'.repeat(2000), 'y.'], 0, 1500)).toBe(1);
  });

  it('joins with a space after end punctuation and a newline after a heading', () => {
    const group = buildGroup(['A heading', 'First line.', '“Quoted.”', 'Last'], 0, 4);
    expect(group.text).toBe('A heading\nFirst line. “Quoted.” Last');
    expect(group.offsets).toEqual([0, 10, 22, 32]);
    for (const [k, offset] of group.offsets.entries()) {
      expect(group.text.slice(offset).startsWith(['A heading', 'First line.', '“Quoted.”', 'Last'][k]!)).toBe(true);
    }
  });
});

describe('buildCues', () => {
  const sentences = ['Zero.', 'One two.', 'Three.'];

  it('maps word marks to sentence-relative offsets and starts each sentence at its first word', () => {
    const group = buildGroup(sentences, 1, 3);
    expect(group.text).toBe('One two. Three.');
    const cues = buildCues(group, sentences, marksFor(group.text));
    expect(cues).toEqual([
      {
        start: 0,
        seek: 0,
        words: [
          { t0: 0, charIndex: 0, charLength: 3 },
          { t0: 0.4, charIndex: 4, charLength: 3 },
        ],
      },
      { start: 0.9, seek: expect.closeTo(0.7, 5), words: [{ t0: 0.9, charIndex: 0, charLength: 5 }] },
    ]);
  });

  it('gives a sentence without marks the end of the previous speech, and keeps starts in order', () => {
    const group = buildGroup(['Hi there.', '🎉', 'Bye.'], 0, 3);
    const marks: TimingMark[] = [
      { start: 0, end: 2, t0: 0.1, t1: 0.3 },
      { start: 3, end: 8, t0: 0.35, t1: 0.8 },
      // "Bye" claims an earlier time than it can have.
      { start: group.offsets[2]!, end: group.offsets[2]! + 3, t0: 0.2, t1: 1.2 },
    ];
    const cues = buildCues(group, ['Hi there.', '🎉', 'Bye.'], marks);
    expect(cues.map((c) => c.start)).toEqual([0.1, 0.8, 0.8]);
    expect(cues[1]!.words).toEqual([]);
    expect(cues[0]!.seek).toBe(0);
  });

  it('drops marks over a separator and clips marks at the sentence end', () => {
    const group = buildGroup(['Ab.', 'Cd.'], 0, 2);
    const marks: TimingMark[] = [
      { start: 3, end: 4, t0: 0.3, t1: 0.35 },
      { start: 0, end: 5, t0: 0, t1: 0.3 },
    ];
    const cues = buildCues(group, ['Ab.', 'Cd.'], marks);
    expect(cues[0]!.words).toEqual([{ t0: 0, charIndex: 0, charLength: 3 }]);
    expect(cues[1]!.words).toEqual([]);
  });

  it('spreads sentences over the duration when the provider gave no timings', () => {
    const group = buildGroup(['Aaaa.', 'Bbbb.'], 0, 2);
    expect(buildCues(group, ['Aaaa.', 'Bbbb.'], null, 11).map((c) => c.start)).toEqual([0, 6]);
    expect(buildCues(group, ['Aaaa.', 'Bbbb.'], null).map((c) => c.start)).toEqual([0, 0]);
  });
});
