/** Messages between the built-in voice's worker and the page that owns it. */
import type { LocalVoiceErrorCode } from './errors';

export type ToWorker =
  /** Sent once. The buffers are transferred, not copied. */
  | { type: 'load'; files: Array<[string, ArrayBuffer]> }
  | { type: 'synthesize'; id: number; text: string; lang: string; voiceId: string }
  | { type: 'cancel'; id: number };

export type FromWorker =
  | { type: 'loaded' }
  | { type: 'audio'; id: number; samples: Float32Array; sampleRate: number }
  | { type: 'cancelled'; id: number }
  /** `id` is null when loading failed. */
  | { type: 'failed'; id: number | null; code: LocalVoiceErrorCode; message: string };
