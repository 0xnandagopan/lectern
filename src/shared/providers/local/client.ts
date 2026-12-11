/**
 * The page side of the built-in voice: owns one worker, loads the model into
 * it, and turns requests into promises.
 *
 * - The worker starts on the first `warmUp()` or `synthesize()`, and reads
 *   the weights through `loadFiles` (IndexedDB in the extension origin).
 * - Aborting a request rejects it at once with an AbortError and tells the
 *   worker, which drops it from its queue or stops it before the next model
 *   run.
 * - If the worker dies (out of memory, WebAssembly blocked), every pending
 *   request fails with a `LocalVoiceError`, and the next request starts a
 *   new worker.
 */
import type { EngineAudio, ModelFiles } from './engine';
import { LOCAL_ERROR_MESSAGES, LocalVoiceError, codeForEngineError } from './errors';
import type { FromWorker, ToWorker } from './worker-protocol';

/** The parts of `Worker` the client uses. */
export interface WorkerLike {
  postMessage(message: ToWorker, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<FromWorker>) => void): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  terminate(): void;
}

export interface LocalVoiceClientOptions {
  createWorker(): WorkerLike;
  /** Reads the downloaded model. Throws a `LocalVoiceError('model-missing')` when it isn't there. */
  loadFiles(): Promise<ModelFiles>;
}

export interface SynthesizeOptions {
  lang: string;
  voiceId: string;
  signal: AbortSignal;
}

interface Pending {
  resolve(audio: EngineAudio): void;
  reject(error: unknown): void;
}

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

export class LocalVoiceClient {
  #worker: WorkerLike | null = null;
  #ready: Promise<void> | null = null;
  #nextId = 1;
  readonly #pending = new Map<number, Pending>();

  constructor(private readonly options: LocalVoiceClientOptions) {}

  /** Starts the worker and loads the model, so the first sentence doesn't wait for it. */
  warmUp(): Promise<void> {
    return (this.#ready ??= this.#start());
  }

  async synthesize(text: string, { lang, voiceId, signal }: SynthesizeOptions): Promise<EngineAudio> {
    if (signal.aborted) throw abortError();
    const ready = this.warmUp();
    const worker = this.#worker;
    const id = this.#nextId++;
    return new Promise<EngineAudio>((resolve, reject) => {
      const onAbort = () => {
        if (!this.#pending.delete(id)) return;
        this.#worker?.postMessage({ type: 'cancel', id });
        reject(abortError());
      };
      this.#pending.set(id, {
        resolve: (audio) => {
          signal.removeEventListener('abort', onAbort);
          resolve(audio);
        },
        reject: (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      });
      signal.addEventListener('abort', onAbort, { once: true });
      ready.then(
        () => {
          if (this.#pending.has(id) && this.#worker === worker) worker?.postMessage({ type: 'synthesize', id, text, lang, voiceId });
        },
        (error: unknown) => this.#settle(id)?.reject(error),
      );
    });
  }

  /** Stops the worker and frees the model. A later request starts a new one. */
  dispose(): void {
    this.#stop(abortError());
  }

  #settle(id: number): Pending | undefined {
    const pending = this.#pending.get(id);
    this.#pending.delete(id);
    return pending;
  }

  #start(): Promise<void> {
    const worker = this.options.createWorker();
    this.#worker = worker;
    const loaded = new Promise<void>((resolve, reject) => {
      worker.addEventListener('message', (event) => {
        const message = event.data;
        switch (message.type) {
          case 'loaded':
            resolve();
            return;
          case 'audio':
            this.#settle(message.id)?.resolve({ samples: message.samples, sampleRate: message.sampleRate });
            return;
          case 'cancelled':
            this.#settle(message.id)?.reject(abortError());
            return;
          case 'failed': {
            const error = new LocalVoiceError(message.code, message.message);
            if (message.id === null) {
              reject(error);
              this.#stop(error);
            } else this.#settle(message.id)?.reject(error);
            return;
          }
        }
      });
      worker.addEventListener('error', (event) => {
        event.preventDefault?.();
        const code = codeForEngineError(event.message ?? event);
        const error = new LocalVoiceError(code, LOCAL_ERROR_MESSAGES[code]);
        reject(error);
        if (this.#worker === worker) this.#stop(error);
      });
    });
    return this.options.loadFiles().then((files) => {
      if (this.#worker !== worker) throw abortError();
      const entries = [...files];
      worker.postMessage(
        { type: 'load', files: entries },
        entries.map(([, bytes]) => bytes),
      );
      return loaded;
    }).catch((error: unknown) => {
      if (this.#worker === worker) this.#stop(error);
      throw error;
    });
  }

  #stop(error: unknown): void {
    this.#worker?.terminate();
    this.#worker = null;
    this.#ready = null;
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const p of pending) p.reject(error);
  }
}
