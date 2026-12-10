import { browser, type Browser } from 'wxt/browser';

/**
 * Tells a reading session that is already running in a tab about another
 * toolbar click.
 *
 * The background sends this over extension messaging, which only the
 * extension's own contexts can use: a page can't send it, read it or fake
 * it. Nothing about it appears in the page's DOM or globals.
 */
export const TOOLBAR_CLICK_MESSAGE = 'lectern:toolbar-click';

interface ToolbarClickMessage {
  type: typeof TOOLBAR_CLICK_MESSAGE;
}

function isToolbarClick(message: unknown): message is ToolbarClickMessage {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === TOOLBAR_CLICK_MESSAGE
  );
}

/**
 * Background side. Resolves true when a session in the tab's top frame took
 * the click, and false when none is listening (the content script isn't
 * there yet, so the caller injects it).
 */
export async function notifyRunningSession(tabId: number): Promise<boolean> {
  const message: ToolbarClickMessage = { type: TOOLBAR_CLICK_MESSAGE };
  try {
    return (await browser.tabs.sendMessage(tabId, message, { frameId: 0 })) === true;
  } catch {
    // "Receiving end does not exist": no session in this tab.
    return false;
  }
}

/**
 * Content side. Calls `onClick` for each toolbar click the background
 * reports, and answers so the background doesn't inject the script again.
 * Returns a function that stops listening.
 */
export function listenForToolbarClicks(onClick: () => void): () => void {
  const listener = (
    message: unknown,
    sender: Browser.runtime.MessageSender,
    sendResponse: (response: boolean) => void,
  ) => {
    // Only the background sends this. Messages from content scripts or
    // extension pages inside a tab carry `sender.tab`.
    if (sender.id !== browser.runtime.id || sender.tab || !isToolbarClick(message)) return;
    sendResponse(true);
    onClick();
  };
  browser.runtime.onMessage.addListener(listener);
  return () => browser.runtime.onMessage.removeListener(listener);
}
