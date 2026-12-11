/**
 * Settings and API keys in `browser.storage.local` (never `storage.sync`).
 *
 * Who may call what (architecture.md §6, §12):
 * - Settings: any extension-origin context (options page, player frame,
 *   background).
 * - Keys: the options page and the player frame only. The content script
 *   never reads a key, and keys never go into a message.
 *
 * On Chrome the background also restricts `storage.local` to trusted
 * contexts (`restrictStorageToExtensionPages`), so content scripts can't read
 * it at all. Firefox has no `setAccessLevel` (bug 1724754); there the rule
 * above is the only guard.
 */
import { browser } from 'wxt/browser';
import { LOCAL_VOICE_KEY } from '../providers/local/model-store';
import {
  DEFAULT_SETTINGS,
  normalizeApiKey,
  parseSettings,
  type KeyedProviderId,
  type Settings,
  type SettingsChanges,
} from './settings';

export const SETTINGS_KEY = 'settings';
/**
 * The reading speed has its own key. The player writes only this key and the
 * options page only `settings`, so a save in one can't undo a save in the
 * other.
 */
export const SPEED_KEY = 'speed';
export const API_KEYS_KEY = 'apiKeys';

/** The parts of `browser.storage.local` this module uses. */
export interface LocalArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

function local(): LocalArea {
  return browser.storage.local as unknown as LocalArea;
}

export async function loadSettings(area: LocalArea = local()): Promise<Settings> {
  const stored = await area.get([SETTINGS_KEY, SPEED_KEY]);
  const base = stored[SETTINGS_KEY] === undefined ? DEFAULT_SETTINGS : stored[SETTINGS_KEY];
  return parseSettings({ ...(base as object), speed: stored[SPEED_KEY] });
}

/**
 * Merges `changes` into the stored settings, validates the result, stores it
 * and returns it. A speed goes to its own key; the other fields to
 * `settings`, which is written only when one of them changes.
 */
export async function saveSettings(changes: SettingsChanges, area: LocalArea = local()): Promise<Settings> {
  const clean = parseSettings({ ...(await loadSettings(area)), ...changes });
  const { speed, ...rest } = clean;
  const items: Record<string, unknown> = {};
  if ('speed' in changes) items[SPEED_KEY] = speed;
  if (Object.keys(changes).some((key) => key !== 'speed')) items[SETTINGS_KEY] = rest;
  if (Object.keys(items).length > 0) await area.set(items);
  return clean;
}

async function readKeys(area: LocalArea): Promise<Record<string, unknown>> {
  const stored = await area.get(API_KEYS_KEY);
  const keys = stored[API_KEYS_KEY];
  return typeof keys === 'object' && keys !== null && !Array.isArray(keys) ? { ...(keys as Record<string, unknown>) } : {};
}

/** Options page and player frame only. Null when no valid key is stored. */
export async function getApiKey(provider: KeyedProviderId, area: LocalArea = local()): Promise<string | null> {
  return normalizeApiKey((await readKeys(area))[provider]);
}

export async function hasApiKey(provider: KeyedProviderId, area: LocalArea = local()): Promise<boolean> {
  return (await getApiKey(provider, area)) !== null;
}

/** Stores a key after trimming it. Throws a RangeError, without the key, if it can't be one. */
export async function setApiKey(provider: KeyedProviderId, key: string, area: LocalArea = local()): Promise<void> {
  const clean = normalizeApiKey(key);
  if (!clean) throw new RangeError('That does not look like an API key.');
  const keys = await readKeys(area);
  keys[provider] = clean;
  await area.set({ [API_KEYS_KEY]: keys });
}

export async function removeApiKey(provider: KeyedProviderId, area: LocalArea = local()): Promise<void> {
  const keys = await readKeys(area);
  delete keys[provider];
  if (Object.keys(keys).length === 0) await area.remove(API_KEYS_KEY);
  else await area.set({ [API_KEYS_KEY]: keys });
}

export interface SettingsChange {
  settings: boolean;
  keys: boolean;
  /** The built-in voice was downloaded or deleted. */
  localVoice: boolean;
}

/**
 * Calls `onChange` when settings, keys or the built-in voice's install
 * record change in `storage.local`. It says which changed and passes no
 * values, so a key never reaches the listener. Returns a function that
 * stops watching.
 */
export function watchSettings(onChange: (change: SettingsChange) => void): () => void {
  const listener = (changes: Record<string, unknown>, areaName: string) => {
    if (areaName !== 'local') return;
    const change = {
      settings: SETTINGS_KEY in changes || SPEED_KEY in changes,
      keys: API_KEYS_KEY in changes,
      localVoice: LOCAL_VOICE_KEY in changes,
    };
    if (change.settings || change.keys || change.localVoice) onChange(change);
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

export type AccessLevelResult = 'restricted' | 'unsupported' | 'failed';

/**
 * Background only. Limits `storage.local` to extension pages, the background
 * and extension frames, so content scripts can't read keys. Chrome supports
 * this for `local`; Firefox doesn't have it. The background calls it every
 * time it starts, so the level holds whether or not the browser keeps it.
 */
export async function restrictStorageToExtensionPages(): Promise<AccessLevelResult> {
  const area = browser.storage.local as { setAccessLevel?: (options: { accessLevel: string }) => Promise<void> };
  if (typeof area.setAccessLevel !== 'function') return 'unsupported';
  try {
    await area.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    return 'restricted';
  } catch (error) {
    console.warn('Lectern: could not restrict storage.local to extension pages', error);
    return 'failed';
  }
}
