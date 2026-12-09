import { defineContentScript } from 'wxt/utils/define-content-script';
import { markPage } from '@/shared/page-marker';

export default defineContentScript({
  // No `matches`: the background injects this script into the active tab on a
  // toolbar click. WXT would turn any matches here into host permissions.
  registration: 'runtime',
  // Don't post WXT's "script started" message to the page's window.
  noScriptStartedPostMessage: true,
  main() {
    markPage(document);
    // Test-only: the e2e build reports the text pipeline's output to tests.
    // Production builds drop this branch and the module it loads.
    if (import.meta.env.MODE === 'e2e') {
      void import('@/shared/text/e2e-probe').then(({ reportReadingModel }) => reportReadingModel(document));
    }
  },
});
