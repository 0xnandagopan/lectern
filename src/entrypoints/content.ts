import { defineContentScript } from 'wxt/utils/define-content-script';
import { READY_ATTRIBUTE, markPage } from '@/shared/page-marker';
import { installE2eHooks } from '@/shared/player/e2e-hooks';
import { selectionRange, startPageSession } from '@/shared/player/page-session';
import { listenForToolbarClicks } from '@/shared/player/toolbar-signal';

export default defineContentScript({
  // No `matches`: the background injects this script into the active tab on a
  // toolbar click. WXT would turn any matches here into host permissions.
  registration: 'runtime',
  // Don't post WXT's "script started" message to the page's window.
  noScriptStartedPostMessage: true,
  async main() {
    const { firstRun } = markPage(document);
    // Later toolbar clicks reach the running session as extension messages
    // (toolbar-signal.ts), so the background injects this script only once.
    if (!firstRun) return;
    // Read the selection before anything else can change it.
    const startAt = selectionRange(document);
    // Test-only: the e2e build reports the text pipeline's output to tests.
    // Production builds drop this branch and the module it loads. It runs
    // before the player mounts so it reads the page without Lectern's own UI.
    if (import.meta.env.MODE === 'e2e') {
      const { reportReadingModel } = await import('@/shared/text/e2e-probe');
      reportReadingModel(document);
    }
    const session = await startPageSession(document, { startAt });
    if (!session) {
      // Let the next toolbar click try again.
      document.documentElement.removeAttribute(READY_ATTRIBUTE);
      return;
    }
    // Another toolbar click with text selected reads from the selection.
    const readFromSelection = () => session.readFrom(selectionRange(document), true);
    listenForToolbarClicks(readFromSelection);
    // Constant-folded at build time, so production bundles drop the hooks.
    if (import.meta.env.MODE === 'e2e') installE2eHooks(document, session, readFromSelection);
  },
});
