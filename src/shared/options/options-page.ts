/**
 * Options page logic. `src/entrypoints/options/main.ts` passes the real
 * storage, permission and provider functions; tests pass fakes.
 *
 * The saved key never goes back into the page: the key field starts empty
 * and only holds a key the user is typing. Requests use the typed key when
 * there is one, else the saved key.
 */
import { DEFAULT_MODEL_ID } from '../providers/elevenlabs/adapter';
import type { TTSModel, TTSProvider, Voice } from '../providers/types';
import { classifyProviderError } from '../player/provider-errors';
import { mountLocalVoiceSection, type LocalVoiceDeps } from './local-voice-section';
import {
  DEFAULT_ELEVENLABS_VOICE_ID,
  isProviderId,
  normalizeApiKey,
  redactSecret,
  type ProviderId,
  type Settings,
  type SettingsChanges,
} from '../settings/settings';

export interface OptionsDeps {
  loadSettings(): Promise<Settings>;
  /** Merges the fields the page edits into the stored settings. */
  saveSettings(changes: SettingsChanges): Promise<Settings>;
  getApiKey(): Promise<string | null>;
  setApiKey(key: string): Promise<void>;
  removeApiKey(): Promise<void>;
  /** Must be called before any `await` in a click handler (Firefox needs the gesture). */
  requestPermission(): Promise<boolean>;
  hasPermission(): Promise<boolean>;
  createProvider(getApiKey: () => Promise<string | null>): TTSProvider;
  speech: SpeechSynthesis | null;
  Utterance: typeof SpeechSynthesisUtterance | null;
  createAudio(): { src: string; play(): Promise<void>; pause(): void };
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
  local: LocalVoiceDeps;
}

export const SAMPLE_TEXT = 'Hello. This is how Lectern will read articles to you.';

const PERMISSION_DENIED =
  'Lectern needs your permission to contact api.elevenlabs.io. Nothing was sent.';

type Tone = 'info' | 'ok' | 'error';

function el<T extends HTMLElement>(doc: Document, id: string): T {
  const found = doc.getElementById(id);
  if (!found) throw new Error(`options page is missing #${id}`);
  return found as T;
}

function setOptions(select: HTMLSelectElement, items: Array<{ value: string; label: string; title?: string }>, value: string): void {
  const doc = select.ownerDocument;
  select.replaceChildren(
    ...items.map((item) => {
      const option = doc.createElement('option');
      option.value = item.value;
      option.textContent = item.label;
      if (item.title) option.title = item.title;
      return option;
    }),
  );
  if (!items.some((item) => item.value === value) && value) {
    const option = doc.createElement('option');
    option.value = value;
    option.textContent = `Saved: ${value}`;
    select.prepend(option);
  }
  select.value = value;
}

export interface OptionsPage {
  /** Settles when the page has loaded settings (and the catalog, when a key is saved). */
  ready: Promise<void>;
}

export function mountOptionsPage(doc: Document, deps: OptionsDeps): OptionsPage {
  const form = el<HTMLFormElement>(doc, 'settings-form');
  const keyInput = el<HTMLInputElement>(doc, 'api-key');
  const toggleKey = el<HTMLButtonElement>(doc, 'toggle-key');
  const keyState = el<HTMLElement>(doc, 'key-state');
  const keyStatus = el<HTMLElement>(doc, 'key-status');
  const checkKey = el<HTMLButtonElement>(doc, 'check-key');
  const removeKey = el<HTMLButtonElement>(doc, 'remove-key');
  const voiceSelect = el<HTMLSelectElement>(doc, 'voice');
  const modelSelect = el<HTMLSelectElement>(doc, 'model');
  const refresh = el<HTMLButtonElement>(doc, 'refresh');
  const testElevenLabs = el<HTMLButtonElement>(doc, 'test-elevenlabs');
  const catalogStatus = el<HTMLElement>(doc, 'catalog-status');
  const webspeechVoice = el<HTMLSelectElement>(doc, 'webspeech-voice');
  const testWebSpeech = el<HTMLButtonElement>(doc, 'test-webspeech');
  const webspeechStatus = el<HTMLElement>(doc, 'webspeech-status');
  const saveStatus = el<HTMLElement>(doc, 'save-status');

  let saved: Settings | null = null;
  let hasSavedKey = false;
  let savedKey: string | null = null;
  let sample: { audio: ReturnType<OptionsDeps['createAudio']>; url: string } | null = null;

  const local = mountLocalVoiceSection(doc, deps.local, deps, {
    sampleText: SAMPLE_TEXT,
    stopOtherSamples: () => stopSample(),
    onDeleted: async () => {
      // An unsaved "Built-in voice" choice can't be saved any more.
      if (selectedProvider() === 'local') {
        for (const radio of form.querySelectorAll<HTMLInputElement>('input[name="provider"]')) {
          radio.checked = radio.value === 'webspeech';
        }
      }
      // Another options tab may have saved since this one loaded, so change
      // only the provider, and only if it is still the built-in voice.
      const current = await deps.loadSettings();
      if (current.provider !== 'local') return null;
      saved = await deps.saveSettings({ provider: 'webspeech' });
      return 'Deleted the downloaded voice. Lectern uses the browser voice now.';
    },
  });

  const typedKey = () => keyInput.value.trim();
  /** The key requests use: the one being typed, else the saved one. */
  const requestKey = async () => typedKey() || (savedKey = await deps.getApiKey());
  const provider = deps.createProvider(requestKey);

  const say = (target: HTMLElement, text: string, tone: Tone = 'info') => {
    target.textContent = redactSecret(redactSecret(text, normalizeApiKey(typedKey())), savedKey);
    target.dataset.tone = tone;
  };

  const selectedProvider = (): ProviderId => {
    const checked = form.querySelector<HTMLInputElement>('input[name="provider"]:checked');
    return isProviderId(checked?.value) ? checked.value : 'webspeech';
  };

  const showKeyState = () => {
    keyState.textContent = hasSavedKey ? 'A key is saved in this browser.' : 'No key saved.';
    removeKey.disabled = !hasSavedKey;
  };

  const fillVoices = (voices: Voice[] | null, value: string) => {
    const items = voices
      ? [...voices]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((v) => ({ value: v.id, label: v.name, ...(v.description ? { title: v.description } : {}) }))
      : [{ value: DEFAULT_ELEVENLABS_VOICE_ID, label: 'George (default)' }];
    setOptions(voiceSelect, items, value);
  };

  const fillModels = (models: TTSModel[] | null, value: string) => {
    const items = models
      ? models.map((m) => ({
          value: m.id,
          label: m.id === DEFAULT_MODEL_ID ? `${m.name} (default)` : m.name,
          ...(m.description ? { title: m.description } : {}),
        }))
      : [{ value: DEFAULT_MODEL_ID, label: 'Eleven v4 Turbo (default)' }];
    setOptions(modelSelect, items, value);
  };

  /** Lists voices and models with the current key. Reports failures in the catalog status. */
  const loadCatalog = async (refreshing: boolean): Promise<boolean> => {
    say(catalogStatus, 'Loading voices and models…');
    try {
      const [voices, models] = await Promise.all([
        provider.listVoices({ refresh: refreshing }),
        provider.listModels!({ refresh: refreshing }),
      ]);
      fillVoices(voices, voiceSelect.value);
      fillModels(models, modelSelect.value);
      say(catalogStatus, `${voices.length} voices and ${models.length} models available.`, 'ok');
      return true;
    } catch (error) {
      say(catalogStatus, classifyProviderError(error)?.message ?? 'Loading was cancelled.', 'error');
      return false;
    }
  };

  let webspeechFilled = false;
  const fillWebSpeechVoices = () => {
    const voices = deps.speech?.getVoices() ?? [];
    const items = [
      { value: '', label: 'Default for the page language' },
      ...voices.map((v) => ({ value: v.voiceURI, label: `${v.name} (${v.lang})` })),
    ];
    // The saved voice only on the first fill. Later fills (voiceschanged)
    // keep what the user picked, including the empty "Default" choice.
    const selected = webspeechFilled ? webspeechVoice.value : (saved?.webspeech.voiceURI ?? '');
    setOptions(webspeechVoice, items, selected);
    webspeechFilled = true;
    if (!deps.speech) say(webspeechStatus, 'This browser has no built-in speech.', 'error');
    else if (voices.length === 0) say(webspeechStatus, 'No browser voices found yet.');
    else say(webspeechStatus, `${voices.length} browser voices available.`);
  };

  const ready = (async () => {
    saved = await deps.loadSettings();
    local.setVoiceId(saved.local.voiceId);
    await local.ready;
    hasSavedKey = (await deps.getApiKey()) !== null;
    for (const radio of form.querySelectorAll<HTMLInputElement>('input[name="provider"]')) {
      radio.checked = radio.value === saved.provider;
    }
    showKeyState();
    fillVoices(null, saved.elevenlabs.voiceId);
    fillModels(null, saved.elevenlabs.modelId);
    fillWebSpeechVoices();
    deps.speech?.addEventListener('voiceschanged', fillWebSpeechVoices);
    // No gesture here, so only when the user already allowed ElevenLabs.
    if (hasSavedKey && (await deps.hasPermission())) await loadCatalog(false);
  })();

  toggleKey.addEventListener('click', () => {
    const show = keyInput.type === 'password';
    keyInput.type = show ? 'text' : 'password';
    toggleKey.textContent = show ? 'Hide' : 'Show';
    toggleKey.setAttribute('aria-pressed', String(show));
  });

  /** For buttons that call ElevenLabs: asks for the host permission first, inside the click. */
  const withElevenLabs = (status: HTMLElement, action: () => Promise<void>) => async () => {
    const permission = deps.requestPermission();
    if (!typedKey() && !hasSavedKey) {
      say(status, 'Paste your ElevenLabs API key first.', 'error');
      return;
    }
    if (typedKey() && !normalizeApiKey(typedKey())) {
      say(status, 'That does not look like an API key.', 'error');
      return;
    }
    if (!(await permission)) {
      say(status, PERMISSION_DENIED, 'error');
      return;
    }
    await action();
  };

  checkKey.addEventListener(
    'click',
    withElevenLabs(keyStatus, async () => {
      say(keyStatus, 'Checking the key…');
      const result = await provider.validateKey((await requestKey()) ?? '');
      if (!result.ok) {
        say(keyStatus, result.message ?? 'ElevenLabs did not accept this key.', 'error');
        return;
      }
      say(keyStatus, typedKey() ? 'The key works. Save to keep it.' : 'The saved key works.', 'ok');
      await loadCatalog(true);
    }),
  );

  refresh.addEventListener('click', withElevenLabs(catalogStatus, () => loadCatalog(true).then(() => {})));

  /** The ElevenLabs sample request in flight, so a second click or the other Test button can cancel it. */
  let sampleRequest: AbortController | null = null;
  function stopSample(): void {
    sampleRequest?.abort();
    sampleRequest = null;
    deps.speech?.cancel();
    if (!sample) return;
    sample.audio.pause();
    deps.revokeObjectURL(sample.url);
    sample = null;
  }

  testElevenLabs.addEventListener(
    'click',
    withElevenLabs(catalogStatus, async () => {
      stopSample();
      local.stopSample();
      const request = new AbortController();
      sampleRequest = request;
      say(catalogStatus, 'Making a short sample…');
      try {
        const result = await provider.synthesize({
          text: SAMPLE_TEXT,
          voiceId: voiceSelect.value,
          modelId: modelSelect.value,
          style: {},
          signal: request.signal,
        });
        const blob =
          result.audio instanceof Blob
            ? result.audio
            : new Blob([await new Response(result.audio).arrayBuffer()], { type: result.mimeType });
        // A newer Test click or the browser-voice test took over.
        if (request.signal.aborted) return;
        sampleRequest = null;
        const audio = deps.createAudio();
        const url = deps.createObjectURL(blob);
        sample = { audio, url };
        audio.src = url;
        await audio.play();
        say(catalogStatus, 'Playing the sample.', 'ok');
      } catch (error) {
        if (request.signal.aborted) return;
        const failure = classifyProviderError(error);
        say(catalogStatus, failure?.message ?? `The sample could not play: ${String(error)}`, 'error');
      }
    }),
  );

  testWebSpeech.addEventListener('click', () => {
    if (!deps.speech || !deps.Utterance) {
      say(webspeechStatus, 'This browser has no built-in speech.', 'error');
      return;
    }
    stopSample();
    local.stopSample();
    const utterance = new deps.Utterance(SAMPLE_TEXT);
    const voice = deps.speech.getVoices().find((v) => v.voiceURI === webspeechVoice.value);
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    }
    utterance.addEventListener('error', (event) =>
      say(webspeechStatus, `The browser voice failed: ${event.error}`, 'error'),
    );
    deps.speech.speak(utterance);
    say(webspeechStatus, 'Playing the sample.', 'ok');
  });

  removeKey.addEventListener('click', async () => {
    await deps.removeApiKey();
    hasSavedKey = false;
    savedKey = null;
    showKeyState();
    say(
      keyStatus,
      saved?.provider === 'elevenlabs'
        ? 'Key removed. Lectern uses the browser voice until you add a key.'
        : 'Key removed.',
      'ok',
    );
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const chosen = selectedProvider();
    const permission = chosen === 'elevenlabs' ? deps.requestPermission() : Promise.resolve(true);
    const typed = typedKey();
    if (typed && !normalizeApiKey(typed)) {
      say(saveStatus, 'That does not look like an API key. Nothing was saved.', 'error');
      return;
    }
    if (chosen === 'elevenlabs' && !typed && !hasSavedKey) {
      say(saveStatus, 'Add your ElevenLabs API key first, or choose the browser voice.', 'error');
      return;
    }
    // Another tab may have downloaded or deleted the voice since this page loaded.
    if (chosen === 'local' && !(await local.refresh())) {
      say(saveStatus, 'Download the built-in voice first, or choose another voice.', 'error');
      return;
    }
    if (!(await permission)) {
      say(saveStatus, `${PERMISSION_DENIED} Settings were not saved.`, 'error');
      return;
    }
    try {
      if (typed) {
        await deps.setApiKey(typed);
        keyInput.value = '';
        hasSavedKey = true;
        showKeyState();
      }
      saved = await deps.saveSettings({
        provider: chosen,
        elevenlabs: { voiceId: voiceSelect.value, modelId: modelSelect.value },
        webspeech: { voiceURI: webspeechVoice.value || null },
        local: { voiceId: local.voiceId() },
      });
      say(saveStatus, 'Saved. Lectern uses these settings from the next Play.', 'ok');
    } catch (error) {
      say(saveStatus, `Could not save: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  });

  return { ready };
}
