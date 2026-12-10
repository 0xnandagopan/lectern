import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { browser } from 'wxt/browser';
import {
  DEFAULT_ELEVENLABS_VOICE_ID,
  DEFAULT_SETTINGS,
  normalizeApiKey,
  parseSettings,
  redactSecret,
} from '@/shared/settings/settings';
import {
  API_KEYS_KEY,
  SETTINGS_KEY,
  getApiKey,
  hasApiKey,
  loadSettings,
  removeApiKey,
  restrictStorageToExtensionPages,
  saveSettings,
  setApiKey,
  watchSettings,
} from '@/shared/settings/store';

const FAKE_KEY = 'sk_test_fake_0123456789';

describe('parseSettings', () => {
  it('defaults to the browser voice, George and Eleven v4 Turbo', () => {
    expect(parseSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS).toMatchObject({
      provider: 'webspeech',
      elevenlabs: { voiceId: DEFAULT_ELEVENLABS_VOICE_ID, modelId: 'eleven_v4_turbo' },
      webspeech: { voiceURI: null },
    });
  });

  it('keeps valid fields and replaces only the invalid ones', () => {
    const parsed = parseSettings({
      provider: 'elevenlabs',
      elevenlabs: { voiceId: 'abc/../x', modelId: 'eleven_flash_v2_5' },
      webspeech: { voiceURI: 42 },
      extra: 'ignored',
    });
    expect(parsed).toEqual({
      version: 1,
      provider: 'elevenlabs',
      elevenlabs: { voiceId: DEFAULT_ELEVENLABS_VOICE_ID, modelId: 'eleven_flash_v2_5' },
      webspeech: { voiceURI: null },
    });
  });

  it('rejects an unknown provider and non-object input', () => {
    expect(parseSettings({ provider: 'gemini' }).provider).toBe('webspeech');
    expect(parseSettings([1, 2])).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('elevenlabs')).toEqual(DEFAULT_SETTINGS);
  });
});

describe('normalizeApiKey and redactSecret', () => {
  it('trims a pasted key and refuses anything that cannot be one', () => {
    expect(normalizeApiKey(`  ${FAKE_KEY}\n`)).toBe(FAKE_KEY);
    expect(normalizeApiKey('')).toBeNull();
    expect(normalizeApiKey('short')).toBeNull();
    expect(normalizeApiKey('has a space in it')).toBeNull();
    expect(normalizeApiKey(12345678)).toBeNull();
  });

  it('removes every copy of the secret', () => {
    expect(redactSecret(`bad ${FAKE_KEY} and ${FAKE_KEY}`, FAKE_KEY)).toBe('bad [redacted] and [redacted]');
    expect(redactSecret('nothing here', null)).toBe('nothing here');
  });
});

describe('settings store', () => {
  beforeEach(() => fakeBrowser.reset());

  it('returns defaults when nothing is stored, and a copy each time', async () => {
    const first = await loadSettings();
    first.provider = 'elevenlabs';
    expect(await loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('saves validated settings and reads them back', async () => {
    await saveSettings({ ...DEFAULT_SETTINGS, provider: 'elevenlabs', elevenlabs: { voiceId: 'v1', modelId: 'm1' } });
    expect(await loadSettings()).toMatchObject({ provider: 'elevenlabs', elevenlabs: { voiceId: 'v1', modelId: 'm1' } });
    // A tampered value falls back field by field.
    await browser.storage.local.set({ [SETTINGS_KEY]: { provider: 'nope', elevenlabs: { voiceId: 'v1' } } });
    expect(await loadSettings()).toMatchObject({ provider: 'webspeech', elevenlabs: { voiceId: 'v1' } });
  });

  it('keeps the key out of the settings object', async () => {
    await setApiKey('elevenlabs', ` ${FAKE_KEY} `);
    await saveSettings(DEFAULT_SETTINGS);
    const stored = await browser.storage.local.get([SETTINGS_KEY, API_KEYS_KEY]);
    expect(JSON.stringify(stored[SETTINGS_KEY])).not.toContain(FAKE_KEY);
    expect(stored[API_KEYS_KEY]).toEqual({ elevenlabs: FAKE_KEY });
    expect(await getApiKey('elevenlabs')).toBe(FAKE_KEY);
    expect(await hasApiKey('elevenlabs')).toBe(true);
  });

  it('refuses an invalid key without echoing it', async () => {
    await expect(setApiKey('elevenlabs', 'bad key value')).rejects.toThrow(/does not look like an API key/);
    await expect(setApiKey('elevenlabs', 'bad key value')).rejects.not.toThrow(/bad key value/);
    expect(await hasApiKey('elevenlabs')).toBe(false);
  });

  it('removes the key', async () => {
    await setApiKey('elevenlabs', FAKE_KEY);
    await removeApiKey('elevenlabs');
    expect(await getApiKey('elevenlabs')).toBeNull();
    expect((await browser.storage.local.get(API_KEYS_KEY))[API_KEYS_KEY]).toBeUndefined();
  });

  it('tells watchers what changed without passing values', async () => {
    const onChange = vi.fn();
    const stop = watchSettings(onChange);
    await setApiKey('elevenlabs', FAKE_KEY);
    await saveSettings(DEFAULT_SETTINGS);
    await browser.storage.local.set({ unrelated: 1 });
    stop();
    await saveSettings(DEFAULT_SETTINGS);
    expect(onChange.mock.calls).toEqual([[{ settings: false, keys: true }], [{ settings: true, keys: false }]]);
    expect(JSON.stringify(onChange.mock.calls)).not.toContain(FAKE_KEY);
  });

  it('restricts storage.local to extension pages where the browser can', async () => {
    const local = browser.storage.local as unknown as { setAccessLevel?: unknown };
    const setAccessLevel = vi.fn(async () => {});
    local.setAccessLevel = setAccessLevel;
    expect(await restrictStorageToExtensionPages()).toBe('restricted');
    expect(setAccessLevel).toHaveBeenCalledWith({ accessLevel: 'TRUSTED_CONTEXTS' });

    local.setAccessLevel = undefined;
    expect(await restrictStorageToExtensionPages()).toBe('unsupported');

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    local.setAccessLevel = vi.fn(async () => {
      throw new Error('not allowed');
    });
    expect(await restrictStorageToExtensionPages()).toBe('failed');
  });
});
