import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { browser } from 'wxt/browser';
import {
  DEFAULT_ELEVENLABS_VOICE_ID,
  DEFAULT_SETTINGS,
  SPEEDS,
  formatSpeed,
  normalizeApiKey,
  parseSettings,
  redactSecret,
} from '@/shared/settings/settings';
import {
  API_KEYS_KEY,
  SETTINGS_KEY,
  SPEED_KEY,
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
      speed: 1,
    });
  });

  it('keeps valid fields and replaces only the invalid ones', () => {
    const parsed = parseSettings({
      provider: 'elevenlabs',
      elevenlabs: { voiceId: 'abc/../x', modelId: 'eleven_flash_v2_5' },
      webspeech: { voiceURI: 42 },
      local: { voiceId: 'Z9' },
      extra: 'ignored',
    });
    expect(parsed).toEqual({
      version: 1,
      provider: 'elevenlabs',
      elevenlabs: { voiceId: DEFAULT_ELEVENLABS_VOICE_ID, modelId: 'eleven_flash_v2_5' },
      webspeech: { voiceURI: null },
      speed: 1,
      local: { voiceId: 'F1' },
    });
  });

  it('keeps the built-in voice as a provider and one of its voices', () => {
    expect(parseSettings({ provider: 'local', local: { voiceId: 'M3' } })).toMatchObject({
      provider: 'local',
      local: { voiceId: 'M3' },
    });
  });

  it('accepts exactly the six speeds and defaults to 1x', () => {
    expect(SPEEDS).toEqual([0.25, 0.5, 1, 1.25, 1.5, 2]);
    for (const speed of SPEEDS) expect(parseSettings({ speed }).speed).toBe(speed);
    for (const speed of [0, 0.75, 1.1, 2.5, 3, -1, '2', '1.5x', null, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(parseSettings({ speed }).speed, String(speed)).toBe(1);
    }
    // A bad speed doesn't reset the other fields.
    expect(parseSettings({ provider: 'elevenlabs', speed: 9 })).toMatchObject({ provider: 'elevenlabs', speed: 1 });
  });

  it('formats speeds the way the player shows them', () => {
    expect(SPEEDS.map(formatSpeed)).toEqual(['0.25x', '0.5x', '1x', '1.25x', '1.5x', '2x']);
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

  it('merges a partial save into what is stored', async () => {
    await saveSettings({ provider: 'elevenlabs', elevenlabs: { voiceId: 'v1', modelId: 'm1' } });
    // The player saves only the speed; the options page only its own fields.
    await saveSettings({ speed: 1.5 });
    await saveSettings({ webspeech: { voiceURI: 'urn:x' } });
    expect(await loadSettings()).toEqual({
      version: 1,
      provider: 'elevenlabs',
      elevenlabs: { voiceId: 'v1', modelId: 'm1' },
      webspeech: { voiceURI: 'urn:x' },
      speed: 1.5,
      local: { voiceId: 'F1' },
    });
    // An invalid speed falls back to 1x, like any invalid field.
    await saveSettings({ speed: 3 as never });
    expect((await loadSettings()).speed).toBe(1);
  });

  it('keeps the speed under its own key, so the player and the options page never overwrite each other', async () => {
    await saveSettings({ speed: 2 });
    expect(await browser.storage.local.get([SETTINGS_KEY, SPEED_KEY])).toEqual({ [SPEED_KEY]: 2 });

    // Both read before either writes, as in two extension pages at once.
    await Promise.all([saveSettings({ speed: 0.5 }), saveSettings({ provider: 'elevenlabs' })]);
    const stored = await browser.storage.local.get([SETTINGS_KEY, SPEED_KEY]);
    expect(stored[SPEED_KEY]).toBe(0.5);
    expect(stored[SETTINGS_KEY]).not.toHaveProperty('speed');
    expect(await loadSettings()).toMatchObject({ provider: 'elevenlabs', speed: 0.5 });

    // A tampered speed falls back to 1x.
    await browser.storage.local.set({ [SPEED_KEY]: 7 });
    expect((await loadSettings()).speed).toBe(1);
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
    await saveSettings({ speed: 1.5 });
    await browser.storage.local.set({ unrelated: 1 });
    await browser.storage.local.set({ localVoice: { variant: 'compact' } });
    stop();
    await saveSettings(DEFAULT_SETTINGS);
    expect(onChange.mock.calls).toEqual([
      [{ settings: false, keys: true, localVoice: false }],
      [{ settings: true, keys: false, localVoice: false }],
      [{ settings: true, keys: false, localVoice: false }],
      [{ settings: false, keys: false, localVoice: true }],
    ]);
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
