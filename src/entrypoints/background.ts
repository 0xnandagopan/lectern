import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { registerHighlightCssHandler } from '@/shared/highlight/highlight-css';
import { registerFrameTrustHandler } from '@/shared/player/frame-trust';
import { notifyRunningSession } from '@/shared/player/toolbar-signal';
import { registerOpenOptionsHandler } from '@/shared/settings/open-options';
import { watchElevenLabsPermission } from '@/shared/settings/provider-permission';
import { restrictStorageToExtensionPages } from '@/shared/settings/store';

/** Bundle path of the runtime-registered content script. */
const CONTENT_SCRIPT_FILE = '/content-scripts/content.js';

export default defineBackground(() => {
  // API keys live in storage.local. On Chrome this hides it from content
  // scripts; Firefox has no such switch (see store.ts).
  void restrictStorageToExtensionPages();
  // The content script asks for the ::highlight() styles once it runs.
  registerHighlightCssHandler();
  // The player frame's Settings button, where Firefox gives the frame no openOptionsPage.
  registerOpenOptionsHandler();
  // Only frames the content script created may use the saved key.
  registerFrameTrustHandler();
  watchElevenLabsPermission();

  // The toolbar click grants activeTab for this tab only, which is what lets
  // executeScript run without host permissions. A tab with a session running
  // gets a message instead, so its content script runs only once.
  const onToolbarClick = async (tab: { id?: number }) => {
    if (tab.id == null) return;
    if (await notifyRunningSession(tab.id)) return;
    try {
      await browser.scripting.executeScript({
        target: { tabId: tab.id },
        files: [CONTENT_SCRIPT_FILE],
      });
    } catch (error) {
      // Restricted pages (browser UI, extension stores) refuse injection.
      console.warn('Lectern: could not inject the content script', error);
    }
  };
  browser.action.onClicked.addListener(onToolbarClick);

  // Test-only: headless browsers have no toolbar to click, so e2e tests call
  // the handler from the service worker. Production builds drop this.
  if (import.meta.env.MODE === 'e2e') {
    (globalThis as { lecternE2eToolbarClick?: typeof onToolbarClick }).lecternE2eToolbarClick = onToolbarClick;
  }
});
