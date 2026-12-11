import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAMPLE_TEXT, mountOptionsPage, type OptionsDeps } from '@/shared/options/options-page';
import { createElevenLabsProvider } from '@/shared/providers/elevenlabs/adapter';
import type { LocalVoiceDeps } from '@/shared/options/local-voice-section';
import { DownloadError, type DownloadProgress, type InstallRecord } from '@/shared/providers/local/model-store';
import type { FetchLike } from '@/shared/providers/elevenlabs/api';
import { DEFAULT_SETTINGS, type Settings, type SettingsChanges } from '@/shared/settings/settings';

const FAKE_KEY = 'sk_test_fake_0123456789';
const SAVED_KEY = 'sk_test_saved_9876543210';
// happy-dom gives import.meta.url a non-file scheme, so read from the repo root.
const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), 'utf8');
const HTML = read('src/entrypoints/options/index.html');
const voicesFixture = () => JSON.parse(read('tests/fixtures/elevenlabs/voices-v2.json')).voices;
const modelsFixture = () => JSON.parse(read('tests/fixtures/elevenlabs/models.json')).models;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** ElevenLabs as the fixtures recorded it. `failWith` makes every call fail. */
function fakeApi(failWith?: () => Response | never) {
  const keysSeen: string[] = [];
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    keysSeen.push(String((init?.headers as Record<string, string>)['xi-api-key']));
    if (failWith) return failWith();
    if (url.includes('/v2/voices')) return json({ voices: voicesFixture(), has_more: false, total_count: 21, next_page_token: null });
    if (url.includes('/v1/models')) return json(modelsFixture());
    if (url.includes('/stream/with-timestamps')) {
      return new Response(JSON.stringify({ audio_base64: btoa('mp3'), alignment: null, normalized_alignment: null }));
    }
    return json({}, 404);
  });
  return { fetch, keysSeen };
}

interface Fixture {
  deps: OptionsDeps;
  stored: { settings: Settings; key: string | null };
  permission: { granted: boolean; calls: number };
  audio: { src: string; play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn> };
  speech: { speak: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> };
  api: ReturnType<typeof fakeApi>;
  local: ReturnType<typeof fakeLocal>;
}

/** The built-in voice with a download the test finishes, fails or lets the user cancel. */
function fakeLocal(installed: InstallRecord | null = null) {
  const state = {
    record: installed,
    /** What the page's `watchInstall` registered; tests call it as another tab would. */
    installChanged: null as null | (() => void),
    download: null as null | {
      variant: string;
      signal: AbortSignal;
      onProgress(p: DownloadProgress): void;
      finish(): void;
      fail(error: Error): void;
    },
  };
  const client = {
    synthesize: vi.fn(async () => ({ samples: new Float32Array(441), sampleRate: 44_100 })),
    dispose: vi.fn(),
  };
  const deps: LocalVoiceDeps = {
    getInstallRecord: async () => state.record,
    download: vi.fn(
      (variant, { signal, onProgress }) =>
        new Promise<InstallRecord>((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          state.download = {
            variant,
            signal,
            onProgress,
            finish: () => {
              state.record = { variant, bytes: 73_000_000, installedAt: 1, files: [] } as InstallRecord;
              resolve(state.record);
            },
            fail: reject,
          };
        }),
    ),
    deleteModel: vi.fn(async () => void (state.record = null)),
    createClient: vi.fn(() => client),
    watchInstall: (onChange) => void (state.installChanged = onChange),
  };
  return { deps, state, client };
}

function makeDeps(
  options: {
    settings?: Settings;
    key?: string | null;
    granted?: boolean;
    api?: ReturnType<typeof fakeApi>;
    localRecord?: InstallRecord | null;
  } = {},
): Fixture {
  const stored = { settings: options.settings ?? DEFAULT_SETTINGS, key: options.key ?? null };
  const permission = { granted: options.granted ?? true, calls: 0 };
  const audio = { src: '', play: vi.fn(async () => {}), pause: vi.fn() };
  const voices = [
    { name: 'Daniel', lang: 'en-GB', voiceURI: 'urn:daniel', default: false },
    { name: 'Samantha', lang: 'en-US', voiceURI: 'urn:samantha', default: true },
  ] as SpeechSynthesisVoice[];
  const speech = { speak: vi.fn(), cancel: vi.fn(), getVoices: () => voices, addEventListener: vi.fn() };
  const api = options.api ?? fakeApi();
  const local = fakeLocal(options.localRecord);
  const deps: OptionsDeps = {
    loadSettings: async () => structuredClone(stored.settings),
    saveSettings: vi.fn(async (changes: SettingsChanges) => (stored.settings = { ...stored.settings, ...structuredClone(changes) })),
    getApiKey: async () => stored.key,
    setApiKey: vi.fn(async (k: string) => void (stored.key = k)),
    removeApiKey: vi.fn(async () => void (stored.key = null)),
    requestPermission: () => {
      permission.calls++;
      return Promise.resolve(permission.granted);
    },
    hasPermission: async () => permission.granted,
    createProvider: (getApiKey) => createElevenLabsProvider({ getApiKey, fetch: api.fetch }),
    speech: speech as unknown as SpeechSynthesis,
    Utterance: class {
      voice: SpeechSynthesisVoice | null = null;
      lang = '';
      constructor(readonly text: string) {}
      addEventListener() {}
    } as unknown as typeof SpeechSynthesisUtterance,
    createAudio: () => audio,
    createObjectURL: () => 'blob:sample',
    revokeObjectURL: vi.fn(),
    local: local.deps,
  };
  return { deps, stored, permission, audio, speech, api, local };
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const text = (id: string) => $(id).textContent ?? '';
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function resetMarkup() {
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(HTML)![1]!.replace(/<script[\s\S]*?<\/script>/g, '');
}

/** Fresh markup each time, so no earlier page's listeners linger. */
async function mount(fixture: Fixture) {
  resetMarkup();
  const page = mountOptionsPage(document, fixture.deps);
  await page.ready;
  return page;
}

function chooseProvider(value: 'webspeech' | 'elevenlabs' | 'local') {
  document.querySelector<HTMLInputElement>(`input[name="provider"][value="${value}"]`)!.checked = true;
}

afterEach(() => vi.restoreAllMocks());

describe('options page: loading', () => {
  it('shows the saved settings, and never puts the saved key in the page', async () => {
    const settings: Settings = { ...DEFAULT_SETTINGS, provider: 'elevenlabs', webspeech: { voiceURI: 'urn:daniel' } };
    const fixture = makeDeps({ settings, key: SAVED_KEY });
    await mount(fixture);

    expect(document.querySelector<HTMLInputElement>('input[value="elevenlabs"]')!.checked).toBe(true);
    expect(text('key-state')).toBe('A key is saved in this browser.');
    expect($<HTMLInputElement>('api-key').value).toBe('');
    expect(document.documentElement.outerHTML).not.toContain(SAVED_KEY);
    // The catalog loads with the saved key, voices sorted by name.
    expect(text('catalog-status')).toBe('21 voices and 9 models available.');
    expect($<HTMLSelectElement>('voice').value).toBe(DEFAULT_SETTINGS.elevenlabs.voiceId);
    expect($<HTMLSelectElement>('model').value).toBe('eleven_v4_turbo');
    expect($<HTMLSelectElement>('model').selectedOptions[0]!.textContent).toMatch(/\(default\)$/);
    const names = [...$<HTMLSelectElement>('voice').options].map((o) => o.textContent!);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect($<HTMLSelectElement>('webspeech-voice').value).toBe('urn:daniel');
    expect(fixture.api.keysSeen.every((k) => k === SAVED_KEY)).toBe(true);
  });

  it('makes no ElevenLabs call without a key or without the permission', async () => {
    const noKey = makeDeps();
    await mount(noKey);
    expect(text('key-state')).toBe('No key saved.');
    expect($<HTMLButtonElement>('remove-key').disabled).toBe(true);
    expect(noKey.api.fetch).not.toHaveBeenCalled();

    const revoked = makeDeps({ key: SAVED_KEY, granted: false });
    await mount(revoked);
    expect(revoked.api.fetch).not.toHaveBeenCalled();
  });

  it('shows and hides the typed key', async () => {
    await mount(makeDeps());
    const input = $<HTMLInputElement>('api-key');
    const toggle = $<HTMLButtonElement>('toggle-key');
    expect(input.type).toBe('password');
    toggle.click();
    expect([input.type, toggle.textContent, toggle.getAttribute('aria-pressed')]).toEqual(['text', 'Hide', 'true']);
    toggle.click();
    expect([input.type, toggle.textContent, toggle.getAttribute('aria-pressed')]).toEqual(['password', 'Show', 'false']);
  });
});

describe('options page: Check key', () => {
  async function check(fixture: Fixture, typed: string) {
    await mount(fixture);
    $<HTMLInputElement>('api-key').value = typed;
    $<HTMLButtonElement>('check-key').click();
    // The permission request happens inside the click, before any await.
    const askedInClick = fixture.permission.calls;
    await settle();
    await settle();
    return { askedInClick, status: text('key-status'), tone: $('key-status').dataset.tone };
  }

  it('says when there is no key or the text cannot be one', async () => {
    expect((await check(makeDeps(), '')).status).toBe('Paste your ElevenLabs API key first.');
    expect((await check(makeDeps(), 'not a key')).status).toBe('That does not look like an API key.');
  });

  it('asks for the host permission in the click and stops when it is refused', async () => {
    const fixture = makeDeps({ granted: false });
    const result = await check(fixture, FAKE_KEY);
    expect(result.askedInClick).toBe(1);
    expect(result.status).toMatch(/needs your permission to contact api\.elevenlabs\.io/);
    expect(fixture.api.fetch).not.toHaveBeenCalled();
  });

  it('confirms a working key and loads the catalog with it', async () => {
    const fixture = makeDeps();
    const result = await check(fixture, `  ${FAKE_KEY} `);
    expect(result).toMatchObject({ askedInClick: 1, status: 'The key works. Save to keep it.', tone: 'ok' });
    expect(text('catalog-status')).toBe('21 voices and 9 models available.');
    expect(fixture.api.keysSeen.every((k) => k === FAKE_KEY)).toBe(true);
  });

  it('tells a rejected key, a restricted key and a network failure apart', async () => {
    const bad = await check(
      makeDeps({ api: fakeApi(() => json({ detail: { status: 'invalid_api_key', message: 'Invalid API key' } }, 401)) }),
      FAKE_KEY,
    );
    expect(bad).toMatchObject({ status: 'ElevenLabs does not recognise this key.', tone: 'error' });

    const restricted = await check(
      makeDeps({ api: fakeApi(() => json({ detail: { status: 'missing_permissions', message: 'no voices_read' } }, 401)) }),
      FAKE_KEY,
    );
    expect(restricted.status).toMatch(/cannot read voices.*Voices \(read\) and Text to Speech/);

    const offline = await check(
      makeDeps({
        api: fakeApi(() => {
          throw new TypeError('Failed to fetch');
        }),
      }),
      FAKE_KEY,
    );
    expect(offline.status).toBe('Could not reach ElevenLabs: Failed to fetch');
  });

  it('never shows the key, even if an error message echoes it', async () => {
    const echo = makeDeps({ api: fakeApi(() => json({ detail: { status: 'odd', message: `bad key ${FAKE_KEY}` } }, 400)) });
    const result = await check(echo, FAKE_KEY);
    expect(result.status).toContain('[redacted]');
    expect(document.body.textContent).not.toContain(FAKE_KEY);
  });
});

describe('options page: Save and Remove', () => {
  async function save(fixture: Fixture) {
    $<HTMLFormElement>('settings-form').requestSubmit();
    const askedInSubmit = fixture.permission.calls;
    await settle();
    await settle();
    return { askedInSubmit, status: text('save-status'), tone: $('save-status').dataset.tone };
  }

  it('needs a key before it saves ElevenLabs', async () => {
    const fixture = makeDeps();
    await mount(fixture);
    chooseProvider('elevenlabs');
    expect((await save(fixture)).status).toBe('Add your ElevenLabs API key first, or choose the browser voice.');
    expect(fixture.deps.saveSettings).not.toHaveBeenCalled();
  });

  it('saves the key apart from the settings, then clears the field', async () => {
    const fixture = makeDeps();
    await mount(fixture);
    chooseProvider('elevenlabs');
    $<HTMLInputElement>('api-key').value = FAKE_KEY;
    $<HTMLSelectElement>('webspeech-voice').value = 'urn:samantha';

    const result = await save(fixture);

    expect(result).toMatchObject({ askedInSubmit: 1, tone: 'ok' });
    expect(result.status).toMatch(/^Saved\./);
    expect(fixture.deps.setApiKey).toHaveBeenCalledWith(FAKE_KEY);
    // Only the fields the page edits: the speed the player saved stays.
    expect(fixture.deps.saveSettings).toHaveBeenCalledWith({
      provider: 'elevenlabs',
      elevenlabs: { voiceId: DEFAULT_SETTINGS.elevenlabs.voiceId, modelId: 'eleven_v4_turbo' },
      webspeech: { voiceURI: 'urn:samantha' },
      local: { voiceId: 'F1' },
    });
    expect(JSON.stringify(fixture.stored.settings)).not.toContain(FAKE_KEY);
    expect($<HTMLInputElement>('api-key').value).toBe('');
    expect(text('key-state')).toBe('A key is saved in this browser.');
  });

  it('saves nothing when the permission is refused', async () => {
    const fixture = makeDeps({ granted: false });
    await mount(fixture);
    chooseProvider('elevenlabs');
    $<HTMLInputElement>('api-key').value = FAKE_KEY;
    expect((await save(fixture)).status).toMatch(/Settings were not saved\.$/);
    expect(fixture.deps.setApiKey).not.toHaveBeenCalled();
    expect(fixture.deps.saveSettings).not.toHaveBeenCalled();
  });

  it('saves the browser voice without asking for the permission', async () => {
    const fixture = makeDeps({ settings: { ...DEFAULT_SETTINGS, provider: 'elevenlabs' }, key: SAVED_KEY });
    await mount(fixture);
    chooseProvider('webspeech');
    const result = await save(fixture);
    expect(result.askedInSubmit).toBe(0);
    expect(fixture.stored.settings.provider).toBe('webspeech');
  });

  it('removes the saved key', async () => {
    const fixture = makeDeps({ settings: { ...DEFAULT_SETTINGS, provider: 'elevenlabs' }, key: SAVED_KEY });
    await mount(fixture);
    $<HTMLButtonElement>('remove-key').click();
    await settle();
    expect(fixture.stored.key).toBeNull();
    expect(text('key-state')).toBe('No key saved.');
    expect(text('key-status')).toBe('Key removed. Lectern uses the browser voice until you add a key.');
  });
});

describe('options page: Test voice', () => {
  it('plays a short ElevenLabs sample with the chosen voice and model', async () => {
    const fixture = makeDeps({ key: SAVED_KEY });
    await mount(fixture);
    $<HTMLSelectElement>('model').value = 'eleven_flash_v2_5';
    $<HTMLButtonElement>('test-elevenlabs').click();
    await settle();
    await settle();
    await settle();

    const [url, init] = fixture.api.fetch.mock.calls.at(-1)!;
    expect(url).toContain(`/v1/text-to-speech/${DEFAULT_SETTINGS.elevenlabs.voiceId}/stream/with-timestamps`);
    expect(JSON.parse(init!.body as string)).toEqual({ text: SAMPLE_TEXT, model_id: 'eleven_flash_v2_5' });
    expect(SAMPLE_TEXT.length).toBeLessThan(100);
    expect(fixture.audio.src).toBe('blob:sample');
    expect(fixture.audio.play).toHaveBeenCalled();
    expect(text('catalog-status')).toBe('Playing the sample.');
  });

  it('cancels the first ElevenLabs sample when Test is clicked again before it arrives', async () => {
    const fixture = makeDeps({ key: SAVED_KEY });
    const created: Array<Fixture['audio']> = [];
    fixture.deps.createAudio = () => {
      const audio = { src: '', play: vi.fn(async () => {}), pause: vi.fn() };
      created.push(audio);
      return audio;
    };
    await mount(fixture);
    $<HTMLButtonElement>('test-elevenlabs').click();
    $<HTMLButtonElement>('test-elevenlabs').click();
    for (let i = 0; i < 6; i++) await settle();

    const signals = fixture.api.fetch.mock.calls
      .filter(([url]) => url.includes('/stream/with-timestamps'))
      .map(([, init]) => init!.signal!);
    expect(signals).toHaveLength(2);
    expect(signals[0]!.aborted).toBe(true);
    expect(created).toHaveLength(1);
    expect(text('catalog-status')).toBe('Playing the sample.');

    // The browser-voice test stops the ElevenLabs sample.
    $<HTMLButtonElement>('test-webspeech').click();
    expect(created[0]!.pause).toHaveBeenCalled();
  });

  it('keeps "Default for the page language" when the browser voice list updates', async () => {
    const fixture = makeDeps({ settings: { ...DEFAULT_SETTINGS, webspeech: { voiceURI: 'urn:daniel' } } });
    await mount(fixture);
    expect($<HTMLSelectElement>('webspeech-voice').value).toBe('urn:daniel');
    $<HTMLSelectElement>('webspeech-voice').value = '';
    const onVoicesChanged = (fixture.speech as unknown as { addEventListener: ReturnType<typeof vi.fn> })
      .addEventListener.mock.calls.find(([type]) => type === 'voiceschanged')![1] as () => void;
    onVoicesChanged();
    expect($<HTMLSelectElement>('webspeech-voice').value).toBe('');
  });

  it('speaks a sample with the chosen browser voice', async () => {
    const fixture = makeDeps();
    await mount(fixture);
    const options = [...$<HTMLSelectElement>('webspeech-voice').options].map((o) => o.value);
    expect(options).toEqual(['', 'urn:daniel', 'urn:samantha']);
    $<HTMLSelectElement>('webspeech-voice').value = 'urn:daniel';
    $<HTMLButtonElement>('test-webspeech').click();
    const utterance = fixture.speech.speak.mock.calls[0]![0] as { text: string; voice: SpeechSynthesisVoice };
    expect(utterance.text).toBe(SAMPLE_TEXT);
    expect(utterance.voice.name).toBe('Daniel');
  });
});

const INSTALLED: InstallRecord = { variant: 'compact', bytes: 73_000_000, installedAt: 1, files: [] } as InstallRecord;

describe('options page: built-in voice', () => {
  async function submit() {
    $<HTMLFormElement>('settings-form').requestSubmit();
    await settle();
    await settle();
    return text('save-status');
  }

  it('downloads nothing until the licence box is ticked, and names the host first', async () => {
    const fixture = makeDeps();
    await mount(fixture);
    expect(text('local-state')).toBe('Not downloaded.');
    expect(text('local-source')).toMatch(/huggingface|Hugging Face sees your IP address/);
    expect($<HTMLButtonElement>('local-download').textContent).toBe('Download 73 MB');
    expect($<HTMLButtonElement>('local-download').disabled).toBe(true);
    expect($<HTMLAnchorElement>('local-licence').href).toMatch(/^https:\/\/huggingface\.co\/.*LICENSE/);
    $<HTMLButtonElement>('local-download').click();
    await settle();
    expect(fixture.local.deps.download).not.toHaveBeenCalled();
    expect($<HTMLButtonElement>('test-local').disabled).toBe(true);
    expect($('local-recommended').hidden).toBe(true);
  });

  it('shows progress, then the stored voice', async () => {
    const fixture = makeDeps();
    await mount(fixture);
    $<HTMLInputElement>('local-accept').click();
    $<HTMLButtonElement>('local-download').click();
    await settle();
    const download = fixture.local.state.download!;
    expect(download.variant).toBe('compact');
    expect($('local-progress').hidden).toBe(false);
    expect($('local-cancel').hidden).toBe(false);
    expect($<HTMLButtonElement>('local-download').disabled).toBe(true);

    download.onProgress({ loaded: 36_500_000, total: 73_000_000 });
    expect(text('local-status')).toBe('Downloading from huggingface.co: 37 MB of 73 MB.');
    expect($<HTMLProgressElement>('local-progress').value).toBe(36_500_000);

    download.finish();
    await settle();
    expect(text('local-status')).toMatch(/^Downloaded and checked\./);
    expect(text('local-state')).toBe('Downloaded: Compact, 73 MB, stored in this browser.');
    expect($('local-progress').hidden).toBe(true);
    expect($<HTMLButtonElement>('test-local').disabled).toBe(false);
    expect($('local-recommended').hidden).toBe(false);
  });

  it('cancels a download and keeps nothing', async () => {
    const fixture = makeDeps();
    await mount(fixture);
    $<HTMLInputElement>('local-accept').click();
    $<HTMLButtonElement>('local-download').click();
    await settle();
    $<HTMLButtonElement>('local-cancel').click();
    await settle();
    expect(fixture.local.state.download!.signal.aborted).toBe(true);
    expect(text('local-status')).toBe('Download cancelled. Nothing was kept.');
    expect(text('local-state')).toBe('Not downloaded.');
    expect($('local-cancel').hidden).toBe(true);
  });

  it('says why a download failed', async () => {
    const fixture = makeDeps();
    await mount(fixture);
    $<HTMLInputElement>('local-accept').click();
    $<HTMLButtonElement>('local-download').click();
    await settle();
    fixture.local.state.download!.fail(new DownloadError('vocoder.onnx did not match its checksum.'));
    await settle();
    expect(text('local-status')).toBe('vocoder.onnx did not match its checksum. Nothing was kept.');
    expect($('local-status').dataset.tone).toBe('error');
  });

  it('will not save the built-in voice before it is downloaded', async () => {
    const fixture = makeDeps();
    await mount(fixture);
    chooseProvider('local');
    expect(await submit()).toBe('Download the built-in voice first, or choose another voice.');
    expect(fixture.deps.saveSettings).not.toHaveBeenCalled();
  });

  it('saves the built-in voice and the chosen speaker once downloaded', async () => {
    const fixture = makeDeps({ localRecord: INSTALLED, settings: { ...DEFAULT_SETTINGS, local: { voiceId: 'M3' } } });
    await mount(fixture);
    expect($<HTMLSelectElement>('local-voice').value).toBe('M3');
    chooseProvider('local');
    $<HTMLSelectElement>('local-voice').value = 'F2';
    expect(await submit()).toMatch(/^Saved\./);
    expect(fixture.stored.settings).toMatchObject({ provider: 'local', local: { voiceId: 'F2' } });
    expect(fixture.permission.calls).toBe(0);
  });

  it('plays a sample made on this computer with the chosen speaker', async () => {
    const fixture = makeDeps({ localRecord: INSTALLED });
    await mount(fixture);
    $<HTMLSelectElement>('local-voice').value = 'M1';
    $<HTMLButtonElement>('test-local').click();
    await settle();
    await settle();
    expect(fixture.local.client.synthesize).toHaveBeenCalledWith(SAMPLE_TEXT, expect.objectContaining({ lang: 'en', voiceId: 'M1' }));
    expect(fixture.audio.src).toBe('blob:sample');
    expect(fixture.audio.play).toHaveBeenCalled();
    expect(text('local-status')).toBe('Playing the sample.');
  });

  it('follows a download or delete made in another tab', async () => {
    const fixture = makeDeps();
    await mount(fixture);
    fixture.local.state.record = INSTALLED;
    fixture.local.state.installChanged!();
    await settle();
    expect(text('local-state')).toBe('Downloaded: Compact, 73 MB, stored in this browser.');
    expect($<HTMLButtonElement>('test-local').disabled).toBe(false);

    fixture.local.state.record = null;
    fixture.local.state.installChanged!();
    await settle();
    expect(text('local-state')).toBe('Not downloaded.');
    expect($<HTMLButtonElement>('test-local').disabled).toBe(true);
  });

  it('makes the next sample with the new model after a download here or in another tab', async () => {
    const fixture = makeDeps({ localRecord: INSTALLED });
    await mount(fixture);
    $<HTMLButtonElement>('test-local').click();
    await settle();
    expect(fixture.local.deps.createClient).toHaveBeenCalledTimes(1);

    // Another tab replaced Compact with Full: the playing sample stops and the old worker goes.
    fixture.local.state.record = { ...INSTALLED, variant: 'full', bytes: 267_000_000, installedAt: 2 } as InstallRecord;
    fixture.local.state.installChanged!();
    await settle();
    expect(fixture.audio.pause).toHaveBeenCalled();
    expect(fixture.local.client.dispose).toHaveBeenCalledTimes(1);
    $<HTMLButtonElement>('test-local').click();
    await settle();
    expect(fixture.local.deps.createClient).toHaveBeenCalledTimes(2);

    // The same happens when this tab downloads again.
    $<HTMLInputElement>('local-accept').click();
    $<HTMLButtonElement>('local-download').click();
    await settle();
    fixture.local.state.download!.finish();
    await settle();
    expect(fixture.local.client.dispose).toHaveBeenCalledTimes(2);
    $<HTMLButtonElement>('test-local').click();
    await settle();
    expect(fixture.local.deps.createClient).toHaveBeenCalledTimes(3);

    // A change event that leaves the install as it was keeps the worker.
    fixture.local.state.installChanged!();
    await settle();
    expect(fixture.local.client.dispose).toHaveBeenCalledTimes(2);
  });

  it('checks the install again before saving the built-in voice', async () => {
    const fixture = makeDeps({ localRecord: INSTALLED });
    await mount(fixture);
    // Another tab deleted it, and this page missed the change event.
    fixture.local.state.record = null;
    chooseProvider('local');
    expect(await submit()).toBe('Download the built-in voice first, or choose another voice.');
    expect(fixture.deps.saveSettings).not.toHaveBeenCalled();
  });

  it('keeps settings another tab saved when deleting the voice', async () => {
    const fixture = makeDeps({ localRecord: INSTALLED, settings: { ...DEFAULT_SETTINGS, provider: 'local' } });
    await mount(fixture);
    // Another tab switched to ElevenLabs after this page loaded.
    fixture.stored.settings = { ...DEFAULT_SETTINGS, provider: 'elevenlabs', webspeech: { voiceURI: 'urn:daniel' } };
    $<HTMLButtonElement>('local-delete').click();
    await settle();
    await settle();
    expect(fixture.stored.settings).toMatchObject({ provider: 'elevenlabs', webspeech: { voiceURI: 'urn:daniel' } });
    expect(fixture.deps.saveSettings).not.toHaveBeenCalled();
    expect(text('local-status')).toBe('Deleted the downloaded voice.');
  });

  it('deletes the voice and moves a saved choice back to the browser voice', async () => {
    const fixture = makeDeps({ localRecord: INSTALLED, settings: { ...DEFAULT_SETTINGS, provider: 'local' } });
    await mount(fixture);
    $<HTMLButtonElement>('test-local').click();
    await settle();
    $<HTMLButtonElement>('local-delete').click();
    await settle();
    await settle();
    expect(fixture.local.deps.deleteModel).toHaveBeenCalled();
    expect(fixture.local.client.dispose).toHaveBeenCalled();
    expect(fixture.stored.settings.provider).toBe('webspeech');
    expect(text('local-status')).toBe('Deleted the downloaded voice. Lectern uses the browser voice now.');
    expect(text('local-state')).toBe('Not downloaded.');
    expect(document.querySelector<HTMLInputElement>('input[value="webspeech"]')!.checked).toBe(true);
  });
});
