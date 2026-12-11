// @vitest-environment node
// Runs the real engine on ONNX Runtime Web's WebAssembly backend, with the
// tiny stand-in model from tests/fixtures/local-voice/standin.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import * as ort from 'onnxruntime-web';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_PACE, SupertonicEngine, type ModelFiles } from '@/shared/providers/local/engine';
import { LocalVoiceError } from '@/shared/providers/local/errors';

const STANDIN = path.resolve(process.cwd(), 'tests/fixtures/local-voice/standin');

function standinFiles(): Map<string, ArrayBuffer> {
  const files = new Map<string, ArrayBuffer>();
  const add = (name: string, file: string) => {
    const bytes = readFileSync(file);
    files.set(name, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  };
  for (const name of readdirSync(path.join(STANDIN, 'onnx'))) add(name, path.join(STANDIN, 'onnx', name));
  add('tts.json', path.join(STANDIN, 'tts.json'));
  add('unicode_indexer.json', path.join(STANDIN, 'unicode_indexer.json'));
  for (const name of readdirSync(path.join(STANDIN, 'voice_styles'))) add(`voice_styles/${name}`, path.join(STANDIN, 'voice_styles', name));
  return files;
}

beforeAll(() => {
  ort.env.wasm.numThreads = 1;
});

describe('SupertonicEngine (stand-in model)', () => {
  it('runs every model and returns audio as long as the duration predictor asks', async () => {
    const engine = await SupertonicEngine.load(ort, standinFiles());
    const text = 'Hello there.';
    const audio = await engine.synthesize(text, { lang: 'en', voiceId: 'F1', steps: 2 });
    // The model sees "<en>Hello there.</en>" and predicts 0.06 s per character.
    const chars = `<en>${text}</en>`.length;
    expect(audio.sampleRate).toBe(44_100);
    // float32 rounding in the model can cost one sample.
    expect(Math.abs(audio.samples.length - ((chars * 0.06) / DEFAULT_PACE) * 44_100)).toBeLessThanOrEqual(1);
    expect(Math.max(...audio.samples.slice(0, 1000))).toBeGreaterThan(0.1);
    await engine.release();
  });

  it('reads a long text in model-sized pieces with a pause between them', async () => {
    const engine = await SupertonicEngine.load(ort, standinFiles());
    const sentence = 'This sentence is about sixty characters long, more or less.';
    const one = await engine.synthesize(sentence, { lang: 'en', voiceId: 'M1', steps: 1 });
    const many = await engine.synthesize(Array(6).fill(sentence).join(' '), { lang: 'en', voiceId: 'M1', steps: 1 });
    // 360 chars split into two pieces of up to 300, with 0.3 s between.
    expect(many.samples.length).toBeGreaterThan(one.samples.length * 5);
    await engine.release();
  });

  it('stops between model runs once cancelled', async () => {
    const engine = await SupertonicEngine.load(ort, standinFiles());
    let checks = 0;
    const run = engine.synthesize('Cancel me.', { lang: 'en', voiceId: 'F1', steps: 5, isCancelled: () => ++checks > 2 });
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(checks).toBe(3);
    await engine.release();
  });

  it('sees a cancel that arrives as a task while a run is going', async () => {
    const engine = await SupertonicEngine.load(ort, standinFiles());
    let cancelled = false;
    const run = engine.synthesize('Cancel me from a message.', { lang: 'en', voiceId: 'F1', steps: 5, isCancelled: () => cancelled });
    // In the worker a cancel is a message event, which only runs between tasks.
    setTimeout(() => (cancelled = true), 0);
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    await engine.release();
  });

  it('reports a missing file and an unknown voice, and pauses briefly for text with nothing to say', async () => {
    const files = standinFiles();
    files.delete('vocoder.onnx');
    await expect(SupertonicEngine.load(ort, files as ModelFiles)).rejects.toMatchObject({ code: 'model-missing' });

    const engine = await SupertonicEngine.load(ort, standinFiles());
    // A scene break must not stop reading: 0.3 s of silence.
    for (const text of ['🎉 🎉', '* * *']) {
      const out = await engine.synthesize(text, { lang: 'en', voiceId: 'F1' });
      expect(out.samples.length).toBe(Math.floor(0.3 * out.sampleRate));
      expect(out.samples.every((v) => v === 0)).toBe(true);
    }
    await expect(engine.synthesize('Hi.', { lang: 'en', voiceId: 'X9' })).rejects.toMatchObject({ code: 'engine-failed' });
    await engine.release();
  });
});
