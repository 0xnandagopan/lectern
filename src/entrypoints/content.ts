import { defineContentScript } from 'wxt/utils/define-content-script';
import { READY_ATTRIBUTE, markPage } from '@/shared/page-marker';
import { installE2eHooks } from '@/shared/player/e2e-hooks';
import { startPageSession } from '@/shared/player/page-session';

export default defineContentScript({
  // No `matches`: the background injects this script into the active tab on a
  // toolbar click. WXT would turn any matches here into host permissions.
  registration: 'runtime',
  // Don't post WXT's "script started" message to the page's window.
  noScriptStartedPostMessage: true,
  async main() {
    const { firstRun } = markPage(document);
    if (!firstRun) return;
    const session = await startPageSession(document);
    // Let the next toolbar click try again.
    if (!session) document.documentElement.removeAttribute(READY_ATTRIBUTE);
    // Constant-folded at build time, so production bundles drop the hooks.
    if (import.meta.env.MODE === 'e2e' && session) installE2eHooks(document, session);
  },
});
