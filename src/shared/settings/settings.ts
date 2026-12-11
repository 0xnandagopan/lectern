/**
 * User settings: types, defaults and validation. Storage lives in store.ts.
 *
 * API keys are not part of `Settings`. They sit under their own storage key
 * so that code reading settings never loads a key by accident, and so the
 * options page and player frame are the only places that read one
 * (architecture.md §6).
 */
import { DEFAULT_MODEL_ID } from '../providers/elevenlabs/adapter';
import { DEFAULT_LOCAL_VOICE_ID, LOCAL_VOICES } from '../providers/local/catalog';

export const SETTINGS_VERSION = 1;

export const PROVIDER_IDS = ['webspeech', 'elevenlabs', 'local'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

/** Providers that need an API key. */
export type KeyedProviderId = Extract<ProviderId, 'elevenlabs'>;

/** Reading speeds the player offers, slowest first. */
export const SPEEDS = [0.25, 0.5, 1, 1.25, 1.5, 2] as const;
export type Speed = (typeof SPEEDS)[number];
export const DEFAULT_SPEED: Speed = 1;

/** George, a premade voice every ElevenLabs account has (spike-findings.md Q6). */
export const DEFAULT_ELEVENLABS_VOICE_ID = 'JBFqnCBsd6RMkjVDRZzb';

export interface Settings {
  version: typeof SETTINGS_VERSION;
  provider: ProviderId;
  elevenlabs: {
    voiceId: string;
    modelId: string;
  };
  webspeech: {
    /** `SpeechSynthesisVoice.voiceURI`, or null for the default voice for the page language. */
    voiceURI: string | null;
  };
  /** Playback rate for every provider. */
  speed: Speed;
  /** The built-in voice. Whether its model is downloaded lives in the install record (model-store.ts). */
  local: {
    voiceId: string;
  };
}

/** Fields a caller may save. The store merges them into what is stored. */
export type SettingsChanges = Partial<Omit<Settings, 'version'>>;

export const DEFAULT_SETTINGS: Settings = {
  version: SETTINGS_VERSION,
  provider: 'webspeech',
  elevenlabs: { voiceId: DEFAULT_ELEVENLABS_VOICE_ID, modelId: DEFAULT_MODEL_ID },
  webspeech: { voiceURI: null },
  speed: DEFAULT_SPEED,
  local: { voiceId: DEFAULT_LOCAL_VOICE_ID },
};

/** Voice and model ids go into request URLs and bodies; keep them plain. */
const PROVIDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_VOICE_URI = 500;

/** Printable ASCII with no spaces. ElevenLabs keys are `sk_` and 48 hex digits. */
const API_KEY_PATTERN = /^[\x21-\x7e]{8,256}$/;

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDER_IDS as readonly string[]).includes(value);
}

export function isSpeed(value: unknown): value is Speed {
  return (SPEEDS as readonly unknown[]).includes(value);
}

/** How the player shows a speed: `0.25x`, `1x`, `1.5x`. */
export function formatSpeed(speed: Speed): string {
  return `${speed}x`;
}

export function isPlainId(value: unknown): value is string {
  return typeof value === 'string' && PROVIDER_ID_PATTERN.test(value);
}

/**
 * Reads stored settings. Each field that is missing or invalid takes its
 * default, so a bad value in one field never resets the others.
 */
export function parseSettings(raw: unknown): Settings {
  const m = asObject(raw);
  const el = asObject(m.elevenlabs);
  const ws = asObject(m.webspeech);
  const lv = asObject(m.local);
  const voiceURI = ws.voiceURI;
  return {
    version: SETTINGS_VERSION,
    provider: isProviderId(m.provider) ? m.provider : DEFAULT_SETTINGS.provider,
    elevenlabs: {
      voiceId: isPlainId(el.voiceId) ? el.voiceId : DEFAULT_SETTINGS.elevenlabs.voiceId,
      modelId: isPlainId(el.modelId) ? el.modelId : DEFAULT_SETTINGS.elevenlabs.modelId,
    },
    webspeech: {
      voiceURI:
        typeof voiceURI === 'string' && voiceURI.length > 0 && voiceURI.length <= MAX_VOICE_URI
          ? voiceURI
          : null,
    },
    speed: isSpeed(m.speed) ? m.speed : DEFAULT_SPEED,
    local: {
      voiceId: LOCAL_VOICES.some((v) => v.id === lv.voiceId) ? (lv.voiceId as string) : DEFAULT_SETTINGS.local.voiceId,
    },
  };
}

/** Trims a pasted key. Returns null when it can't be a key. */
export function normalizeApiKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim();
  return API_KEY_PATTERN.test(key) ? key : null;
}

/**
 * Replaces every occurrence of `secret` in `text`. Provider errors are shown
 * in the player and options page, and the player's errors reach the page, so
 * they pass through this first.
 */
export function redactSecret(text: string, secret: string | null | undefined): string {
  if (!secret) return text;
  return text.split(secret).join('[redacted]');
}
