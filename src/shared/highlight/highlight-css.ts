import { browser } from 'wxt/browser';
import { SENTENCE_HIGHLIGHT, WORD_HIGHLIGHT } from './highlighter';

/**
 * `::highlight()` rules for the page. The background inserts them with
 * `scripting.insertCSS`, which the page's CSP can't block
 * (architecture.md §5.3). Colours become settings later.
 */
export const HIGHLIGHT_CSS = `
::highlight(${SENTENCE_HIGHLIGHT}) { background-color: var(--lectern-sentence, rgba(255, 214, 102, 0.35)); }
::highlight(${WORD_HIGHLIGHT}) { background-color: var(--lectern-word, rgba(255, 170, 0, 0.55)); text-decoration: underline; }
`;

/** Content script → background: insert HIGHLIGHT_CSS into the sender's frame. */
export const INSERT_HIGHLIGHT_CSS = 'lectern:insert-highlight-css';

export interface InsertHighlightCssResponse {
  ok: boolean;
  error?: string;
}

/**
 * How the styles reached the page. `style-element` is the fallback when the
 * background call fails; a strict page CSP can block it, which shows as `none`.
 */
export type HighlightCssMethod = 'scripting' | 'style-element' | 'none';

function isInsertRequest(message: unknown): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === INSERT_HIGHLIGHT_CSS
  );
}

/** Background side. Inserts the CSS into the tab and frame that asked. */
export function registerHighlightCssHandler(): void {
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isInsertRequest(message) || sender.id !== browser.runtime.id) return undefined;
    const tabId = sender.tab?.id;
    if (tabId == null) {
      sendResponse({ ok: false, error: 'no sender tab' } satisfies InsertHighlightCssResponse);
      return undefined;
    }
    browser.scripting
      .insertCSS({ target: { tabId, frameIds: [sender.frameId ?? 0] }, css: HIGHLIGHT_CSS })
      .then(
        () => sendResponse({ ok: true } satisfies InsertHighlightCssResponse),
        (error: unknown) =>
          sendResponse({ ok: false, error: String(error) } satisfies InsertHighlightCssResponse),
      );
    // Keeps the channel open for the async sendResponse.
    return true;
  });
}

/** Content side. Asks the background first, then falls back to a <style>. */
export async function ensureHighlightCss(doc: Document): Promise<HighlightCssMethod> {
  try {
    const response = (await browser.runtime.sendMessage({
      type: INSERT_HIGHLIGHT_CSS,
    })) as InsertHighlightCssResponse | undefined;
    if (response?.ok) return 'scripting';
    console.warn('Lectern: insertCSS failed, using a <style> element', response?.error);
  } catch (error) {
    console.warn('Lectern: insertCSS request failed, using a <style> element', error);
  }
  const style = doc.createElement('style');
  style.dataset.lectern = 'highlight';
  style.textContent = HIGHLIGHT_CSS;
  (doc.head ?? doc.documentElement).append(style);
  return (style.sheet?.cssRules.length ?? 0) > 0 ? 'style-element' : 'none';
}
