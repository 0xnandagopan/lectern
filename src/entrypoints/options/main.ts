import { browser } from 'wxt/browser';
import { mountOptionsPage } from '@/shared/options/options-page';
import { createExtensionElevenLabsProvider } from '@/shared/providers/elevenlabs/extension-provider';
import {
  createExtensionLocalClient,
  localArea,
  localFileStore,
  resolveVariant,
} from '@/shared/providers/local/extension-local';
import { LOCAL_VOICE_KEY, deleteModel, downloadModel, getInstallRecord } from '@/shared/providers/local/model-store';
import { ELEVENLABS_ORIGINS, requestElevenLabsPermission } from '@/shared/settings/provider-permission';
import { getApiKey, loadSettings, removeApiKey, saveSettings, setApiKey } from '@/shared/settings/store';

const page = mountOptionsPage(document, {
  loadSettings,
  saveSettings: (changes) => saveSettings(changes),
  getApiKey: () => getApiKey('elevenlabs'),
  setApiKey: (key) => setApiKey('elevenlabs', key),
  removeApiKey: () => removeApiKey('elevenlabs'),
  requestPermission: requestElevenLabsPermission,
  hasPermission: () => browser.permissions.contains({ origins: ELEVENLABS_ORIGINS }).catch(() => false),
  createProvider: createExtensionElevenLabsProvider,
  speech: 'speechSynthesis' in window ? speechSynthesis : null,
  Utterance: 'SpeechSynthesisUtterance' in window ? SpeechSynthesisUtterance : null,
  createAudio: () => new Audio(),
  createObjectURL: (blob) => URL.createObjectURL(blob),
  revokeObjectURL: (url) => URL.revokeObjectURL(url),
  local: {
    getInstallRecord: () => getInstallRecord(localArea()),
    download: async (id, { signal, onProgress }) =>
      downloadModel(await resolveVariant(id), {
        fetch: (url, init) => fetch(url, { ...init, credentials: 'omit', cache: 'no-store' }),
        store: localFileStore(),
        area: localArea(),
        signal,
        onProgress,
      }),
    deleteModel: () => deleteModel({ store: localFileStore(), area: localArea() }),
    createClient: createExtensionLocalClient,
    watchInstall: (onChange) =>
      browser.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && LOCAL_VOICE_KEY in changes) onChange();
      }),
  },
});

page.ready.then(
  () => document.documentElement.setAttribute('data-ready', 'true'),
  (error: unknown) => {
    console.warn('Lectern: could not load settings', error);
    document.documentElement.setAttribute('data-ready', 'error');
  },
);
