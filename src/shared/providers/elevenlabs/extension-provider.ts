/**
 * The ElevenLabs adapter as the options page and player frame use it. Both
 * are extension-origin pages, which is where keys may be read.
 */
import { browser } from 'wxt/browser';
import type { TTSProvider } from '../types';
import { createElevenLabsProvider } from './adapter';
import { ELEVENLABS_API_BASE, type FetchLike } from './api';

/**
 * e2e builds only: a `storage.local` entry that points ElevenLabs calls at
 * the test's mock server. Production builds drop the code that reads it
 * (`manifest.e2e.test.ts` checks the bundles).
 */
export const E2E_ELEVENLABS_BASE_KEY = 'e2eElevenLabsBase';

const e2eFetch: FetchLike = async (input, init) => {
  const stored = await browser.storage.local.get(E2E_ELEVENLABS_BASE_KEY);
  const base = stored[E2E_ELEVENLABS_BASE_KEY];
  const url =
    typeof base === 'string' && input.startsWith(ELEVENLABS_API_BASE)
      ? base + input.slice(ELEVENLABS_API_BASE.length)
      : input;
  return fetch(url, init);
};

export function createExtensionElevenLabsProvider(getApiKey: () => Promise<string | null>): TTSProvider {
  return createElevenLabsProvider({
    getApiKey,
    ...(import.meta.env.MODE === 'e2e' ? { fetch: e2eFetch } : {}),
  });
}
