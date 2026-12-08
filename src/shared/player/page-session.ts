import { browser } from 'wxt/browser';
import { ensureHighlightCss } from '@/shared/highlight/highlight-css';
import { Highlighter, highlightApiAvailable } from '@/shared/highlight/highlighter';
import {
  findDemoTextNode,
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

/**
 * M0 reading session in the content script: styles the highlights, finds the
 * demo paragraph, mounts the player frame and moves the highlight as the
 * frame reports progress. The text pipeline replaces the paragraph lookup at
 * integration; the frame events stay the same.
 */
export async function startPageSession(doc: Document): Promise<PageSession | null> {
  const root = doc.documentElement;
  const setAttr = (name: string, value: string | null) =>
    value == null ? root.removeAttribute(name) : root.setAttribute(name, value);

  setAttr(ATTR.player, 'mounting');
  const cssMethod = await ensureHighlightCss(doc);
  setAttr(ATTR.highlightCss, cssMethod);

  const lang = root.lang || navigator.language || 'en';
  const textNode = findDemoTextNode(doc);
  const spans = textNode ? sentenceSpansInTextNode(textNode, lang) : [];
  // The overlay fallback (architecture.md §5.3) is not built yet.
  const highlighter = highlightApiAvailable() ? new Highlighter() : null;
  const follower = new ScrollFollower(doc.defaultView ?? window);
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
  let frame: PlayerFrame;
  try {
    const playerUrl = browser.runtime.getURL('/player.html');
    frame = await mountPlayerFrame(doc, {
      playerUrl,
      frameOrigins: playerFrameOrigins(playerUrl),
      onEvent: handle,
    });
  } catch (error) {
    setAttr(ATTR.player, 'failed');
    setAttr(ATTR.error, `frame: ${String(error)}`);
    return null;
  }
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
