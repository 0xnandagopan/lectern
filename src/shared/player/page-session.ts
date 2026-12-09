import { browser } from 'wxt/browser';
import { ensureHighlightCss } from '@/shared/highlight/highlight-css';
import { Highlighter, highlightApiAvailable } from '@/shared/highlight/highlighter';
import {
  findDemoTextNode,
  pickLocale,
  sentenceSpansInTextNode,
  wordRangeIn,
  type SentenceSpan,
} from '@/shared/highlight/paragraph-ranges';
import { ScrollFollower } from '@/shared/highlight/scroll-follower';
import { mountPlayerFrame, type PlayerFrame } from './frame-host';
import { ATTR } from './page-attributes';
import type { DriverName, FrameToPage } from './protocol';

export interface PageSession {
  frame: PlayerFrame;
  spans: SentenceSpan[];
  lang: string;
  /** Re-sends the sentences with another driver (e2e uses the timer). */
  load(driver: DriverName, msPerChar?: number): void;
  setWordHighlight(on: boolean): void;
  /** Called for every valid frame event, after the session has handled it. */
  onEvent?: (message: FrameToPage) => void;
}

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
 * M0 reading session in the content script: styles the highlights, finds the
 * demo paragraph, mounts the player frame and moves the highlight as the
 * frame reports progress. The text pipeline replaces the paragraph lookup at
 * integration; the frame events stay the same.
 *
 * Resolves to null when setup fails, after removing what it added and
 * recording the reason in `data-lectern-error`.
 */
export async function startPageSession(doc: Document): Promise<PageSession | null> {
  const root = doc.documentElement;
  const cleanup: (() => void)[] = [];
  try {
    return await setUpSession(doc, cleanup);
  } catch (error) {
    for (const undo of cleanup) undo();
    setAttrOn(root, ATTR.player, 'failed');
    setAttrOn(root, ATTR.error, `setup: ${String(error)}`);
    return null;
  }
}

async function setUpSession(doc: Document, cleanup: (() => void)[]): Promise<PageSession> {
  const root = doc.documentElement;
  const setAttr = (name: string, value: string | null) => setAttrOn(root, name, value);

  setAttr(ATTR.player, 'mounting');
  const cssMethod = await ensureHighlightCss(doc);
  setAttr(ATTR.highlightCss, cssMethod);

  const lang = pickLocale(root.lang, navigator.language);
  const textNode = findDemoTextNode(doc);
  const spans = textNode ? sentenceSpansInTextNode(textNode, lang) : [];
  // The overlay fallback (architecture.md §5.3) is not built yet.
  const highlighter = highlightApiAvailable() ? new Highlighter() : null;
  const follower = new ScrollFollower(doc.defaultView ?? window);
  cleanup.push(() => follower.dispose());
  let wordHighlight = false;

  const handle = (message: FrameToPage) => {
    switch (message.type) {
      case 'sentence-start': {
        const span = spans[message.index];
        if (!span) return;
        highlighter?.setSentence(span.range);
        follower.follow(span.range);
        setAttr(ATTR.sentence, String(message.index));
        setAttr(ATTR.word, null);
        break;
      }
      case 'word-boundary': {
        const span = spans[message.index];
        if (!span || !wordHighlight) return;
        highlighter?.setWord(wordRangeIn(span, message.charIndex, message.charLength));
        setAttr(ATTR.word, `${message.index}:${message.charIndex}:${message.charLength}`);
        break;
      }
      case 'state':
        setAttr(ATTR.state, message.state);
        if (message.state === 'idle') {
          highlighter?.clear();
          setAttr(ATTR.sentence, null);
          setAttr(ATTR.word, null);
        }
        break;
      case 'ended':
        highlighter?.clear();
        setAttr(ATTR.sentence, null);
        setAttr(ATTR.word, null);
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

  session = {
    frame,
    spans,
    lang,
    load: (driver, msPerChar) => {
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
  };
  session.load('webspeech');
  setAttr(ATTR.state, 'idle');
  return session;
}
