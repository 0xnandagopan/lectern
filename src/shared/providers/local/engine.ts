/*!
 * Supertonic inference for the built-in voice. The pipeline (duration
 * predictor, text encoder, flow-matching steps, vocoder) follows
 * `TextToSpeech` in Supertonic's web example
 * (https://github.com/supertone-oss-archive/supertonic, web/helper.js):
 *
 * Copyright (c) 2025 Supertone Inc.
 * Licensed under the MIT License. See THIRD_PARTY_NOTICES.txt.
 */
import type * as Ort from 'onnxruntime-web';
import { LOCAL_VOICES } from './catalog';
import { LocalVoiceError } from './errors';
import { chunkForModel, prepareText } from './text';

type OrtModule = Pick<typeof Ort, 'InferenceSession' | 'Tensor'>;
type Session = Ort.InferenceSession;
type Tensor = Ort.Tensor;

/** The files the engine reads, by `ModelFile.name`. */
export type ModelFiles = ReadonlyMap<string, ArrayBuffer>;

export const ONNX_FILES = ['duration_predictor.onnx', 'text_encoder.onnx', 'vector_estimator.onnx', 'vocoder.onnx'] as const;

interface TtsConfig {
  ae: { sample_rate: number; base_chunk_size: number };
  ttl: { latent_dim: number; chunk_compress_factor: number };
}

interface StyleJson {
  style_ttl: { dims: number[]; data: unknown };
  style_dp: { dims: number[]; data: unknown };
}

export interface SynthesisOptions {
  lang: string;
  voiceId: string;
  /** Flow-matching steps. More is cleaner and slower. */
  steps?: number;
  /** Supertonic's own pace, applied to the predicted duration. */
  pace?: number;
  /** Checked between model runs; throws an AbortError when true. */
  isCancelled?: () => boolean;
}

export interface EngineAudio {
  samples: Float32Array;
  sampleRate: number;
}

/** Supertonic's web example uses 5 steps and a pace of 1.05. */
export const DEFAULT_STEPS = 5;
export const DEFAULT_PACE = 1.05;
/** Silence between the pieces of a text longer than one model run. */
const GAP_SECONDS = 0.3;

const decoder = new TextDecoder();

function readJson<T>(files: ModelFiles, name: string): T {
  const bytes = files.get(name);
  if (!bytes) throw new LocalVoiceError('model-missing', `missing ${name}`);
  return JSON.parse(decoder.decode(bytes)) as T;
}

function flatFloats(data: unknown): Float32Array {
  return Float32Array.from((data as unknown[]).flat(Infinity) as number[]);
}

function gaussian(): number {
  const u1 = Math.max(1e-4, Math.random());
  const u2 = Math.random();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

/**
 * Waits for the next task. Single-threaded ONNX Runtime finishes a run on
 * microtasks alone, so without this a worker never handles the cancel
 * messages that arrive while it synthesizes.
 */
export function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export class SupertonicEngine {
  readonly #styles = new Map<string, { ttl: Tensor; dp: Tensor }>();

  private constructor(
    private readonly ort: OrtModule,
    private readonly config: TtsConfig,
    private readonly indexer: readonly number[],
    private readonly sessions: Record<(typeof ONNX_FILES)[number], Session>,
    private readonly files: ModelFiles,
  ) {}

  /**
   * Creates the four ONNX sessions. `disable_quant_qdq` makes ONNX Runtime
   * fold the compact model's int8 weights back into fp32 constants, so both
   * variants run the same fp32 kernels at the same speed.
   */
  static async load(ort: OrtModule, files: ModelFiles): Promise<SupertonicEngine> {
    const config = readJson<TtsConfig>(files, 'tts.json');
    const indexer = readJson<number[]>(files, 'unicode_indexer.json');
    const options: Ort.InferenceSession.SessionOptions = {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
      extra: { session: { disable_quant_qdq: '1' } },
    };
    const sessions = {} as Record<(typeof ONNX_FILES)[number], Session>;
    for (const name of ONNX_FILES) {
      const bytes = files.get(name);
      if (!bytes) throw new LocalVoiceError('model-missing', `missing ${name}`);
      sessions[name] = await ort.InferenceSession.create(new Uint8Array(bytes), options);
    }
    // ONNX Runtime keeps its own copy of the weights; hold on to the voices only.
    const voices = new Map([...files].filter(([name]) => name.startsWith('voice_styles/')));
    return new SupertonicEngine(ort, config, indexer, sessions, voices);
  }

  get sampleRate(): number {
    return this.config.ae.sample_rate;
  }

  #style(voiceId: string): { ttl: Tensor; dp: Tensor } {
    const cached = this.#styles.get(voiceId);
    if (cached) return cached;
    if (!LOCAL_VOICES.some((v) => v.id === voiceId)) throw new LocalVoiceError('engine-failed', `unknown voice ${voiceId}`);
    const json = readJson<StyleJson>(this.files, `voice_styles/${voiceId}.json`);
    const style = {
      ttl: new this.ort.Tensor('float32', flatFloats(json.style_ttl.data), json.style_ttl.dims),
      dp: new this.ort.Tensor('float32', flatFloats(json.style_dp.data), json.style_dp.dims),
    };
    this.#styles.set(voiceId, style);
    return style;
  }

  async synthesize(text: string, options: SynthesisOptions): Promise<EngineAudio> {
    const style = this.#style(options.voiceId);
    const pieces = chunkForModel(text)
      .map((piece) => prepareText(piece, options.lang))
      .filter((piece): piece is string => piece !== null);
    // A scene break ("* * *") or an emoji-only line: a short pause, so reading goes on.
    if (pieces.length === 0) return { samples: new Float32Array(Math.floor(GAP_SECONDS * this.sampleRate)), sampleRate: this.sampleRate };
    const parts: Float32Array[] = [];
    for (const piece of pieces) parts.push(await this.#run(piece, style, options));

    const gap = Math.floor(GAP_SECONDS * this.sampleRate);
    const total = parts.reduce((sum, p) => sum + p.length, 0) + gap * (parts.length - 1);
    const samples = new Float32Array(total);
    let offset = 0;
    for (const [i, part] of parts.entries()) {
      if (i > 0) offset += gap;
      samples.set(part, offset);
      offset += part.length;
    }
    return { samples, sampleRate: this.sampleRate };
  }

  async #run(text: string, style: { ttl: Tensor; dp: Tensor }, options: SynthesisOptions): Promise<Float32Array> {
    const { ort, config } = this;
    const check = async () => {
      await nextTask();
      if (options.isCancelled?.()) throw abortError();
    };
    const steps = options.steps ?? DEFAULT_STEPS;
    const codes = Array.from(text, (ch) => {
      const cp = ch.codePointAt(0)!;
      return cp < this.indexer.length ? this.indexer[cp]! : -1;
    });
    const n = codes.length;
    const textIds = new ort.Tensor('int64', BigInt64Array.from(codes, BigInt), [1, n]);
    const textMask = new ort.Tensor('float32', new Float32Array(n).fill(1), [1, 1, n]);

    await check();
    const dp = await this.sessions['duration_predictor.onnx'].run({ text_ids: textIds, style_dp: style.dp, text_mask: textMask });
    const seconds = (dp.duration!.data as Float32Array)[0]! / (options.pace ?? DEFAULT_PACE);
    await check();
    const te = await this.sessions['text_encoder.onnx'].run({ text_ids: textIds, style_ttl: style.ttl, text_mask: textMask });

    const wavLength = Math.max(1, Math.floor(seconds * config.ae.sample_rate));
    const chunk = config.ae.base_chunk_size * config.ttl.chunk_compress_factor;
    const latentLength = Math.ceil(wavLength / chunk);
    const latentDim = config.ttl.latent_dim * config.ttl.chunk_compress_factor;
    let latent: Float32Array = Float32Array.from({ length: latentDim * latentLength }, gaussian);
    const latentMask = new ort.Tensor('float32', new Float32Array(latentLength).fill(1), [1, 1, latentLength]);
    const totalStep = new ort.Tensor('float32', new Float32Array([steps]), [1]);

    for (let step = 0; step < steps; step++) {
      await check();
      const out = await this.sessions['vector_estimator.onnx'].run({
        noisy_latent: new ort.Tensor('float32', latent, [1, latentDim, latentLength]),
        text_emb: te.text_emb!,
        style_ttl: style.ttl,
        latent_mask: latentMask,
        text_mask: textMask,
        current_step: new ort.Tensor('float32', new Float32Array([step]), [1]),
        total_step: totalStep,
      });
      latent = out.denoised_latent!.data as Float32Array;
    }
    await check();
    const vocoded = await this.sessions['vocoder.onnx'].run({
      latent: new ort.Tensor('float32', latent, [1, latentDim, latentLength]),
    });
    const wav = vocoded.wav_tts!.data as Float32Array;
    return wav.slice(0, Math.min(wavLength, wav.length));
  }

  async release(): Promise<void> {
    await Promise.all(Object.values(this.sessions).map((s) => s.release()));
  }
}
