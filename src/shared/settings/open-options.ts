import { browser } from 'wxt/browser';

/** Player frame → background: open the options page. */
export const OPEN_OPTIONS = 'lectern:open-options';

function isOpenOptions(message: unknown): boolean {
  return typeof message === 'object' && message !== null && (message as { type?: unknown }).type === OPEN_OPTIONS;
}

/** Background side. */
export function registerOpenOptionsHandler(): void {
  browser.runtime.onMessage.addListener((message, sender) => {
    if (!isOpenOptions(message) || sender.id !== browser.runtime.id) return undefined;
    return browser.runtime.openOptionsPage().then(
      () => ({ ok: true }),
      (error: unknown) => ({ ok: false, error: String(error) }),
    );
  });
}

/**
 * Opens the options page from an extension page or frame. Firefox leaves
 * most of `runtime` out of an extension frame inside a web page (the M0
 * spike saw only extension, i18n, manifest, menus, runtime, storage, test,
 * trial and userScripts), so this asks the background when the direct call
 * is missing or fails.
 */
export async function openOptions(): Promise<void> {
  const direct = (browser.runtime as { openOptionsPage?: () => Promise<void> }).openOptionsPage;
  if (typeof direct === 'function') {
    try {
      await direct.call(browser.runtime);
      return;
    } catch {
      // Fall through to the background.
    }
  }
  const response = (await browser.runtime.sendMessage({ type: OPEN_OPTIONS })) as { ok?: boolean; error?: string } | undefined;
  if (!response?.ok) throw new Error(response?.error ?? 'the background did not open the options page');
}
