/**
 * Failures of the built-in voice. They cross the worker boundary as
 * `{ code, message }` and become a `LocalVoiceError` again on the frame side.
 */
export type LocalVoiceErrorCode =
  /** The weights are not downloaded, or a file is missing from storage. */
  | 'model-missing'
  /** The browser can't run WebAssembly here (or blocks it). */
  | 'wasm-unavailable'
  /** The model or a sentence didn't fit in memory. */
  | 'out-of-memory'
  /** The page's language is not one the model reads. */
  | 'unsupported-text'
  /** Anything else the engine threw. */
  | 'engine-failed';

export class LocalVoiceError extends Error {
  override readonly name = 'LocalVoiceError';
  constructor(
    readonly code: LocalVoiceErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export const LOCAL_ERROR_MESSAGES: Record<LocalVoiceErrorCode, string> = {
  'model-missing': 'The built-in voice is not downloaded. Download it in Settings.',
  'wasm-unavailable': 'This browser cannot run the built-in voice (WebAssembly is unavailable).',
  'out-of-memory': 'The built-in voice ran out of memory.',
  'unsupported-text': "The built-in voice can't read this page's language.",
  'engine-failed': 'The built-in voice failed.',
};

/** Sorts an error thrown by ONNX Runtime or WebAssembly into a code. */
export function codeForEngineError(error: unknown): LocalVoiceErrorCode {
  if (error instanceof LocalVoiceError) return error.code;
  const text = String(error instanceof Error ? `${error.name} ${error.message}` : error);
  if (/out of memory|RangeError: (Array buffer allocation|WebAssembly\.Memory)|could not allocate|bad_alloc/i.test(text)) {
    return 'out-of-memory';
  }
  if (/no available backend|CompileError|wasm-unsafe-eval|Content Security Policy|WebAssembly is not/i.test(text)) {
    return 'wasm-unavailable';
  }
  return 'engine-failed';
}
