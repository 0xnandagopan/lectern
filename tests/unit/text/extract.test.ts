import { Readability } from '@mozilla/readability';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildReadingModel } from '@/shared/text';
import { mapCloneNodes, retainLiveText } from '@/shared/text/extract';
import { loadPage, squash } from './helpers';

const PARAGRAPH =
  'This paragraph is long enough for Readability to treat the page as an article. ' +
  'It repeats a few plain sentences so the score clears the threshold. ';

function articlePage(body: string): string {
  return `<!doctype html><html lang="en"><head><title>Test Title</title></head><body>${body}</body></html>`;
}

describe('extraction', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('maps Readability output to live nodes and restores the title heading', () => {
    loadPage(
      articlePage(
        `<nav><a href="#">Home</a> <a href="#">About</a></nav>` +
          `<article><h1>Test Title</h1><p>${PARAGRAPH.repeat(4)}</p><p>${PARAGRAPH.repeat(3)}</p></article>` +
          `<div class="comments"><p>Nice post! Very helpful, thanks for writing it.</p></div>`,
      ),
    );
    const { extraction, textMap, sentences } = buildReadingModel(document);

    expect(extraction).toMatchObject({ source: 'readability', title: 'Test Title', droppedTextNodes: 0 });
    expect(sentences[0]!.text).toBe('Test Title');
    expect(textMap.text).not.toContain('Home');
    expect(textMap.text).not.toContain('Nice post');
    // Every segment points at a live node in the page, not at the clone.
    expect(textMap.segments.every((s) => s.node.ownerDocument === document && s.node.isConnected)).toBe(true);
  });

  it('falls back to the body when Readability throws', () => {
    loadPage(articlePage('<nav>Menu</nav><p>Body text.</p>'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Readability.prototype, 'parse').mockImplementation(() => {
      throw new Error('boom');
    });
    const { extraction, sentences } = buildReadingModel(document);

    expect(extraction).toMatchObject({ source: 'body', fallbackReason: 'readability-error' });
    expect(sentences.map((s) => s.text)).toEqual(['Body text.']);
  });

  it('falls back to the body when Readability returns nothing', () => {
    loadPage(articlePage('<p>Body text.</p>'));
    vi.spyOn(Readability.prototype, 'parse').mockReturnValue(null);
    const { extraction, sentences } = buildReadingModel(document);

    expect(extraction).toMatchObject({ source: 'body', fallbackReason: 'no-article' });
    expect(sentences.map((s) => s.text)).toEqual(['Body text.']);
  });

  it('reads the body when everything Readability kept is skipped', () => {
    loadPage(articlePage('<pre>const onlyCode = true;</pre>'));
    const { extraction, textMap } = buildReadingModel(document);

    expect(extraction).toMatchObject({ source: 'body', fallbackReason: 'no-live-text' });
    expect(textMap.skipped.map((s) => s.reason)).toEqual(['code']);
  });

  it('recovers a node Readability rebuilt through its mapped neighbour', () => {
    loadPage(articlePage('<p>Before <a href="javascript:void(0)">the link</a> after.</p>'));
    const clone = document.cloneNode(true) as Document;
    const liveFor = mapCloneNodes(document, clone);
    // What Readability does to javascript: links: swap in a new text node.
    const link = clone.querySelector('a')!;
    link.replaceWith(clone.createTextNode('the link'));

    const { retained, droppedTextNodes } = retainLiveText(clone.body, liveFor);

    expect(droppedTextNodes).toBe(0);
    expect(Array.from(retained, (node) => node.data)).toEqual(['Before ', 'the link', ' after.']);
    expect(Array.from(retained).every((node) => node.ownerDocument === document)).toBe(true);
  });

  it('drops text that has no live counterpart and counts it', () => {
    loadPage(articlePage('<p>Kept text.</p>'));
    const clone = document.cloneNode(true) as Document;
    const liveFor = mapCloneNodes(document, clone);
    clone.querySelector('p')!.append(clone.createTextNode(' Invented by Readability.'));

    const { retained, droppedTextNodes, droppedChars } = retainLiveText(clone.body, liveFor);

    expect(Array.from(retained, (node) => node.data)).toEqual(['Kept text.']);
    expect({ droppedTextNodes, droppedChars }).toEqual({ droppedTextNodes: 1, droppedChars: 24 });
  });

  it('reads a page with no text as empty', () => {
    loadPage(articlePage('<img alt="only an image" src="data:,">'));
    const model = buildReadingModel(document);

    expect(model.extraction).toMatchObject({ source: 'body', fallbackReason: 'no-article' });
    expect(squash(model.textMap.text)).toBe('');
    expect(model.sentences).toEqual([]);
    expect(model.chunks).toEqual([]);
    expect(model.textMap.rangeFor(0, 0).collapsed).toBe(true);
    expect(model.textMap.offsetAt(document.body, 0)).toBeNull();
  });
});
