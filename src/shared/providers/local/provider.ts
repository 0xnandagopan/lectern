/**
 * The built-in voice as a `TTSProvider` (tts-providers.md §6). Audio comes
 * back as WAV with no timings, so the player times sentences from the audio
 * length and leaves the word highlight off.
 */
import type { ProviderCapabilities, StyleCatalog, TTSProvider, Voice } from '../types';
import { LOCAL_VOICES, localLanguageFor, type LocalVoiceInfo } from './catalog';
import type { LocalVoiceClient } from './client';
import { LocalVoiceError } from './errors';
import { MAX_MODEL_CHARS } from './text';
import { encodeWav } from './wav';

export const LOCAL_PROVIDER_ID = 'local';

export const LOCAL_CAPABILITIES: ProviderCapabilities = {
  timing: 'none',
  streaming: false,
  // One model run; longer sentences arrive in pieces (sentence-pieces.ts).
  maxCharsPerRequest: MAX_MODEL_CHARS,
  styleKind: 'none',
  outputFormats: ['wav'],
  // Nothing is sent anywhere while reading. The one-time download needs no
  // host permission either: Hugging Face answers extension pages with CORS.
  requiresHostPermission: [],
};

export function voiceName(voice: LocalVoiceInfo): string {
  return `${voice.id} (${voice.gender})`;
}

export function localVoices(): Voice[] {
  return LOCAL_VOICES.map((voice) => ({
    id: voice.id,
    name: voiceName(voice),
    // One model reads all its languages with every voice.
    language: 'mul',
    labels: { gender: voice.gender },
  }));
}

export interface LocalProviderOptions {
  client: Pick<LocalVoiceClient, 'synthesize'>;
  /** The page language (BCP-47). */
  lang: string;
}

export function createLocalProvider({ client, lang }: LocalProviderOptions): TTSProvider {
  const modelLang = localLanguageFor(lang);
  return {
    id: LOCAL_PROVIDER_ID,
    displayName: 'Built-in voice',
    capabilities: LOCAL_CAPABILITIES,
    validateKey: async () => ({ ok: true }),
    listVoices: async () => localVoices(),
    listStyles: async (): Promise<StyleCatalog> => ({ source: 'bundled', options: [], fetchedAt: 0 }),
    async synthesize(req) {
      if (!modelLang) throw new LocalVoiceError('unsupported-text', `The built-in voice can't read ${lang}.`);
      const audio = await client.synthesize(req.text, { lang: modelLang, voiceId: req.voiceId, signal: req.signal });
      return {
        audio: encodeWav(audio.samples, audio.sampleRate),
        mimeType: 'audio/wav',
        timings: Promise.resolve(null),
      };
    },
  };
}
