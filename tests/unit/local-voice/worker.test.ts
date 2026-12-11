import { describe, expect, it, vi } from 'vitest';
import { LocalVoiceClient, type WorkerLike } from '@/shared/providers/local/client';
import type { EngineAudio, SynthesisOptions } from '@/shared/providers/local/engine';
import { LocalVoiceError } from '@/shared/providers/local/errors';
import { createWorkerHost, type Engine } from '@/shared/providers/local/worker-host';
import type { FromWorker, ToWorker } from '@/shared/providers/local/worker-protocol';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** An engine whose runs finish when the test says so. Checks `isCancelled` like the real one. */
function manualEngine() {
  const runs: Array<{ text: string; options: SynthesisOptions; finish(): void }> = [];
  const engine: Engine = {
    synthesize: (text, options) =>
      new Promise<EngineAudio>((resolve, reject) => {
        runs.push({
          text,
          options,
          finish: () => {
            if (options.isCancelled?.()) reject(new DOMException('Aborted', 'AbortError'));
            else resolve({ samples: new Float32Array([text.length]), sampleRate: 44_100 });
          },
        });
      }),
  };
  return { engine, runs };
}

describe('worker host', () => {
  function setup(loadEngine: () => Promise<Engine>) {
    const posted: FromWorker[] = [];
    const handle = createWorkerHost({ loadEngine, post: (m) => posted.push(m) });
    return { posted, handle };
  }
  const job = (id: number, text = `text ${id}`): ToWorker => ({ type: 'synthesize', id, text, lang: 'en', voiceId: 'F1' });

  it('loads once, then runs requests one at a time in order', async () => {
    const { engine, runs } = manualEngine();
    const load = vi.fn(async () => engine);
    const { posted, handle } = setup(load);
    handle({ type: 'load', files: [] });
    handle({ type: 'load', files: [] });
    handle(job(1));
    handle(job(2));
    await tick();
    expect(load).toHaveBeenCalledTimes(1);
    expect(runs.map((r) => r.text)).toEqual(['text 1']);
    runs[0]!.finish();
    await vi.waitFor(() => expect(runs.map((r) => r.text)).toEqual(['text 1', 'text 2']));
    runs[1]!.finish();
    await vi.waitFor(() => expect(posted.map((m) => m.type)).toEqual(['loaded', 'audio', 'audio']));
  });

  it('drops a queued request at once and stops a running one at its next check', async () => {
    const { engine, runs } = manualEngine();
    const { posted, handle } = setup(async () => engine);
    handle({ type: 'load', files: [] });
    handle(job(1));
    handle(job(2));
    await tick();
    handle({ type: 'cancel', id: 2 });
    expect(posted).toContainEqual({ type: 'cancelled', id: 2 });
    handle({ type: 'cancel', id: 1 });
    runs[0]!.finish();
    await tick();
    expect(posted).toContainEqual({ type: 'cancelled', id: 1 });
    expect(runs).toHaveLength(1);
    expect(posted.some((m) => m.type === 'audio')).toBe(false);
  });

  it('handles cancels that arrived during a run before it starts the next queued request', async () => {
    // A run that finishes on microtasks alone, like ONNX Runtime's single-threaded WASM.
    const runs: string[] = [];
    const engine: Engine = {
      synthesize: async (text) => {
        runs.push(text);
        await Promise.resolve();
        return { samples: new Float32Array([text.length]), sampleRate: 44_100 };
      },
    };
    const { posted, handle } = setup(async () => engine);
    handle({ type: 'load', files: [] });
    handle(job(1));
    handle(job(2));
    handle(job(3));
    // Messages arrive as tasks, so these land only once the worker yields to the event loop.
    setTimeout(() => {
      handle({ type: 'cancel', id: 2 });
      handle({ type: 'cancel', id: 3 });
    }, 0);
    await vi.waitFor(() => expect(posted.filter((m) => m.type === 'cancelled')).toHaveLength(2));
    await tick();
    expect(runs).toEqual(['text 1']);
  });

  it('reports a load failure and fails what was waiting', async () => {
    const { posted, handle } = setup(async () => {
      throw new LocalVoiceError('model-missing', 'gone');
    });
    handle({ type: 'load', files: [] });
    handle(job(1));
    await tick();
    await tick();
    expect(posted).toContainEqual(expect.objectContaining({ type: 'failed', id: null, code: 'model-missing' }));
    expect(posted).toContainEqual(expect.objectContaining({ type: 'failed', id: 1, code: 'model-missing' }));
  });
});

/** A worker that runs the real host with a manual engine, on microtasks. */
function fakeWorker(engine: Engine | (() => Promise<Engine>)) {
  const listeners: { message: Array<(e: MessageEvent<FromWorker>) => void>; error: Array<(e: ErrorEvent) => void> } = {
    message: [],
    error: [],
  };
  const sent: ToWorker[] = [];
  const handle = createWorkerHost({
    loadEngine: typeof engine === 'function' ? engine : async () => engine,
    post: (message) => queueMicrotask(() => listeners.message.forEach((l) => l({ data: message } as MessageEvent<FromWorker>))),
  });
  const worker = {
    terminated: false,
    sent,
    postMessage: (message: ToWorker) => {
      sent.push(message);
      handle(message);
    },
    addEventListener: (type: 'message' | 'error', listener: never) => listeners[type].push(listener),
    terminate() {
      this.terminated = true;
    },
    crash(message: string) {
      listeners.error.forEach((l) => l({ message, preventDefault() {} } as ErrorEvent));
    },
  };
  return worker;
}

describe('LocalVoiceClient', () => {
  function setup(engine: Engine, loadFiles = async () => new Map([['tts.json', new ArrayBuffer(2)]])) {
    const workers: Array<ReturnType<typeof fakeWorker>> = [];
    const client = new LocalVoiceClient({
      createWorker: () => {
        const w = fakeWorker(engine);
        workers.push(w);
        return w as unknown as WorkerLike;
      },
      loadFiles,
    });
    return { client, workers };
  }

  it('starts the worker once, sends it the model, and resolves with audio', async () => {
    const { engine, runs } = manualEngine();
    const { client, workers } = setup(engine);
    const first = client.synthesize('Hello.', { lang: 'en', voiceId: 'F1', signal: new AbortController().signal });
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    runs[0]!.finish();
    expect((await first).samples[0]).toBe('Hello.'.length);
    expect(workers).toHaveLength(1);
    expect(workers[0]!.sent[0]).toMatchObject({ type: 'load' });
  });

  it('rejects an aborted request at once and tells the worker', async () => {
    const { engine, runs } = manualEngine();
    const { client, workers } = setup(engine);
    const controller = new AbortController();
    const request = client.synthesize('Stop me.', { lang: 'en', voiceId: 'F1', signal: controller.signal });
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(workers[0]!.sent).toContainEqual({ type: 'cancel', id: 1 });
    expect(runs[0]!.options.isCancelled?.()).toBe(true);
  });

  it('fails pending requests when the worker dies, and starts a new worker next time', async () => {
    const { engine, runs } = manualEngine();
    const { client, workers } = setup(engine);
    const request = client.synthesize('Big.', { lang: 'en', voiceId: 'F1', signal: new AbortController().signal });
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    workers[0]!.crash('Uncaught RangeError: WebAssembly.Memory(): could not allocate memory');
    await expect(request).rejects.toMatchObject({ code: 'out-of-memory' });
    expect(workers[0]!.terminated).toBe(true);

    const next = client.synthesize('Again.', { lang: 'en', voiceId: 'F1', signal: new AbortController().signal });
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    runs[1]!.finish();
    await expect(next).resolves.toBeTruthy();
    expect(workers).toHaveLength(2);
  });

  it('passes on a missing model, and dispose rejects what is pending', async () => {
    const { engine } = manualEngine();
    const missing = setup(engine, async () => {
      throw new LocalVoiceError('model-missing', 'The built-in voice is not downloaded.');
    });
    await expect(
      missing.client.synthesize('Hi.', { lang: 'en', voiceId: 'F1', signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'model-missing' });
    expect(missing.workers[0]!.terminated).toBe(true);

    const { client, workers } = setup(engine);
    const pending = client.synthesize('Hi.', { lang: 'en', voiceId: 'F1', signal: new AbortController().signal });
    client.dispose();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(workers[0]!.terminated).toBe(true);
  });
});
