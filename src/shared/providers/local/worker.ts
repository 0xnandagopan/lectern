/**
 * The built-in voice's dedicated worker. The player frame (or the options
 * page, for Test voice) starts it, so inference never blocks the player UI
 * and the web page can't reach it.
 *
 * ONNX Runtime's WebAssembly build is bundled with the extension; Vite emits
 * `ort-wasm-simd-threaded.wasm` next to this script. It runs on one thread:
 * the player frame sits inside a web page, so it is never cross-origin
 * isolated and has no SharedArrayBuffer for more.
 */
import * as ort from 'onnxruntime-web/wasm';
import { SupertonicEngine } from './engine';
import { createWorkerHost } from './worker-host';
import type { FromWorker, ToWorker } from './worker-protocol';

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.logLevel = 'error';

const scope = self as unknown as {
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<ToWorker>) => void): void;
};

const handle = createWorkerHost({
  loadEngine: (files) => SupertonicEngine.load(ort, files),
  post: (message, transfer) => scope.postMessage(message, transfer ?? []),
});

scope.addEventListener('message', (event) => handle(event.data));
