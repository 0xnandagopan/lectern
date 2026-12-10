import { browser } from 'wxt/browser';
import { mountOptionsPage } from '@/shared/options/options-page';
import { createExtensionElevenLabsProvider } from '@/shared/providers/elevenlabs/extension-provider';
import { ELEVENLABS_ORIGINS, requestElevenLabsPermission } from '@/shared/settings/provider-permission';
import { getApiKey, loadSettings, removeApiKey, saveSettings, setApiKey } from '@/shared/settings/store';

const page = mountOptionsPage(document, {
  loadSettings,
  saveSettings: (settings) => saveSettings(settings),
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
});

page.ready.then(
  () => document.documentElement.setAttribute('data-ready', 'true'),
  (error: unknown) => {
    console.warn('Lectern: could not load settings', error);
    document.documentElement.setAttribute('data-ready', 'error');
  },
);
