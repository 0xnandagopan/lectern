/**
 * Turns provider failures into player error codes and short messages
 * (product-spec.md §7.4). The messages go to the player, and through the
 * `error` event to the page, so they never include request details.
 */
import { MissingKeyError } from '../providers/elevenlabs/adapter';
import { ElevenLabsError } from '../providers/elevenlabs/api';
import { LocalVoiceError } from '../providers/local/errors';
import type { SpeakerErrorCode } from './speakers';

export interface ProviderFailure {
  code: SpeakerErrorCode;
  message: string;
  /** Worth retrying after a short wait (network drops, 5xx, rate limits). */
  retryable: boolean;
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

/** Null for an abort, which is a cancel rather than a failure. */
export function classifyProviderError(error: unknown): ProviderFailure | null {
  if (isAbortError(error)) return null;
  if (error instanceof LocalVoiceError) {
    // A missing model can't fix itself by retrying; neither can the rest.
    return { code: 'provider-error', message: error.message, retryable: false };
  }
  if (error instanceof MissingKeyError) {
    return { code: 'provider-key-missing', message: 'No ElevenLabs key is saved.', retryable: false };
  }
  if (error instanceof ElevenLabsError) {
    switch (error.code) {
      case 'invalid_api_key':
        return { code: 'provider-auth', message: 'ElevenLabs rejected your key.', retryable: false };
      case 'missing_permissions':
        return {
          code: 'provider-permission',
          message: 'Your ElevenLabs key lacks the Text to Speech permission.',
          retryable: false,
        };
      case 'quota_exceeded':
        return { code: 'provider-quota', message: 'Your ElevenLabs quota is used up.', retryable: false };
    }
    if (error.status === 401) {
      return { code: 'provider-auth', message: 'ElevenLabs rejected your key.', retryable: false };
    }
    if (error.status === 429) {
      return { code: 'provider-quota', message: 'ElevenLabs is limiting requests. Try again soon.', retryable: true };
    }
    if (error.status >= 500) {
      return { code: 'provider-network', message: `ElevenLabs is not responding (HTTP ${error.status}).`, retryable: true };
    }
    return { code: 'provider-error', message: error.message, retryable: false };
  }
  // fetch rejects with a TypeError when the network or CORS fails.
  if (error instanceof TypeError) {
    return { code: 'provider-network', message: 'Could not reach ElevenLabs.', retryable: true };
  }
  return { code: 'provider-error', message: `ElevenLabs failed: ${String(error)}`, retryable: false };
}
