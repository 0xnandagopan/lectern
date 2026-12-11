/**
 * The worker side of the built-in voice: loads the model once, then runs
 * synthesis requests one at a time, in order. A cancel drops a queued
 * request at once and stops a running one before its next model run.
 *
 * Kept apart from `worker.ts` (which only wires it to `self` and ONNX
 * Runtime) so unit tests can drive it with a fake engine.
 */
import { codeForEngineError, LOCAL_ERROR_MESSAGES } from './errors';
import { nextTask, type EngineAudio, type ModelFiles, type SynthesisOptions } from './engine';
import type { FromWorker, ToWorker } from './worker-protocol';

export interface Engine {
  synthesize(text: string, options: SynthesisOptions): Promise<EngineAudio>;
}

export interface WorkerHostOptions {
  loadEngine(files: ModelFiles): Promise<Engine>;
  post(message: FromWorker, transfer?: Transferable[]): void;
}

type Job = Extract<ToWorker, { type: 'synthesize' }>;

function isAbort(error: unknown): boolean {
  return error instanceof Error || error instanceof DOMException ? error.name === 'AbortError' : false;
}

export function createWorkerHost({ loadEngine, post }: WorkerHostOptions): (message: ToWorker) => void {
  let engine: Promise<Engine> | null = null;
  const queue: Job[] = [];
  let running: number | null = null;
  let busy = false;
  const cancelled = new Set<number>();

  const fail = (id: number | null, error: unknown) => {
    const code = codeForEngineError(error);
    console.warn('Lectern: built-in voice failed', error);
    post({ type: 'failed', id, code, message: LOCAL_ERROR_MESSAGES[code] });
  };

  const pump = async () => {
    if (busy || !engine) return;
    busy = true;
    // Handle the messages that came in during the last run (cancels, mostly)
    // before choosing the next job.
    await nextTask();
    const job = queue.shift();
    if (!job) {
      busy = false;
      return;
    }
    running = job.id;
    try {
      const ready = await engine;
      const audio = await ready.synthesize(job.text, {
        lang: job.lang,
        voiceId: job.voiceId,
        isCancelled: () => cancelled.has(job.id),
      });
      if (cancelled.has(job.id)) post({ type: 'cancelled', id: job.id });
      else post({ type: 'audio', id: job.id, samples: audio.samples, sampleRate: audio.sampleRate }, [audio.samples.buffer]);
    } catch (error) {
      if (isAbort(error) || cancelled.has(job.id)) post({ type: 'cancelled', id: job.id });
      else fail(job.id, error);
    } finally {
      cancelled.delete(job.id);
      running = null;
      busy = false;
      void pump();
    }
  };

  return (message) => {
    switch (message.type) {
      case 'load':
        if (engine) return;
        engine = loadEngine(new Map(message.files));
        engine.then(
          () => post({ type: 'loaded' }),
          (error: unknown) => {
            fail(null, error);
            // Queued work can't run; the owner terminates this worker.
            for (const job of queue.splice(0)) fail(job.id, error);
          },
        );
        void pump();
        return;
      case 'synthesize':
        queue.push(message);
        void pump();
        return;
      case 'cancel': {
        const index = queue.findIndex((job) => job.id === message.id);
        if (index >= 0) {
          queue.splice(index, 1);
          post({ type: 'cancelled', id: message.id });
        } else if (running === message.id) {
          cancelled.add(message.id);
        }
        return;
      }
    }
  };
}
