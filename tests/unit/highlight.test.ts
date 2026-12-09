import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Highlighter,
  SENTENCE_HIGHLIGHT,
  WORD_HIGHLIGHT,
  type HighlightEnv,
} from '@/shared/highlight/highlighter';
import {
  findDemoTextNode,
  pickLocale,
  sentenceSpansInTextNode,
  wordRangeIn,
} from '@/shared/highlight/paragraph-ranges';
import { DEFAULT_BAND, ScrollFollower, scrollDeltaFor } from '@/shared/highlight/scroll-follower';

function fakeEnv() {
  const entries = new Map<string, AbstractRange>();
  const env: HighlightEnv = {
    set: (name, range) => void entries.set(name, range),
    delete: (name) => void entries.delete(name),
  };
  return { env, entries };
}

function paragraph(html: string): Text {
  document.body.innerHTML = html;
  return findDemoTextNode(document)!;
}

const PARAGRAPH = `<article><p class="byline">By Someone</p><p>
  Reading aloud is older than silent reading. For most of history, a page
  was something you heard. Monks read under their breath.
</p></article>`;

describe('Highlighter', () => {
  it('sets, moves and clears the sentence highlight', () => {
    const { env, entries } = fakeEnv();
    const highlighter = new Highlighter(env);
    const a = document.createRange();
    const b = document.createRange();

    highlighter.setSentence(a);
    expect(entries.get(SENTENCE_HIGHLIGHT)).toBe(a);
    highlighter.setSentence(b);
    expect(entries.get(SENTENCE_HIGHLIGHT)).toBe(b);
    highlighter.clear();
    expect(entries.size).toBe(0);
    expect(highlighter.sentence).toBeNull();
  });

  it('clears the word when the sentence moves', () => {
    const { env, entries } = fakeEnv();
    const highlighter = new Highlighter(env);
    highlighter.setSentence(document.createRange());
    highlighter.setWord(document.createRange());
    expect(entries.has(WORD_HIGHLIGHT)).toBe(true);

    highlighter.setSentence(document.createRange());
    expect(entries.has(WORD_HIGHLIGHT)).toBe(false);
    expect(highlighter.word).toBeNull();
  });
});

describe('sentence ranges over one text node', () => {
  it('finds the first long paragraph, skipping short ones', () => {
    const node = paragraph(PARAGRAPH);
    expect(node.data).toContain('Reading aloud');
  });

  it('splits sentences across source line breaks with exact offsets', () => {
    const node = paragraph(PARAGRAPH);
    const spans = sentenceSpansInTextNode(node, 'en');

    expect(spans.map((s) => s.text)).toEqual([
      'Reading aloud is older than silent reading.',
      'For most of history, a page   was something you heard.',
      'Monks read under their breath.',
    ]);
    for (const span of spans) {
      expect(node.data.slice(span.start, span.end).replace(/\s/g, ' ')).toBe(span.text);
      expect(span.range.startContainer).toBe(node);
      expect([span.range.startOffset, span.range.endOffset]).toEqual([span.start, span.end]);
    }
  });

  it('maps a word boundary to a range inside the sentence', () => {
    const node = paragraph(PARAGRAPH);
    const [, second] = sentenceSpansInTextNode(node, 'en');

    const word = wordRangeIn(second!, 4, 4)!;
    expect(node.data.slice(word.startOffset, word.endOffset)).toBe('most');
    // Missing charLength: read to the next space.
    const guessed = wordRangeIn(second!, 12, 0)!;
    expect(node.data.slice(guessed.startOffset, guessed.endOffset)).toBe('history,');
    expect(wordRangeIn(second!, 999, 3)).toBeNull();
  });
});

describe('pickLocale', () => {
  it('canonicalises valid tags and repairs underscores', () => {
    expect(pickLocale('en-us')).toBe('en-US');
    expect(pickLocale('en_US')).toBe('en-US');
    expect(() => new Intl.Segmenter(pickLocale('en_US'))).not.toThrow();
  });

  it('falls through invalid and empty candidates to en', () => {
    expect(pickLocale('', 'not a tag!', 'fr')).toBe('fr');
    expect(pickLocale(undefined, null, '@@')).toBe('en');
    expect(pickLocale(`en-${'x'.repeat(40)}`)).toBe('en');
  });
});

describe('scrollDeltaFor', () => {
  const vh = 1000;

  it('is 0 inside the band', () => {
    expect(scrollDeltaFor({ top: 300, bottom: 400 }, vh)).toBe(0);
  });

  it('scrolls a sentence below the band up to the band top', () => {
    expect(scrollDeltaFor({ top: 900, bottom: 950 }, vh)).toBe(900 - vh * DEFAULT_BAND.top);
  });

  it('scrolls a sentence above the band down to the band top', () => {
    expect(scrollDeltaFor({ top: -100, bottom: -50 }, vh)).toBe(-350);
  });

  it('aligns a sentence taller than the band with the band top', () => {
    expect(scrollDeltaFor({ top: 250, bottom: 900 }, vh)).toBe(0 + 250 - 250);
    expect(scrollDeltaFor({ top: 260, bottom: 900 }, vh)).toBe(10);
  });
});

describe('ScrollFollower', () => {
  afterEach(() => vi.restoreAllMocks());

  const rangeAt = (top: number) => ({
    getBoundingClientRect: () => ({ top, bottom: top + 20 }) as DOMRect,
  });

  it('scrolls the window when the sentence leaves the band', () => {
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    const follower = new ScrollFollower(window);

    expect(follower.follow(rangeAt(window.innerHeight * 0.3))).toBe('in-band');
    expect(follower.follow(rangeAt(window.innerHeight * 2))).toBe('scrolled');
    expect(scrollBy).toHaveBeenCalledTimes(1);
    follower.dispose();
  });

  it('pauses after a user wheel and resumes when the sentence is back in the band', () => {
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    const follower = new ScrollFollower(window);

    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
    expect(follower.paused).toBe(true);
    expect(follower.follow(rangeAt(window.innerHeight * 2))).toBe('paused');
    expect(scrollBy).not.toHaveBeenCalled();

    expect(follower.follow(rangeAt(window.innerHeight * 0.3))).toBe('in-band');
    expect(follower.paused).toBe(false);
    follower.dispose();
  });

  it('resumes when the user scrolls the current sentence back into the band', () => {
    vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    const follower = new ScrollFollower(window);
    let top = window.innerHeight * 0.3;
    const current = { getBoundingClientRect: () => ({ top, bottom: top + 20 }) as DOMRect };
    follower.follow(current);

    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 500 }));
    top = -400;
    window.dispatchEvent(new Event('scroll'));
    expect(follower.paused).toBe(true);

    top = window.innerHeight * 0.4;
    window.dispatchEvent(new Event('scroll'));
    expect(follower.paused).toBe(false);
    follower.dispose();
  });

  it('pauses on scroll keys but not on typing in a field', () => {
    const follower = new ScrollFollower(window);
    document.body.innerHTML = '<input id="field">';
    const field = document.querySelector('#field')!;

    field.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(follower.paused).toBe(false);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }));
    expect(follower.paused).toBe(true);

    follower.resume();
    expect(follower.paused).toBe(false);
    follower.dispose();
  });
});
