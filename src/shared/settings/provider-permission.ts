/**
 * The ElevenLabs host permission (architecture.md §8).
 *
 * ElevenLabs answers cross-origin requests from extension pages without it
 * (spike Q3), so Lectern doesn't need it to work. Lectern still asks for it
 * when the user turns ElevenLabs on, and treats the grant as the user's
 * consent to send article text there: the options page won't save ElevenLabs
 * as the provider without it, and the background switches back to the
 * browser voice if the user revokes it later. It also keeps calls working if
 * ElevenLabs ever tightens CORS.
 *
 * The request has to come from the options page. Firefox gives the player
 * frame no `permissions` API, and both browsers want a user gesture.
 */
import { browser } from 'wxt/browser';
import { ELEVENLABS_HOST_PERMISSION } from '../providers/elevenlabs/api';
import { loadSettings, saveSettings } from './store';

export const ELEVENLABS_ORIGINS = [ELEVENLABS_HOST_PERMISSION];

/**
 * Call this first thing in a click handler, before any `await`: Firefox
 * only shows the prompt while the click's user gesture is still current.
 * Resolves true without a prompt when the permission is already granted.
 */
export function requestElevenLabsPermission(): Promise<boolean> {
  try {
    return browser.permissions.request({ origins: ELEVENLABS_ORIGINS }).catch(() => false);
  } catch {
    return Promise.resolve(false);
  }
}

/** Background side: back to the browser voice when the user revokes the permission. */
export function watchElevenLabsPermission(): void {
  browser.permissions.onRemoved.addListener((removed) => {
    if (!removed.origins?.some((origin) => ELEVENLABS_ORIGINS.includes(origin))) return;
    void (async () => {
      const settings = await loadSettings();
      if (settings.provider === 'elevenlabs') await saveSettings({ ...settings, provider: 'webspeech' });
    })();
  });
}
