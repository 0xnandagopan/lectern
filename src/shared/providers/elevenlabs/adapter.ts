/**
 * ElevenLabs `TTSProvider` (M0 spike quality). Streams
 * `/v1/text-to-speech/{voice_id}/stream/with-timestamps`, hands the MP3 bytes
 * to the player as they arrive, and resolves word timings once the stream
 * ends.
 *
 * Runs only in extension-origin contexts (player frame or background): the
 * API key must never reach a content script or the page.
 */
import type {
  KeyCheck,
  ProviderCapabilities,
  StyleCatalog,
  SynthesisRequest,
  SynthesisResult,
  TTSModel,
  TTSProvider,
  TimingMark,
  UsageInfo,
  Voice,
} from '../types.ts';
import {
  type ApiModel,
  type ApiSubscription,
  type CharAlignment,
  ELEVENLABS_HOST_PERMISSION,
  ElevenLabsError,
  type FetchLike,
  type TtsBody,
  concatAlignments,
  decodeBase64,
  fetchAllVoices,
  getJson,
  parseTimestampStream,
  postStreamWithTimestamps,
} from './api.ts';
import { type WordSegmenter, intlWordSegmenter, mapAlignment, marksForRequest, refineWithNormalized } from './alignment.ts';
import { MAX_TAG_PREFIX_CHARS, bundledTagCatalog, modelSupportsSpeed, tagPrefix, toModels, toVoice } from './catalog.ts';

/**
 * Eleven v4 Turbo: reads audio tags, bills half rate, and its first stream
 * chunk came back in about 150 ms in the spike (v4: about 850 ms).
 */
export const DEFAULT_MODEL_ID = 'eleven_v4_turbo';

/**
 * Smallest per-request limit among TTS models in `GET /v1/models` (eleven_v3,
 * 5,000), less room for a style tag in front of the chunk.
 */
const MAX_CHARS_PER_REQUEST = 5000 - MAX_TAG_PREFIX_CHARS;

const OUTPUT_FORMAT = 'mp3_44100_128';

export const ELEVENLABS_CAPABILITIES: ProviderCapabilities = {
  timing: 'char',
  streaming: true,
  maxCharsPerRequest: MAX_CHARS_PER_REQUEST,
  styleKind: 'tags',
  outputFormats: ['mp3', 'pcm', 'opus'],
  requiresHostPermission: [ELEVENLABS_HOST_PERMISSION],
};

export interface ElevenLabsOptions {
  /** Returns the stored key, or null when the user hasn't set one. */
  getApiKey: () => Promise<string | null>;
  fetch?: FetchLike;
  defaultModelId?: string;
  /** Word segmentation for timings. Defaults to Intl.Segmenter. */
  segmentWords?: WordSegmenter;
  now?: () => number;
}

export class MissingKeyError extends Error {
  constructor() {
    super('No ElevenLabs API key is set');
    this.name = 'MissingKeyError';
  }
}

export function createElevenLabsProvider(options: ElevenLabsOptions): TTSProvider {
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const defaultModel = options.defaultModelId ?? DEFAULT_MODEL_ID;
  const segment = options.segmentWords ?? intlWordSegmenter;
  const now = options.now ?? Date.now;
  let voices: Voice[] | null = null;
  let models: TTSModel[] | null = null;

  async function api() {
    const apiKey = await options.getApiKey();
    if (!apiKey) throw new MissingKeyError();
    return { apiKey, fetch: doFetch };
  }

  return {
    id: 'elevenlabs',
    displayName: 'ElevenLabs',
    capabilities: ELEVENLABS_CAPABILITIES,

    async validateKey(key: string): Promise<KeyCheck> {
      // /v1/user needs the user_read permission, which restricted keys lack,
      // so check against the voices list, which Lectern needs anyway.
      try {
        await getJson('/v2/voices?page_size=1', { apiKey: key, fetch: doFetch });
        return { ok: true };
      } catch (e) {
        if (e instanceof ElevenLabsError) {
          if (e.code === 'invalid_api_key') return { ok: false, message: 'ElevenLabs does not recognise this key.' };
          if (e.code === 'missing_permissions') {
            return { ok: false, message: 'This key cannot read voices. Give it the Voices (read) and Text to Speech permissions.' };
          }
          return { ok: false, message: e.message };
        }
        return { ok: false, message: `Could not reach ElevenLabs: ${(e as Error).message}` };
      }
    },

    async listVoices(opts?: { refresh?: boolean }): Promise<Voice[]> {
      if (!voices || opts?.refresh) voices = (await fetchAllVoices(await api())).map(toVoice);
      return voices;
    },

    async listModels(opts?: { refresh?: boolean }): Promise<TTSModel[]> {
      if (!models || opts?.refresh) models = toModels(await getJson<ApiModel[]>('/v1/models', await api()));
      return models;
    },

    async listStyles(_voiceId: string): Promise<StyleCatalog> {
      // Audio tags depend on the model, not the voice, and no endpoint lists them.
      return bundledTagCatalog(now());
    },

    async synthesize(req: SynthesisRequest): Promise<SynthesisResult> {
      const modelId = req.modelId ?? defaultModel;
      const prefix = tagPrefix(modelId, req.style);
      const sent = prefix + req.text;
      const body: TtsBody = { text: sent, model_id: modelId };
      if (req.speed != null && req.speed !== 1 && modelSupportsSpeed(modelId)) {
        body.voice_settings = { speed: req.speed };
      }
      const res = await postStreamWithTimestamps({
        ...(await api()),
        voiceId: req.voiceId,
        body,
        outputFormat: OUTPUT_FORMAT,
        signal: req.signal,
      });
      return streamResult(res, sent, prefix.length, segment);
    },

    async getUsage(): Promise<UsageInfo | null> {
      try {
        const sub = await getJson<ApiSubscription>('/v1/user/subscription', await api());
        const usage: UsageInfo = { used: sub.character_count, limit: sub.character_limit, unit: 'credits' };
        if (sub.next_character_count_reset_unix) usage.resetsAt = sub.next_character_count_reset_unix * 1000;
        return usage;
      } catch (e) {
        // Restricted keys without user_read get 401 missing_permissions.
        if (e instanceof ElevenLabsError && e.code === 'missing_permissions') return null;
        throw e;
      }
    },
  };
}

/**
 * Reads the whole response eagerly so `timings` settles even if nobody
 * consumes `audio`. Audio chunks queue in the stream until the player reads
 * them; a chunk is one to a few sentences, so the queue stays small.
 */
function streamResult(
  res: Response,
  sent: string,
  prefixLength: number,
  segment: WordSegmenter,
): SynthesisResult {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const audio = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      cancelled = true;
    },
  });

  const timings = (async (): Promise<TimingMark[] | null> => {
    const parts: Array<CharAlignment | null> = [];
    const normalizedParts: Array<CharAlignment | null> = [];
    try {
      for await (const chunk of parseTimestampStream(res.body!)) {
        if (chunk.audio_base64 && !cancelled) controller.enqueue(decodeBase64(chunk.audio_base64));
        parts.push(chunk.alignment);
        normalizedParts.push(chunk.normalized_alignment);
      }
      if (!cancelled) controller.close();
    } catch (e) {
      if (!cancelled) controller.error(e);
      throw e;
    }
    const alignment = concatAlignments(parts);
    if (!alignment) return null;
    let words = mapAlignment(sent, alignment, segment).words;
    const normalized = concatAlignments(normalizedParts);
    if (normalized) words = refineWithNormalized(sent, words, normalized, segment);
    return marksForRequest(words, prefixLength);
  })();
  // The caller may never await timings (e.g. word highlight is off and the
  // chunk was skipped). Don't let a rejection go unhandled.
  timings.catch(() => {});

  return { audio, mimeType: 'audio/mpeg', timings };
}
