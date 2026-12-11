/**
 * Which voice the player frame uses, and the speaker wrapper that lets the
 * frame change it mid-article (fallback to the browser voice, or new
 * settings picked up on the next play).
 */
import { localLanguageFor } from '../providers/local/catalog';
import type { Settings } from '../settings/settings';
import type { SentenceSpeaker, SpeakCallbacks, SpeakerErrorCode } from './speakers';

export type VoiceChoice =
  | { kind: 'elevenlabs'; voiceId: string; modelId: string }
  | { kind: 'local'; voiceId: string }
  | { kind: 'webspeech'; voiceURI: string | null; notice?: string };

export const NO_KEY_NOTICE = 'No ElevenLabs key saved. Using the browser voice.';
export const UNTRUSTED_NOTICE = 'Lectern did not open this player, so it uses the browser voice.';
export const NO_LOCAL_MODEL_NOTICE = 'The built-in voice is not downloaded. Using the browser voice.';
export const LOCAL_LANGUAGE_NOTICE = "The built-in voice can't read this page's language. Using the browser voice.";

/** What the frame knows about the built-in voice when it picks a voice. */
export interface LocalVoiceState {
  /** The model is downloaded (an install record exists). */
  installed: boolean;
  /** The page language, BCP-47. */
  lang: string;
}

/**
 * ElevenLabs when the settings pick it and a key is saved, the built-in
 * voice when the settings pick it, its model is downloaded and it reads the
 * page's language, else the browser voice. `trustedFrame` is false for a
 * player that Lectern's content script did not create (frame-trust.ts),
 * which must not spend the user's key or run the model.
 */
export function chooseVoice(
  settings: Settings,
  hasElevenLabsKey: boolean,
  trustedFrame = true,
  local: LocalVoiceState = { installed: false, lang: '' },
): VoiceChoice {
  const webspeech = { kind: 'webspeech' as const, voiceURI: settings.webspeech.voiceURI };
  if (settings.provider === 'webspeech') return webspeech;
  if (!trustedFrame) return { ...webspeech, notice: UNTRUSTED_NOTICE };
  if (settings.provider === 'local') {
    if (!local.installed) return { ...webspeech, notice: NO_LOCAL_MODEL_NOTICE };
    if (!localLanguageFor(local.lang)) return { ...webspeech, notice: LOCAL_LANGUAGE_NOTICE };
    return { kind: 'local', voiceId: settings.local.voiceId };
  }
  if (!hasElevenLabsKey) return { ...webspeech, notice: NO_KEY_NOTICE };
  return { kind: 'elevenlabs', voiceId: settings.elevenlabs.voiceId, modelId: settings.elevenlabs.modelId };
}

const LABELS: Record<VoiceChoice['kind'], string> = {
  elevenlabs: 'ElevenLabs',
  local: 'Built-in voice',
  webspeech: 'Browser voice',
};

export function voiceLabel(choice: VoiceChoice): string {
  return LABELS[choice.kind];
}

/**
 * Errors that pause playback and let the user retry or switch to the browser
 * voice, rather than end the session (product-spec.md §7.4).
 */
const RECOVERABLE: ReadonlySet<SpeakerErrorCode> = new Set<SpeakerErrorCode>([
  'provider-key-missing',
  'provider-auth',
  'provider-permission',
  'provider-quota',
  'provider-network',
  'provider-error',
  'audio-blocked',
  'audio-error',
]);

export function isRecoverable(code: SpeakerErrorCode): boolean {
  return RECOVERABLE.has(code);
}

type Disposable = SentenceSpeaker & { dispose?(): void };

/**
 * Forwards to an inner speaker that the frame can swap. Recoverable errors
 * go to `onRecoverableError` instead of the engine, so the frame can pause
 * at the current sentence and offer a way on.
 */
export class SwitchableSpeaker implements SentenceSpeaker {
  #inner: Disposable;

  constructor(
    inner: Disposable,
    private readonly onRecoverableError: (code: SpeakerErrorCode, message: string) => void,
  ) {
    this.#inner = inner;
  }

  get inner(): SentenceSpeaker {
    return this.#inner;
  }

  /** Stops and frees the current speaker, then uses `next` from the next `speak`. */
  replace(next: Disposable): void {
    this.#inner.cancel();
    this.#inner.dispose?.();
    this.#inner = next;
  }

  speak(text: string, cb: SpeakCallbacks, index?: number): void {
    this.#inner.speak(
      text,
      {
        ...cb,
        onError: (code, message) => {
          if (isRecoverable(code)) this.onRecoverableError(code, message);
          else cb.onError(code, message);
        },
      },
      index,
    );
  }

  cancel(): void {
    this.#inner.cancel();
  }

  pause(): void {
    if (this.#inner.pause) this.#inner.pause();
    else this.#inner.cancel();
  }

  setRate(rate: number): void {
    this.#inner.setRate?.(rate);
  }

  dispose(): void {
    this.#inner.cancel();
    this.#inner.dispose?.();
  }
}
