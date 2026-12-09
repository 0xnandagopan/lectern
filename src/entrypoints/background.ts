import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { registerHighlightCssHandler } from '@/shared/highlight/highlight-css';

/** Bundle path of the runtime-registered content script. */
const CONTENT_SCRIPT_FILE = '/content-scripts/content.js';

export default defineBackground(() => {
  // The content script asks for the ::highlight() styles once it runs.
  registerHighlightCssHandler();

  // The toolbar click grants activeTab for this tab only, which is what lets
  // executeScript run without host permissions.
  browser.action.onClicked.addListener(async (tab) => {
    if (tab.id == null) return;
    try {
      await browser.scripting.executeScript({
        target: { tabId: tab.id },
        files: [CONTENT_SCRIPT_FILE],
      });
    } catch (error) {
      // Restricted pages (browser UI, extension stores) refuse injection.
      console.warn('Lectern: could not inject the content script', error);
    }
  });
});
