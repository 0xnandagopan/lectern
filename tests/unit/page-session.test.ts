import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScrollFollower } from '@/shared/highlight/scroll-follower';
import { mountPlayerFrame, type MountOptions, type PlayerFrame } from '@/shared/player/frame-host';
import { ATTR } from '@/shared/player/page-attributes';
import { MAX_SPOKEN_SPAN_CHARS, startPageSession, type PageSession } from '@/shared/player/page-session';
import { MAX_SENTENCE_LENGTH, parsePageToFrame, type FrameToPage, type PageToFrame } from '@/shared/player/protocol';

vi.mock('@/shared/player/frame-host', () => ({ mountPlayerFrame: vi.fn() }));
// The highlight CSS request goes to the background; here it falls back.
vi.mock('@/shared/highlight/highlight-css', () => ({
  ensureHighlightCss: vi.fn(async () => 'style-element'),
}));

const mount = vi.mocked(mountPlayerFrame);
const root = document.documentElement;

/** A mounted frame that records what the page sends and lets tests send events back. */
function fakeFrame() {
  const sent: PageToFrame[] = [];
  const frame: PlayerFrame = { origin: 'chrome-extension://x', send: (m) => sent.push(m), remove: vi.fn() };
  let onEvent: MountOptions['onEvent'] = () => {};
  mount.mockImplementation(async (_doc, options) => {
    onEvent = options.onEvent;
    return frame;
  });
  return { frame, sent, emit: (message: FrameToPage) => onEvent(message) };
}

const ARTICLE =
  '<h1>Field Notes</h1>' +
  '<figure><img src="data:," alt="A photo"><figcaption>A caption.</figcaption></figure>' +
  '<p id="first">Short first line.</p>' +
  '<p id="second">The second paragraph has <em>two</em> sentences. This is the other one.</p>' +
  '<p id="third">A third <a href="#">with a link</a> in it.</p>';

function lastSeek(sent: PageToFrame[]) {
  return sent.filter((m) => m.type === 'seek').at(-1);
}

/** happy-dom has no caret API; the session calls this one. */
function placeCaret(node: Node, offset: number) {
  Object.defineProperty(document, 'caretPositionFromPoint', {
    configurable: true,
    value: () => ({ offsetNode: node, offset }),
  });
}

/** A trusted plain click on `target`, with the caret placed at `node`/`offset`. */
function click(target: Element, node: Node, offset: number, init: MouseEventInit = {}, trusted = true) {
  placeCaret(node, offset);
  for (const type of ['mousedown', 'click']) {
    const event = new MouseEvent(type, { bubbles: true, button: 0, detail: 1, clientX: 10, clientY: 10, ...init });
    Object.defineProperty(event, 'isTrusted', { value: trusted });
    target.dispatchEvent(event);
  }
}

describe('startPageSession', () => {
  beforeEach(() => {
    document.body.innerHTML =
      '<p>Reading aloud is older than silent reading. For most of history, a page was something you heard.</p>';
    for (const name of Object.values(ATTR)) root.removeAttribute(name);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mount.mockReset();
    root.removeAttribute('lang');
    Reflect.deleteProperty(document, 'caretPositionFromPoint');
    document.getSelection()?.removeAllRanges();
  });

  it('normalises an invalid page language before segmenting', async () => {
    root.lang = 'en_US';
    const { sent } = fakeFrame();

    const session = await startPageSession(document);

    expect(session?.lang).toBe('en-US');
    expect(session?.spans).toHaveLength(2);
    expect(sent[0]).toMatchObject({ type: 'load', lang: 'en-US', driver: 'webspeech' });
    expect(root.getAttribute(ATTR.player)).toBe('connected');
  });

  it('removes its scroll listeners and reports when the frame fails', async () => {
    const dispose = vi.spyOn(ScrollFollower.prototype, 'dispose');
    mount.mockRejectedValue(new Error('player frame did not answer'));

    expect(await startPageSession(document)).toBeNull();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(root.getAttribute(ATTR.player)).toBe('failed');
    expect(root.getAttribute(ATTR.error)).toContain('player frame did not answer');
  });

  it('loads every sentence of every paragraph, including short ones after a figure', async () => {
    document.body.innerHTML = ARTICLE;
    const { sent } = fakeFrame();

    const session = (await startPageSession(document))!;

    expect(sent[0]).toMatchObject({
      type: 'load',
      sentences: [
        'Field Notes',
        'Short first line.',
        'The second paragraph has two sentences.',
        'This is the other one.',
        'A third with a link in it.',
      ],
    });
    expect(root.getAttribute(ATTR.sentenceCount)).toBe('5');
    // Each span's live range reads back as its text, across inline elements.
    session.spans.forEach((span, i) => expect(session.rangeOf(i).toString()).toBe(span.text));
  });

  it('highlights the span the frame starts and maps word boundaries through its offset', async () => {
    document.body.innerHTML = ARTICLE;
    const { emit } = fakeFrame();
    const session = (await startPageSession(document))!;
    session.setWordHighlight(true);

    emit({ type: 'sentence-start', index: 3 });
    expect(root.getAttribute(ATTR.sentence)).toBe('3');
    emit({ type: 'word-boundary', index: 3, charIndex: 5, charLength: 2 });
    expect(root.getAttribute(ATTR.word)).toBe('3:5:2');

    emit({ type: 'state', state: 'idle' });
    expect(root.getAttribute(ATTR.sentence)).toBeNull();
  });

  it('splits a long paragraph with no full stops into spans the frame accepts', async () => {
    const words = Array.from({ length: 2_400 }, (_, i) => `word${i}`).join(' ');
    document.body.innerHTML = `<p>${words}</p>`;
    expect(words.length).toBeGreaterThan(MAX_SENTENCE_LENGTH);
    const { sent } = fakeFrame();

    const session = (await startPageSession(document))!;

    const load = sent[0] as Extract<PageToFrame, { type: 'load' }>;
    expect(load.sentences.length).toBeGreaterThan(1);
    for (const text of load.sentences) expect(text.length).toBeLessThanOrEqual(MAX_SPOKEN_SPAN_CHARS);
    expect(parsePageToFrame(load)).not.toBeNull();
    // Together the pieces still cover the whole paragraph, in order.
    expect(load.sentences.join(' ')).toBe(words);
    expect(new Set(session.spans.map((s) => s.sentenceIndex))).toEqual(new Set([0]));
  });

  it('tells the frame and the page when there is nothing to read', async () => {
    document.body.innerHTML = '<nav><a href="#">Home</a></nav><img src="data:," alt="Only a picture">';
    const { sent } = fakeFrame();

    const session = await startPageSession(document);

    expect(session).not.toBeNull();
    expect(sent[0]).toMatchObject({ type: 'load', sentences: [] });
    expect(root.getAttribute(ATTR.sentenceCount)).toBe('0');
    expect(root.getAttribute(ATTR.error)).toMatch(/^no-text: /);
  });

  describe('read from here', () => {
    it('starts at the sentence holding the selection start, without playing', async () => {
      document.body.innerHTML = ARTICLE;
      const { sent } = fakeFrame();
      const text = document.querySelector('#second')!.lastChild!; // " sentences. This is the other one."
      const range = document.createRange();
      range.setStart(text, 14);
      range.setEnd(text, 20);

      await startPageSession(document, { startAt: range });

      expect(lastSeek(sent)).toEqual({ type: 'seek', index: 3, play: false });
      expect(root.getAttribute(ATTR.sentence)).toBe('3');
    });

    it('reads from the next sentence when the selection starts in a skipped caption', async () => {
      document.body.innerHTML = ARTICLE;
      const { sent } = fakeFrame();
      const caption = document.querySelector('figcaption')!.firstChild!;
      const range = document.createRange();
      range.setStart(caption, 2);
      range.setEnd(caption, 6);

      const session = (await startPageSession(document))!;
      expect(session.readFrom(range, true)).toBe(true);

      expect(lastSeek(sent)).toEqual({ type: 'seek', index: 1, play: true });
    });

    it('ignores a selection outside the reading scope', async () => {
      document.body.innerHTML = ARTICLE;
      const footer = document.createElement('footer');
      footer.textContent = 'Not read.';
      document.documentElement.append(footer);
      const { sent } = fakeFrame();
      const range = document.createRange();
      range.selectNodeContents(footer);

      const session = (await startPageSession(document, { startAt: range }))!;

      expect(session.readFrom(range, true)).toBe(false);
      expect(lastSeek(sent)).toBeUndefined();
      footer.remove();
    });
  });

  describe('click to seek', () => {
    let session: PageSession;
    let sent: PageToFrame[];

    beforeEach(async () => {
      document.body.innerHTML = ARTICLE;
      ({ sent } = fakeFrame());
      session = (await startPageSession(document))!;
    });

    it('seeks to the clicked sentence and plays', () => {
      const second = document.querySelector('#second')!;
      click(second, second.lastChild!, 20);

      expect(lastSeek(sent)).toEqual({ type: 'seek', index: 3, play: true });
      expect(root.getAttribute(ATTR.sentence)).toBe('3');
      expect(session.spans[3]!.text).toBe('This is the other one.');
    });

    it('seeks from text inside an inline element', () => {
      const em = document.querySelector('em')!;
      click(em, em.firstChild!, 1);

      expect(lastSeek(sent)).toEqual({ type: 'seek', index: 2, play: true });
    });

    it('ignores links, modifier keys, drags, double clicks and synthetic clicks', () => {
      const link = document.querySelector('a')!;
      click(link, link.firstChild!, 2);
      const third = document.querySelector('#third')!;
      click(third, third.firstChild!, 2, { altKey: true });
      click(third, third.firstChild!, 2, { detail: 2 });
      click(third, third.firstChild!, 2, {}, false); // dispatched by the page
      // Pressed at one point, released 40px away: a drag.
      placeCaret(third.firstChild!, 2);
      for (const [type, x] of [['mousedown', 10], ['click', 50]] as const) {
        const event = new MouseEvent(type, { bubbles: true, button: 0, detail: 1, clientX: x, clientY: 10 });
        Object.defineProperty(event, 'isTrusted', { value: true });
        third.dispatchEvent(event);
      }

      expect(lastSeek(sent)).toBeUndefined();
    });

    it('ignores a click that ends a text selection', () => {
      const third = document.querySelector('#third')!;
      document.getSelection()!.selectAllChildren(third);
      click(third, third.firstChild!, 2);

      expect(lastSeek(sent)).toBeUndefined();
    });

    it('ignores clicks outside the reading scope and on skipped content', () => {
      const caption = document.querySelector('figcaption')!;
      click(caption, caption.firstChild!, 3);
      const footer = document.createElement('footer');
      footer.textContent = 'After the article.';
      document.body.append(footer);
      click(footer, footer.firstChild!, 3);

      expect(lastSeek(sent)).toBeUndefined();
    });
  });
});
