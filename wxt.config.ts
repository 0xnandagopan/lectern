import { defineConfig } from 'wxt';
import type { UserManifest } from 'wxt';

/**
 * Gecko id for Firefox. AMO ties it to the listing, so it must stay the same
 * once the add-on is published.
 */
const GECKO_ID = 'lectern@0xnandagopan.github.io';

/**
 * Lowest Firefox version with the CSS Custom Highlight API turned on. It is
 * also the first version that reads `data_collection_permissions`.
 */
const FIREFOX_MIN_VERSION = '140.0';

/**
 * Firefox for Android reads `data_collection_permissions` from 142 on.
 * Android is not a target yet; this only keeps the manifest honest.
 */
const FIREFOX_ANDROID_MIN_VERSION = '142.0';

/**
 * `--mode e2e` builds a test-only variant into `.output/<browser>-mv3-e2e`.
 * Headless browsers can't click the toolbar button, so this variant declares
 * the content script for the local fixture server instead.
 * See tests/e2e/README.md.
 */
const E2E_MODE = 'e2e';
// localhost gives a second top-level site for the storage partitioning probe.
const E2E_CONTENT_SCRIPT_MATCHES = ['http://127.0.0.1/*', 'http://localhost/*'];

export default defineConfig({
  srcDir: 'src',
  // Explicit imports keep every dependency visible to tsc and to readers.
  imports: false,
  manifestVersion: 3,
  // The built-in voice's worker imports ONNX Runtime as an ES module.
  vite: () => ({ worker: { format: 'es' } }),
  manifest: ({ browser, mode }) => {
    const manifest: UserManifest = {
      name: 'Lectern',
      description:
        'Reads web articles aloud and highlights each sentence as it is spoken.',
      permissions: ['activeTab', 'scripting', 'storage'],
      // Requested at runtime when the user enables a provider
      // (architecture.md §8). The player frame calls the provider API.
      optional_host_permissions: ['https://api.elevenlabs.io/*'],
      action: { default_title: 'Read this page with Lectern' },
      // The built-in voice runs ONNX Runtime's WebAssembly build, bundled
      // with the extension. MV3 pages need 'wasm-unsafe-eval' to compile it:
      // Chrome's default policy has it, Firefox's doesn't.
      content_security_policy: {
        extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
      },
      web_accessible_resources: [
        {
          resources: ['player.html'],
          matches: ['<all_urls>'],
          // Firefox already serves extension pages from a per-install UUID
          // origin and does not support this key.
          ...(browser === 'firefox' ? {} : { use_dynamic_url: true }),
        },
      ],
    };

    if (browser === 'firefox') {
      manifest.browser_specific_settings = {
        gecko: {
          id: GECKO_ID,
          strict_min_version: FIREFOX_MIN_VERSION,
          // Still 'none', but out of date: with ElevenLabs chosen, the player
          // sends article text (and the user's key) to api.elevenlabs.io. The
          // maintainer sets the real categories before publishing to AMO.
          data_collection_permissions: { required: ['none'] },
        },
        gecko_android: { strict_min_version: FIREFOX_ANDROID_MIN_VERSION },
      };
    }

    if (mode === E2E_MODE) {
      // Stands in for the activeTab grant a toolbar click gives. Chrome's
      // scripting.insertCSS needs it; content_scripts matches don't count.
      // ElevenLabs is granted up front because a headless browser can't
      // answer the permission prompt the options page shows.
      manifest.host_permissions = [...E2E_CONTENT_SCRIPT_MATCHES, 'https://api.elevenlabs.io/*'];
      manifest.content_scripts = [
        {
          matches: E2E_CONTENT_SCRIPT_MATCHES,
          js: ['content-scripts/content.js'],
          run_at: 'document_idle',
        },
      ];
    }

    return manifest;
  },
});
