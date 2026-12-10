import { browser } from 'wxt/browser';
import { ensureHighlightCss } from '@/shared/highlight/highlight-css';
import { Highlighter, highlightApiAvailable } from '@/shared/highlight/highlighter';
import { pickLocale, wordRangeIn, type SpokenSpan } from '@/shared/highlight/paragraph-ranges';
import { ScrollFollower } from '@/shared/highlight/scroll-follower';
import {
  DEFAULT_MAX_CHUNK_CHARS,
  buildReadingModel,
  chunkSentences,
  sentenceIndexAt,
  type ReadingModel,
} from '@/shared/text';
import { mountPlayerFrame, type PlayerFrame } from './frame-host';
import { ATTR } from './page-attributes';
import { MAX_SENTENCES, MAX_SENTENCE_LENGTH, type DriverName, type FrameToPage } from './protocol';

export interface PageSession {
  frame: PlayerFrame;
  model: ReadingModel;
  /** What the player speaks, in order. Player indexes point into this. */
  spans: SpokenSpan[];
  lang: string;
  /** Re-sends the spans with another driver (e2e uses the timer). */
  load(driver: DriverName, msPerChar?: number): void;
  setWordHighlight(on: boolean): void;
  /** Live range of span `index` on the page. */
  rangeOf(index: number): Range;
  /**
   * Moves playback to the span that holds the start of `range`, for "read
   * from here". Returns false, and does nothing, when the start is outside
   * the reading scope or `range` is null.
   */
  readFrom(range: AbstractRange | null, play: boolean): boolean;
  /** Called for every valid frame event, after the session has handled it. */
  onEvent?: (message: FrameToPage) => void;
}

export interface SessionOptions {
  /** The user's selection when they clicked the toolbar button. */
  startAt?: AbstractRange | null;
}

/**
 * Longest span sent to the player. A sentence longer than this (a paragraph
 * with no full stops) is split at a comma or space, the way synthesis chunks
 * are (architecture.md §3.4).
 */
export const MAX_SPOKEN_SPAN_CHARS = Math.min(DEFAULT_MAX_CHUNK_CHARS, MAX_SENTENCE_LENGTH);

/** A pointer that moves further than this between press and release dragged. */
const DRAG_DISTANCE_PX = 4;

/** Clicks on these keep their own meaning and never seek. */
const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button',
  'input',
  'textarea',
  'select',
  'option',
  'label',
  'summary',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="button"]',
  '[role="link"]',
].join(', ');

const ELEMENT_NODE = 1;

/**
 * Where the player page can live. On Chrome, `getURL` returns the
 * `use_dynamic_url` address, which redirects to the extension id's origin
 * (seen on Chromium 153). Firefox serves the page at the `getURL` origin.
 */
function playerFrameOrigins(playerUrl: string): string[] {
  const origins = [new URL(playerUrl).origin];
  if (playerUrl.startsWith('chrome-extension:')) origins.push(`chrome-extension://${browser.runtime.id}`);
  return origins;
}

function setAttrOn(root: Element, name: string, value: string | null): void {
  if (value == null) root.removeAttribute(name);
  else root.setAttribute(name, value);
}

/**
 * The spans the player speaks: one per sentence, with sentences longer than
 * {@link MAX_SPOKEN_SPAN_CHARS} split into pieces, and at most
 * `MAX_SENTENCES` of them.
 */
export function spokenSpans(model: ReadingModel): SpokenSpan[] {
  const pieces = chunkSentences(model.textMap, model.sentences, {
    maxChars: MAX_SPOKEN_SPAN_CHARS,
    maxSentences: 1,
  });
  if (pieces.length > MAX_SENTENCES) {
    console.warn(`Lectern: reading the first ${MAX_SENTENCES} of ${pieces.length} sentences`);
  }
  return pieces.slice(0, MAX_SENTENCES).map((piece) => ({
    text: piece.text,
    start: piece.start,
    end: piece.end,
    sentenceIndex: piece.sentenceStart,
  }));
}

/** The user's selection as a range, or null when nothing is selected. */
export function selectionRange(doc: Document): Range | null {
  const selection = doc.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  return selection.getRangeAt(0).cloneRange();
}

/** The DOM point under the pointer, from whichever caret API the browser has. */
function caretAt(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  const d = doc as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof d.caretPositionFromPoint === 'function') {
    const position = d.caretPositionFromPoint(x, y);
    return position ? { node: position.offsetNode, offset: position.offset } : null;
  }
  if (typeof d.caretRangeFromPoint === 'function') {
    const range = d.caretRangeFromPoint(x, y);
    return range ? { node: range.startContainer, offset: range.startOffset } : null;
  }
  return null;
}

/**
 * Reading session in the content script: extracts the article with the text
 * pipeline, styles the highlights, mounts the player frame, loads every
 * sentence into it and moves the highlight as the frame reports progress.
 * While it runs, a plain click on a sentence jumps playback there.
 *
 * Resolves to null when setup fails, after removing what it added and
 * recording the reason in `data-lectern-error`.
 */
export async function startPageSession(
  doc: Document,
  options: SessionOptions = {},
): Promise<PageSession | null> {
  const root = doc.documentElement;
  const cleanup: (() => void)[] = [];
  try {
    return await setUpSession(doc, options, cleanup);
  } catch (error) {
    for (const undo of cleanup) undo();
    setAttrOn(root, ATTR.player, 'failed');
    setAttrOn(root, ATTR.error, `setup: ${String(error)}`);
    return null;
  }
}

async function setUpSession(
  doc: Document,
  options: SessionOptions,
  cleanup: (() => void)[],
): Promise<PageSession> {
  const root = doc.documentElement;
  const win = doc.defaultView ?? window;
  const setAttr = (name: string, value: string | null) => setAttrOn(root, name, value);

  setAttr(ATTR.player, 'mounting');
  const cssMethod = await ensureHighlightCss(doc);
  setAttr(ATTR.highlightCss, cssMethod);

  const lang = pickLocale(root.lang, navigator.language);
  const model = buildReadingModel(doc);
  const { textMap, sentences } = model;
  const spans = spokenSpans(model);
  // Index of the first span of each sentence. A split sentence has several.
  const firstSpanOf: number[] = [];
  spans.forEach((span, i) => (firstSpanOf[span.sentenceIndex] ??= i));
  // From the first read character to the last: what counts as the article.
  const scope = textMap.rangeFor(0, textMap.text.length);

  // The overlay fallback (architecture.md §5.3) is not built yet.
  const highlighter = highlightApiAvailable() ? new Highlighter() : null;
  const follower = new ScrollFollower(win);
  cleanup.push(() => follower.dispose());
  let wordHighlight = false;

  const rangeOf = (index: number) => {
    const span = spans[index]!;
    return textMap.rangeFor(span.start, span.end);
  };

  const showSpan = (index: number) => {
    const range = rangeOf(index);
    highlighter?.setSentence(range);
    follower.follow(range);
    setAttr(ATTR.sentence, String(index));
    setAttr(ATTR.word, null);
  };

  const clearHighlight = () => {
    highlighter?.clear();
    setAttr(ATTR.sentence, null);
    setAttr(ATTR.word, null);
  };

  /** The span that holds a text offset, or the next one. -1 past the end. */
  const spanAtOffset = (offset: number): number => {
    const sentence = sentenceIndexAt(sentences, offset);
    let index = sentence < 0 ? undefined : firstSpanOf[sentence];
    if (index === undefined) return -1;
    while (spans[index + 1]?.sentenceIndex === sentence && spans[index]!.end <= offset) index += 1;
    return index;
  };

  /**
   * The span at a DOM point. `block` requires the point to sit in the
   * sentence's own block element (a click on it); `scope` accepts any point
   * between the first and last read text, so a selection that starts in a
   * skipped caption reads from the next sentence.
   */
  const spanAtPoint = (node: Node, offset: number, within: 'block' | 'scope'): number => {
    let inScope = false;
    try {
      inScope = scope.comparePoint(node, offset) === 0;
    } catch {
      // A node in another document, or a doctype.
    }
    if (!inScope) return -1;
    const textOffset = textMap.offsetAt(node, offset);
    const index = textOffset == null ? -1 : spanAtOffset(textOffset);
    if (index < 0 || within === 'scope') return index;
    const sentence = sentences[spans[index]!.sentenceIndex]!;
    return textMap.blocks[sentence.blockIndex]?.element.contains(node) ? index : -1;
  };

  const seek = (index: number, play: boolean) => {
    // Seeking is an explicit "read here": follow the text again.
    follower.resume();
    // Move the highlight now. When speech can't start yet (Chrome wants a
    // click inside the frame first), the frame still sits on this sentence.
    showSpan(index);
    frame.send({ type: 'seek', index, play });
  };

  const handle = (message: FrameToPage) => {
    switch (message.type) {
      case 'sentence-start':
        if (spans[message.index]) showSpan(message.index);
        break;
      case 'word-boundary': {
        const span = spans[message.index];
        if (!span || !wordHighlight) return;
        highlighter?.setWord(wordRangeIn(textMap, span, message.charIndex, message.charLength));
        setAttr(ATTR.word, `${message.index}:${message.charIndex}:${message.charLength}`);
        break;
      }
      case 'state':
        setAttr(ATTR.state, message.state);
        if (message.state === 'idle') clearHighlight();
        break;
      case 'ended':
        clearHighlight();
        break;
      case 'error':
        setAttr(ATTR.error, `${message.code}: ${message.message}`);
        break;
    }
    session?.onEvent?.(message);
  };

  let session: PageSession | null = null;
  const playerUrl = browser.runtime.getURL('/player.html');
  // mountPlayerFrame removes its own element when it fails.
  const frame: PlayerFrame = await mountPlayerFrame(doc, {
    playerUrl,
    frameOrigins: playerFrameOrigins(playerUrl),
    onEvent: handle,
  });
  cleanup.push(() => frame.remove());
  setAttr(ATTR.player, 'connected');

  const readFrom = (range: AbstractRange | null, play: boolean): boolean => {
    if (!range) return false;
    const index = spanAtPoint(range.startContainer, range.startOffset, 'scope');
    if (index < 0) return false;
    seek(index, play);
    return true;
  };

  session = {
    frame,
    model,
    spans,
    lang,
    load: (driver, msPerChar) => {
      clearHighlight();
      frame.send({
        type: 'load',
        sentences: spans.map((s) => s.text),
        lang,
        driver,
        ...(msPerChar === undefined ? {} : { msPerChar }),
      });
      setAttr(ATTR.sentenceCount, String(spans.length));
    },
    setWordHighlight: (on) => {
      wordHighlight = on;
      if (!on) highlighter?.setWord(null);
    },
    rangeOf,
    readFrom,
  };
  session.load('webspeech');
  setAttr(ATTR.state, 'idle');

  if (spans.length === 0) {
    // The frame says "No article text found"; this is for tests and logs.
    setAttr(ATTR.error, 'no-text: found no text to read on this page');
    return session;
  }

  installClickToSeek(doc, (x, y) => {
    const point = caretAt(doc, x, y);
    const index = point ? spanAtPoint(point.node, point.offset, 'block') : -1;
    if (index >= 0) seek(index, true);
  });
  readFrom(options.startAt ?? null, false);
  return session;
}

/**
 * Click-to-seek (architecture.md §5.5): calls `seekTo` with the pointer
 * position of each plain, trusted click on non-interactive content. Ignores
 * clicks with a modifier key, double clicks, drags, and clicks that end or
 * clear a text selection.
 */
function installClickToSeek(doc: Document, seekTo: (x: number, y: number) => void): void {
  const win = doc.defaultView ?? window;
  let press: { x: number; y: number; hadSelection: boolean } | null = null;
  const hasSelection = () => {
    const selection = doc.getSelection();
    return selection != null && !selection.isCollapsed;
  };
  win.addEventListener(
    'mousedown',
    (event) => {
      // Capture runs before the press changes the selection.
      press = { x: event.clientX, y: event.clientY, hadSelection: hasSelection() };
    },
    { capture: true, passive: true },
  );
  win.addEventListener(
    'click',
    (event) => {
      const start = press;
      press = null;
      // Pages can dispatch synthetic clicks; only the user's own count.
      if (!event.isTrusted || event.button !== 0 || event.detail > 1) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (!start || start.hadSelection || hasSelection()) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRAG_DISTANCE_PX) return;
      const target = event.target as Node | null;
      if (!target || target.nodeType !== ELEMENT_NODE) return;
      if ((target as Element).closest(INTERACTIVE_SELECTOR)) return;
      seekTo(event.clientX, event.clientY);
    },
    { capture: true, passive: true },
  );
}
