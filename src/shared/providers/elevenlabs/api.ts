/**
 * ElevenLabs REST shapes and transport helpers. The adapter and the live
 * spike script (scripts/spike/elevenlabs.ts) share these.
 *
 * The key goes in the `xi-api-key` header only. Error messages built here
 * carry the HTTP status and ElevenLabs' `detail.status`, never request
 * headers, so they are safe to show or log.
 */

export const ELEVENLABS_API_BASE = 'https://api.elevenlabs.io';
export const ELEVENLABS_HOST_PERMISSION = 'https://api.elevenlabs.io/*';

/** One `alignment` or `normalized_alignment` object. */
export interface CharAlignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

/** One JSON object from `/stream/with-timestamps`, or the whole non-stream body. */
export interface TimestampChunk {
  audio_base64: string;
  alignment: CharAlignment | null;
  normalized_alignment: CharAlignment | null;
}

export interface ApiVoiceV2 {
  voice_id: string;
  name: string;
  category: string;
  description?: string | null;
  labels?: Record<string, string> | null;
  preview_url?: string | null;
  high_quality_base_model_ids?: string[] | null;
  verified_languages?: Array<{
    language: string;
    model_id?: string | null;
    accent?: string | null;
    locale?: string | null;
    preview_url?: string | null;
  }> | null;
  is_owner?: boolean | null;
}

export interface ApiVoicesPage {
  voices: ApiVoiceV2[];
  has_more: boolean;
  total_count: number;
  next_page_token: string | null;
}

export interface ApiModel {
  model_id: string;
  name: string;
  description?: string;
  can_do_text_to_speech: boolean;
  can_use_style: boolean;
  can_use_speaker_boost: boolean;
  maximum_text_length_per_request: number;
  languages: Array<{ language_id: string; name: string }>;
  model_rates?: { character_cost_multiplier: number; cost_discount_multiplier: number } | null;
}

export interface ApiSubscription {
  tier: string;
  character_count: number;
  character_limit: number;
  next_character_count_reset_unix?: number | null;
}

export class ElevenLabsError extends Error {
  readonly status: number;
  /** ElevenLabs' `detail.status`, e.g. `missing_permissions`. */
  readonly code: string | undefined;

  // Plain fields, not parameter properties: Node's type stripping, which runs
  // the spike script, rejects parameter properties.
  constructor(status: number, code: string | undefined, message: string) {
    super(message);
    this.name = 'ElevenLabsError';
    this.status = status;
    this.code = code;
  }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiOptions {
  apiKey: string;
  fetch?: FetchLike;
  baseUrl?: string;
}

function headers(apiKey: string, json = false): Record<string, string> {
  return json
    ? { 'xi-api-key': apiKey, 'content-type': 'application/json' }
    : { 'xi-api-key': apiKey };
}

/** Turns a non-2xx response into an ElevenLabsError without echoing the request. */
export async function toError(res: Response): Promise<ElevenLabsError> {
  let code: string | undefined;
  let detail = '';
  try {
    const body = (await res.json()) as { detail?: unknown };
    if (body.detail && typeof body.detail === 'object' && !Array.isArray(body.detail)) {
      const d = body.detail as { status?: unknown; message?: unknown };
      if (typeof d.status === 'string') code = d.status;
      if (typeof d.message === 'string') detail = d.message;
    } else if (typeof body.detail === 'string') {
      detail = body.detail;
    }
  } catch {
    // Not JSON. Status alone will do.
  }
  const msg = `ElevenLabs HTTP ${res.status}${code ? ` (${code})` : ''}${detail ? `: ${detail}` : ''}`;
  return new ElevenLabsError(res.status, code, msg);
}

export async function getJson<T>(path: string, opts: ApiOptions, signal?: AbortSignal): Promise<T> {
  const doFetch = opts.fetch ?? fetch;
  const res = await doFetch(`${opts.baseUrl ?? ELEVENLABS_API_BASE}${path}`, {
    headers: headers(opts.apiKey),
    signal,
  });
  if (!res.ok) throw await toError(res);
  return (await res.json()) as T;
}

/** All pages of `GET /v2/voices`. */
export async function fetchAllVoices(
  opts: ApiOptions,
  { pageSize = 100, maxPages = 20 }: { pageSize?: number; maxPages?: number } = {},
): Promise<ApiVoiceV2[]> {
  const voices: ApiVoiceV2[] = [];
  let token: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const qs = new URLSearchParams({ page_size: String(pageSize) });
    if (token) qs.set('next_page_token', token);
    const body: ApiVoicesPage = await getJson<ApiVoicesPage>(`/v2/voices?${qs}`, opts);
    voices.push(...body.voices);
    if (!body.has_more || !body.next_page_token) return voices;
    token = body.next_page_token;
  }
  return voices;
}

export interface TtsBody {
  text: string;
  model_id: string;
  voice_settings?: Record<string, number | boolean>;
  apply_text_normalization?: 'auto' | 'on' | 'off';
  language_code?: string;
  previous_text?: string;
  next_text?: string;
}

export interface TtsCall extends ApiOptions {
  voiceId: string;
  body: TtsBody;
  /** e.g. `mp3_44100_128` (the default). */
  outputFormat?: string;
  signal?: AbortSignal;
}

function ttsUrl(call: TtsCall, stream: boolean): string {
  const base = call.baseUrl ?? ELEVENLABS_API_BASE;
  const path = stream ? 'stream/with-timestamps' : 'with-timestamps';
  const qs = new URLSearchParams({ output_format: call.outputFormat ?? 'mp3_44100_128' });
  return `${base}/v1/text-to-speech/${encodeURIComponent(call.voiceId)}/${path}?${qs}`;
}

/** `POST .../stream/with-timestamps`. Returns the raw response; parse it with `parseTimestampStream`. */
export async function postStreamWithTimestamps(call: TtsCall): Promise<Response> {
  const res = await (call.fetch ?? fetch)(ttsUrl(call, true), {
    method: 'POST',
    headers: headers(call.apiKey, true),
    body: JSON.stringify(call.body),
    signal: call.signal,
  });
  if (!res.ok) throw await toError(res);
  return res;
}

/** `POST .../with-timestamps` (not streamed). One JSON object. */
export async function postWithTimestamps(call: TtsCall): Promise<{ res: Response; chunk: TimestampChunk }> {
  const res = await (call.fetch ?? fetch)(ttsUrl(call, false), {
    method: 'POST',
    headers: headers(call.apiKey, true),
    body: JSON.stringify(call.body),
    signal: call.signal,
  });
  if (!res.ok) throw await toError(res);
  return { res, chunk: (await res.clone().json()) as TimestampChunk };
}

/**
 * Splits the `/stream/with-timestamps` body into JSON objects. ElevenLabs
 * sends one object per line, but this scans brace depth instead of splitting
 * on newlines, so it also copes with objects that span network reads or
 * arrive with other separators.
 */
export async function* parseTimestampStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<TimestampChunk> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  let scanFrom = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      for (let i = scanFrom; i < buf.length; i++) {
        const c = buf[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (c === '\\') escaped = true;
          else if (c === '"') inString = false;
          continue;
        }
        if (c === '"') inString = true;
        else if (c === '{') {
          if (depth === 0) start = i;
          depth++;
        } else if (c === '}') {
          depth--;
          if (depth === 0 && start >= 0) {
            yield JSON.parse(buf.slice(start, i + 1)) as TimestampChunk;
            buf = buf.slice(i + 1);
            i = -1;
            start = -1;
          }
        }
      }
      scanFrom = buf.length;
      if (depth === 0) {
        // Only separators left over.
        buf = '';
        scanFrom = 0;
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (depth !== 0) throw new Error('ElevenLabs stream ended inside a JSON object');
}

/** Joins per-chunk alignments into one. Times in each chunk are already absolute. */
export function concatAlignments(parts: Array<CharAlignment | null | undefined>): CharAlignment | null {
  const out: CharAlignment = {
    characters: [],
    character_start_times_seconds: [],
    character_end_times_seconds: [],
  };
  let any = false;
  for (const p of parts) {
    if (!p) continue;
    any = true;
    out.characters.push(...p.characters);
    out.character_start_times_seconds.push(...p.character_start_times_seconds);
    out.character_end_times_seconds.push(...p.character_end_times_seconds);
  }
  return any ? out : null;
}

export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
