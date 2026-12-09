/**
 * Provider adapter contract. Mirrors references/tts-providers.md §6; keep the
 * two in sync. Additions found in the M0 ElevenLabs spike are marked "M0
 * spike" and are written up in the same section of the doc.
 */

export type TimingGranularity = 'char' | 'word' | 'none';
export type CatalogSource = 'api' | 'bundled' | 'freeform';
export type StyleKind = 'enum' | 'freeform' | 'tags' | 'none';
export type OutputFormat = 'mp3' | 'pcm' | 'opus' | 'wav';

export interface ProviderCapabilities {
  timing: TimingGranularity;
  streaming: boolean;
  /** The chunker respects this. With several models, the smallest limit. */
  maxCharsPerRequest: number;
  styleKind: StyleKind;
  outputFormats: OutputFormat[];
  /** Match patterns, e.g. `['https://api.elevenlabs.io/*']`. */
  requiresHostPermission: string[];
}

export interface Voice {
  id: string;
  /** The provider's own name. */
  name: string;
  /** BCP-47. */
  language: string;
  /** The provider's own description or descriptor. */
  description?: string;
  /** The provider's labels, shown as filters. */
  labels?: Record<string, string>;
  previewUrl?: string;
}

/**
 * M0 spike: a synthesis model the user can pick. ElevenLabs models differ in
 * cost (Flash and Turbo bill half), request limit, voice settings and tag
 * support, so the choice can't stay hidden inside the adapter.
 */
export interface TTSModel {
  id: string;
  /** The provider's own name. */
  name: string;
  description?: string;
  maxCharsPerRequest: number;
  /** Credits or chars billed per input character, when the provider says. */
  costMultiplier?: number;
  /** Whether this model reads the provider's style tags or direction. */
  supportsStyles: boolean;
  /** Whether the provider's native speed setting works with this model. */
  supportsSpeed: boolean;
  /** Language codes the model supports, as the provider spells them. */
  languages: string[];
}

export interface StyleOption {
  /** The value sent to the provider. */
  id: string;
  /** The provider's own name, shown verbatim. */
  name: string;
  description?: string;
}

export interface StyleCatalog {
  source: CatalogSource;
  /** Empty for 'none'. Suggestions for 'freeform'. */
  options: StyleOption[];
  fetchedAt: number;
  /** For bundled catalogs. */
  docsUrl?: string;
  /**
   * M0 spike: model ids that honour these styles. Absent means every model.
   * ElevenLabs audio tags only work on v3 and v4; older models speak them.
   */
  appliesToModels?: string[];
}

export interface StyleSelection {
  /** For enum and tags. */
  optionId?: string;
  /** For freeform providers, and for open-ended tags. */
  freeform?: string;
}

export interface SynthesisRequest {
  /** One chunk, 1..n sentences. */
  text: string;
  voiceId: string;
  /** M0 spike: a `TTSModel.id`. Absent means the adapter's default. */
  modelId?: string;
  style: StyleSelection;
  /** Native speed if the model supports it, else the player's playbackRate. */
  speed?: number;
  /** Aborted on skip, stop or voice change. */
  signal: AbortSignal;
}

/** Offsets into `SynthesisRequest.text`. */
export interface TimingMark {
  /** Char offsets [start, end), in UTF-16 code units. */
  start: number;
  end: number;
  /** Seconds from the start of the chunk's audio. */
  t0: number;
  t1: number;
}

export interface SynthesisResult {
  audio: ReadableStream<Uint8Array> | Blob;
  mimeType: string;
  /** null means the sync engine estimates. */
  timings: Promise<TimingMark[] | null>;
}

export interface UsageInfo {
  used: number;
  limit: number | null;
  unit: 'chars' | 'credits';
  resetsAt?: number;
}

/**
 * One price row. Post-v1 (M4); the doc names the type without defining it,
 * so this is the smallest shape `RateService` (tts-providers.md §5) needs.
 */
export interface RateEntry {
  providerId: string;
  modelId: string;
  unit: 'chars' | 'credits' | 'tokens';
  usdPerThousand: number;
  source: 'official' | 'lectern' | 'bundled' | 'user';
  asOf: string;
}

export interface KeyCheck {
  ok: boolean;
  message?: string;
}

export interface TTSProvider {
  id: 'elevenlabs' | 'gemini' | 'cartesia' | 'webspeech' | (string & {});
  displayName: string;
  capabilities: ProviderCapabilities;
  validateKey(key: string): Promise<KeyCheck>;
  listVoices(opts?: { refresh?: boolean }): Promise<Voice[]>;
  /** M0 spike: providers with one model leave this out. */
  listModels?(opts?: { refresh?: boolean }): Promise<TTSModel[]>;
  listStyles(voiceId: string, opts?: { refresh?: boolean }): Promise<StyleCatalog>;
  synthesize(req: SynthesisRequest): Promise<SynthesisResult>;
  /** Post-v1 (M4). ElevenLabs: /v1/user/subscription. */
  getUsage?(): Promise<UsageInfo | null>;
  /** Post-v1 (M4). Azure and Google Cloud only. */
  fetchOfficialRates?(): Promise<RateEntry[] | null>;
}
