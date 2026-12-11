# Lectern — TTS Provider Research

> Draft v0.2 · Researched 2026-12-08 · **Prices, model IDs and limits change often. Re-check every row marked ⚠︎ against the provider's live docs before building.**
>
> v0.2: styles are now curated per provider (§4), pricing refresh research added (§5), OpenAI deprecation noted, ElevenLabs v4 pricing confirmed.

## 1. What Lectern needs from a provider

Ranked by importance:

1. **Expressive, natural delivery** on long-form prose, including paragraph pauses, sensible emphasis and stable tone over 20+ minutes.
2. **Timing data** (word or character timestamps) for word-level follow-along. Providers without it can still work through estimated timing (see [architecture.md §5](architecture.md#5-sync-engine-word-level-follow-along)).
3. **Streaming / low time-to-first-byte**, so playback starts within about 1.5 s.
4. **Style control** that the provider itself defines. Lectern shows each provider's own voices and styles under the provider's names (see §4).
5. **Simple key-based auth** callable from an extension context, with no OAuth or service-account JSON.
6. **Reasonable cost** for 5–10k-word articles, ideally with a usage or quota endpoint so Lectern can show real remaining balance.

## 2. Comparison

| Provider | Models (as of research) | Expressiveness / style control | Timing data | Streaming | Auth from extension | Approx. price ⚠︎ | Fit for Lectern |
|----------|------------------------|-------------------------------|-------------|-----------|---------------------|-------------------|-----------------|
| **ElevenLabs** | `eleven_v4`, `eleven_v4_turbo`, `eleven_v3`, `eleven_multilingual_v2`, `eleven_flash_v2_5` (confirmed by `GET /v1/models` in M0) | Very high. Large voice library with labels, voice settings (stability and similarity; style and speed work on v2/v3 but not v4), and audio tags on v3/v4 | **Character-level** alignment via `/v1/text-to-speech/{voice_id}/stream/with-timestamps` | Yes (HTTP chunked + WebSocket) | `xi-api-key` header | **$0.08/1k chars** (v4, v3, Multilingual v2) · **$0.04/1k** (v4 Turbo, Flash) | **★ Default premium.** Best mix of quality and precise sync |
| **Google Gemini TTS** | `gemini-3.8-flash-tts`, `gemini-3.8-flash-lite-tts` (docs, M0). Older: `gemini-3.1-flash-tts-preview`, `gemini-2.5-pro-preview-tts` | **Highest steerability.** Natural-language direction. Newer models take per-turn `speech_metadata` styling. 30 core prebuilt voices plus an extended voice library | **None.** The response is audio only. A community feature request for timestamps is open | Yes | Gemini API key (`x-goog-api-key`) | Token-based. Roughly cents per article ⚠︎ | **★ "Most expressive" option.** Needs estimated sync |
| **OpenAI** | `gpt-4o-mini-tts` (**deprecated, shuts down 2027-01-06**). Replacement is `gpt-realtime-2.1-mini` via the **Realtime API** (WebSocket/WebRTC, not `/v1/audio/speech`) | High. `instructions` (Speech API) or session prompt (Realtime) | **None** | Yes | Bearer key. Realtime needs a WebSocket session | gpt-4o-mini-tts ≈ $0.015/min. Realtime pricing ⚠︎ | **Deferred.** Only build against the Realtime API, post-v1 |
| **Cartesia** | `sonic-3.6` (default), `sonic-3.5`, `sonic-3`, `sonic-latest` (docs, M0) | High. Emotion enum (Neutral, Happy, Excited, Calm, Serene, Curious, Sympathetic, …) and speed controls | **Word-level** (`add_timestamps`), optional phoneme timestamps | Yes (WebSocket + SSE), very low latency | `Authorization: Bearer` key + `Cartesia-Version: 2026-08-14` (docs, M0). Browsers are meant to use short-lived access tokens | Credits ≈ 1 credit/char. Plans from $5/100k to $299/8M credits | Strong alternative to ElevenLabs for precise sync |
| **Google Cloud TTS** | Chirp 3 HD, Neural2/WaveNet, Gemini-TTS via Cloud | Medium–high | SSML `<mark>` **timepoints** on SSML-capable voices. Chirp 3 HD SSML support is limited ⚠︎ | Yes | API key possible, but service accounts are typical | Per-char, tiered by voice type ⚠︎ | Later. Heavier setup |
| **Azure AI Speech** (now "Speech in Foundry Tools") | Neural / HD neural voices | Medium–high. **Per-voice `StyleList`** (e.g. `narration-professional`, `cheerful`, `calm`) via SSML `mstts:express-as` | **Word boundary events** via the Speech SDK | Yes | Key + region | ~$15/1M chars (neural), ~$22/1M (HD) | Later. Best "fetchable styles" story |
| **AssemblyAI** | `AssemblyAI-TTS-1` (GA late Oct 2026) | Built for **voice agents** on phone calls. At launch: no speed control, SSML, pronunciation dictionaries or emotion tags (third-party report) | Unknown ⚠︎ | Yes (~90 ms claimed, ~159 ms measured by a third party) | API key | $15/1M chars | Low priority. Tuned for conversation, not narration |
| **Web Speech API** (browser built-in) | OS/browser voices | Low (robotic), but free and offline | `boundary` events (word) on most local voices. Unreliable on some network voices ⚠︎ | N/A (local) | None | Free | **★ Free fallback / onboarding** |

## 3. Recommendation

| Tier in Lectern UI | Provider(s) | Sync quality | Milestone |
|--------------------|-------------|--------------|-----------|
| **Free** | Web Speech API | Word (via `boundary` events) where available, otherwise estimated | M0 |
| **Premium · precise follow-along** | ElevenLabs (default), Cartesia | Exact word/char timestamps | M1 (ElevenLabs), M2 (Cartesia) |
| **Premium · most expressive** | Gemini TTS | Estimated word timing. Exact sentence timing | M2 |
| **Later** | OpenAI (Realtime API), Azure, Google Cloud TTS, AssemblyAI | Varies | Post-v1 |

Reasoning:
- ElevenLabs is the only top-tier-quality provider with **mature character-level alignment** on a streaming endpoint. That directly serves the "follow along like a teacher" goal.
- Gemini TTS is the best at *taking direction*. The missing timestamps are a sync problem, not a quality problem. Because Lectern synthesizes one to a few sentences per request, sentence-level sync is always exact. Sentence highlighting is the default (word highlight is opt-in), so that's what readers see out of the box.
- OpenAI's Speech API models shut down on **2027-01-06**, about a month after this research. An adapter for `/v1/audio/speech` would be dead on arrival. Revisit OpenAI only through the Realtime API, which is a different and more complex session-based workflow.
- AssemblyAI was mentioned as an inspiration, but its TTS only launched in Oct 2026 and targets voice agents. List it, but don't lead with it.

## 4. Voice styles: curated per provider

**Decision (2026-12-08):** Lectern does **not** define its own cross-provider presets. When the user picks a provider, Lectern fetches (or loads) **that provider's own voices and styles** and lists them **under the provider's own names**. Each adapter exposes a style catalog, and the catalog's `source` says how it was obtained:

| Provider | Voices: where from | Styles: what the provider offers | Catalog `source` | Shown to the user as |
|----------|-------------------|----------------------------------|------------------|----------------------|
| **ElevenLabs** | `GET /v2/voices` (search, filter, paginate). Returns name, description and labels (accent, age, gender, use case) | Audio tags on v3/v4 (e.g. `[whispers]`, `[excited]`) and voice settings. No endpoint lists tags, and the set is open: any short bracketed cue works. Models come from `GET /v1/models` (M0) | Voices and models: `api`. Tags: `bundled` suggestions from ElevenLabs docs, plus free text | Voice list filterable by the provider's labels (e.g. *narrative & story*). Optional tag picker |
| **Gemini TTS** | `GET /v1beta/voices` with filters (`language_code`, `gender`, `persona`, `type`, `page_token`, …). 30 prebuilt voices, each with a one-word descriptor (e.g. *Bright*, *Firm*, *Informative*) in the docs. Docs only, not verified live (M0) | Free-form natural-language direction in `annotations[{type: 'speech_metadata', style}]`, plus inline `<laugh>`-style tags. There is no enumerated style list | Voices: `api`. Styles: `freeform` + Google's documented examples as suggestions | Voice list with Google's descriptor. A "Direction" text field pre-filled with Google's example styles |
| **Cartesia** | `GET /voices` (cursor pagination with `starting_after`) | `generation_config.emotion`, a fixed enum in the API schema: 6 primary values (`neutral`, `calm`, `angry`, `content`, `sad`, `scared`) and about 60 in all. English only, beta. Speed 0.6–1.5. Docs only, not verified live (M0) | Voices: `api`. Emotions: `bundled` from the API schema | Voice list plus an emotion dropdown using Cartesia's names |
| **Azure** (later) | `GET /tts/cognitiveservices/voices/list` | **`StyleList` per voice** (and `RolePlayList`) | `api` for both | Voice list, then that voice's own style list |
| **OpenAI** (later) | 13 built-in voices (`alloy`, `ash`, `ballad`, `cedar`, `coral`, `echo`, `fable`, `marin`, `nova`, `onyx`, `sage`, `shimmer`, `verse`). No list endpoint | Free-form instructions | `bundled` voices, `freeform` styles | Voice list plus a "Direction" text field |
| **Web Speech** | `speechSynthesis.getVoices()` | None. Only rate and pitch | `api` (local) | Voice list only |

Rules:
- Catalogs are cached in `storage.local` per provider with a `fetchedAt` timestamp. A **Refresh** button in options and in the player's voice menu re-fetches them, and they are refreshed automatically when older than 7 days.
- `bundled` catalogs live in `src/config/style-catalogs/<provider>.json`. Each is copied from the provider's docs with a source URL and date, so it's easy to update by hand.
- For `freeform` providers, the user's custom direction text is saved per provider, and is part of the cache key.
- The selected voice and style are remembered **per provider**, so switching providers doesn't lose either choice.

## 5. Pricing sources and refresh

> **Deferred (2026-12-08):** nothing in this section ships in M0–M2. It is the design for the post-v1 cost and usage milestone (M4 in [roadmap.md](roadmap.md)).

**Decision (2026-12-08):** Cost estimates use a **bundled, user-editable rate table**, plus a **"Refresh prices"** action that pulls newer rates from wherever they can be fetched.

### 5.1 Can prices be fetched from the provider?

| Provider | Official pricing API? | Usage / quota API? | Notes |
|----------|----------------------|--------------------|-------|
| ElevenLabs | **No** | **Partly.** `GET /v1/user/subscription` returns `character_count`, `character_limit`, `tier`, `next_character_count_reset_unix`, but needs the key's `user_read` permission. A restricted key gets 401 `missing_permissions` (M0). Every TTS response carries a `character-cost` header, readable from an extension page | v4/v3/v2 cost 1 credit/char via API. Turbo/Flash cost 0.5. The M0 key was billed 0.8× those rates per code point, tags included |
| Gemini (AI Studio key) | **No** | No (AI Studio dashboard only) ⚠︎ | Community datasets (e.g. `pydantic/genai-prices`) track Gemini token prices. TTS coverage unverified ⚠︎ |
| OpenAI | **No.** `/v1/models` lists models without prices. Community feature requests from 2025–2026 are still open | Usage API needs an admin key, which is not suitable for an extension | Deferred provider anyway |
| Cartesia | **No** public pricing endpoint found | `GET /balance` (`remaining_credits`), but only with an admin key (`sk_car_admin_…`), which an extension shouldn't hold. Docs only (M0) | About 1 credit per character |
| Azure | **Yes.** Public, no-auth Retail Prices API: `https://prices.azure.com/api/retail/prices` (filter by service/meter) | Via Azure Cost Management (needs auth). Not used | Later provider |
| Google Cloud TTS | **Yes.** Cloud Billing Catalog API `GET cloudbilling.googleapis.com/v1/services/{id}/skus` (and the v2beta Pricing API). Needs an API key with that API enabled | Not used | Later provider |

**Conclusion:** none of the v1 providers (ElevenLabs, Gemini, Cartesia) publish prices through an API. Live refresh is only possible directly for Azure and Google Cloud.

### 5.2 How "Refresh prices" works
1. **Official API, where one exists** (Azure, Google Cloud): fetched directly when that provider is enabled.
2. **Lectern-maintained `rates.json`**: a static, schema-validated JSON file in Lectern's public repository, updated by hand or by a scheduled CI job that checks provider pricing pages. It is fetched from a fixed URL (e.g. the GitHub raw URL). It is data only, never code, so it's allowed under MV3.
3. **Bundled table** shipped with the extension as the fallback.
4. **User overrides** always win, and are kept per model.

The options page shows each rate's **source and "as of" date** (e.g. *ElevenLabs v4 · $0.08/1k chars · Lectern rates · 2026-12-08*).

### 5.3 Real balance beats estimates
Where a usage API exists (ElevenLabs `user/subscription` today), the player shows **remaining quota** next to the estimate. For example: *"≈ 32k chars · 410k of 500k chars left this month"*. For subscription users this is more meaningful than a dollar figure.

## 6. `TTSProvider` adapter contract

Every provider is wrapped in the same interface so the player and sync engine are provider-agnostic. The code lives in `src/shared/providers/types.ts`; keep the two in sync.

The built-in voice ([local-voice.md](local-voice.md)) runs a model in a worker, so it has no host permission and returns WAV with `timings: null`. Which reading speeds each voice can play is not a capability: `SUPPORTED_SPEEDS` in `src/shared/player/speeds.ts` is the one list, and it records how each speed was checked.

M0 spike additions, marked `// M0` below: ElevenLabs models differ in cost (Flash and Turbo bill half), request limit (5,000 to 100,000 chars), speed support (none on v4) and tag support (v3 and v4 only), so the model is a user choice: `TTSModel`, `listModels?()` and `SynthesisRequest.modelId`. `StyleCatalog.appliesToModels` says which models honour the styles. `RateEntry` was named but not defined.

```ts
type TimingGranularity = 'char' | 'word' | 'none';
type CatalogSource = 'api' | 'bundled' | 'freeform';

interface ProviderCapabilities {
  timing: TimingGranularity;
  streaming: boolean;
  maxCharsPerRequest: number;        // chunker respects this
  styleKind: 'enum' | 'freeform' | 'tags' | 'none';
  outputFormats: Array<'mp3' | 'pcm' | 'opus' | 'wav'>;
  requiresHostPermission: string[];  // e.g. ['https://api.elevenlabs.io/*']
}

interface Voice {
  id: string;
  name: string;                      // provider's own name
  language: string;                  // BCP-47
  description?: string;              // provider's own description/descriptor
  labels?: Record<string, string>;   // provider's labels, shown as filters
  previewUrl?: string;
}

interface TTSModel {                 // M0
  id: string;
  name: string;                      // provider's own name
  description?: string;
  maxCharsPerRequest: number;
  costMultiplier?: number;           // billed units per input char, when the provider says
  supportsStyles: boolean;           // reads the provider's tags or direction
  supportsSpeed: boolean;            // native speed setting works
  languages: string[];
}

interface StyleOption {
  id: string;                        // value sent to the provider
  name: string;                      // provider's own name, shown verbatim
  description?: string;
}

interface StyleCatalog {
  source: CatalogSource;
  options: StyleOption[];            // empty for 'none'; suggestions for 'freeform'
  fetchedAt: number;
  docsUrl?: string;                  // for bundled catalogs
  appliesToModels?: string[];        // M0. Absent = every model
}

interface StyleSelection {
  optionId?: string;                 // for enum / tags
  freeform?: string;                 // for freeform providers and open-ended tags
}

interface SynthesisRequest {
  text: string;                      // one chunk (1..n sentences)
  voiceId: string;
  modelId?: string;                  // M0. A TTSModel.id; absent = adapter default
  style: StyleSelection;
  speed?: number;                    // native speed if supported; else player playbackRate
  signal: AbortSignal;               // cancel on skip/stop/voice change
}

interface TimingMark {               // offsets into SynthesisRequest.text
  start: number; end: number;        // char offsets [start, end)
  t0: number; t1: number;            // seconds from chunk audio start
}

interface SynthesisResult {
  audio: ReadableStream<Uint8Array> | Blob;
  mimeType: string;
  timings: Promise<TimingMark[] | null>;  // null => sync engine estimates
}

interface UsageInfo { used: number; limit: number | null; unit: 'chars' | 'credits'; resetsAt?: number; }

interface RateEntry {                // M4. Smallest shape RateService needs
  providerId: string; modelId: string;
  unit: 'chars' | 'credits' | 'tokens';
  usdPerThousand: number;
  source: 'official' | 'lectern' | 'bundled' | 'user';
  asOf: string;
}

interface TTSProvider {
  id: 'elevenlabs' | 'gemini' | 'cartesia' | 'webspeech' | string;
  displayName: string;
  capabilities: ProviderCapabilities;
  validateKey(key: string): Promise<{ ok: boolean; message?: string }>;
  listVoices(opts?: { refresh?: boolean }): Promise<Voice[]>;
  listModels?(opts?: { refresh?: boolean }): Promise<TTSModel[]>;  // M0. Single-model providers omit it
  listStyles(voiceId: string, opts?: { refresh?: boolean }): Promise<StyleCatalog>;
  synthesize(req: SynthesisRequest): Promise<SynthesisResult>;
  getUsage?(): Promise<UsageInfo | null>;              // post-v1 (M4). ElevenLabs: /v1/user/subscription
  fetchOfficialRates?(): Promise<RateEntry[] | null>;  // post-v1 (M4). Azure / Google Cloud only
}
```

Notes:
- Cost estimation is done by a separate `RateService` (bundled + remote `rates.json` + official APIs + user overrides). It isn't part of each adapter, because most providers have no pricing API.
- Web Speech is a special adapter. It doesn't produce an audio stream, it drives `speechSynthesis` directly. It implements a `PlaybackDriver`-compatible shim (see [architecture.md §4](architecture.md#4-audio-pipeline)).
- ElevenLabs returns character alignment. The adapter maps `alignment` (the input, one entry per code point) to source offsets, groups it into word `TimingMark`s with a pluggable word segmenter (Intl.Segmenter until the text pipeline's lands), and corrects words around expanded tokens with `normalized_alignment`. See [spike-findings.md](spike-findings.md#q4-elevenlabs-alignment-to-source-text).
- `TimingMark` offsets are UTF-16 code units, so they index JavaScript strings directly.
- API keys are read only in extension-origin contexts and never enter the content script or page.

## 7. Things to verify in the M0 spike

Answers are in [spike-findings.md](spike-findings.md).

- [x] ElevenLabs: exact v4 model IDs, per-request char limits per model, alignment field names, and `alignment` vs `normalized_alignment` mapping to source text. (Live, M0.)
- [x] ElevenLabs: is there an official list of audio tags (an endpoint or docs page) to build the bundled tag catalog from? No endpoint; a docs page and a blog list, and the set is open. (Docs, M0.)
- [x] Gemini: current TTS model IDs (3.8 Flash TTS vs 2.5), the `speech_metadata` request shape, the voices-list endpoint response (does it include descriptors?), output format (raw PCM?) and max input length. (Docs only, not verified live.)
- [x] Cartesia: current API version header, timestamp event shape, whether the emotion enum is exposed via the API, and whether there's a usage endpoint. (Docs only, not verified live.)
- [ ] Web Speech: `boundary` event reliability for the default voices on Chrome and Firefox (Linux, macOS, Windows).
- [ ] Each provider callable via `fetch` from the player frame / background with host permissions, with no CORS surprises. ElevenLabs: yes from a Chrome extension page, even with no host permissions (`Access-Control-Allow-Origin: *`, any request header). Firefox not tested.
- [ ] Whether `pydantic/genai-prices` (or similar) covers TTS models well enough to seed `rates.json` automatically.

## 8. Sources

- AssemblyAI TTS-1: [launch blog](https://assemblyai.com/blog/text-to-speech-api) · [MarkTechPost coverage](https://www.marktechpost.com/2026/10/29/assemblyai-tts-1-text-to-speech-api-voice-agents/)
- ElevenLabs:
  - [stream with timestamps](https://elevenlabs.io/docs/api-reference/text-to-speech/stream-with-timestamps.md)
  - [API pricing](https://elevenlabs.io/pricing/api) · [credits FAQ](https://elevenlabs.io/pricing)
  - [list voices v2](https://elevenlabs.io/docs/api-reference/voices/search)
  - [user subscription](https://elevenlabs.io/docs/api-reference/user/subscription/get)
- Gemini TTS:
  - [AI Studio speech generation](https://aistudio.google.com/docs/speech-generation) · [Gemini 3.8 Flash TTS](https://aistudio.google.com/docs/models/gemini-3.8-flash-tts)
  - [voices API](https://aistudio.google.com/api-reference/voices/get-voice) · [Firebase: prebuilt voices](https://firebase.google.com/docs/ai-logic/generate-speech)
  - [timestamps feature request](https://discuss.ai.google.dev/t/feature-request-word-character-timestamps-for-gemini-tts-output-caption-sync/186189)
- OpenAI:
  - [TTS guide + deprecation notice](https://developers.openai.com/api/docs/guides/text-to-speech) · [deprecations](https://developers.openai.com/api/docs/deprecations)
  - [built-in voices list](https://github.com/openai/skills/blob/main/skills/.curated/speech/references/audio-api.md)
  - [pricing-via-API feature request](https://community.openai.com/t/request-expose-model-pricing-and-context-limits-via-api-metadata/1369230)
- Cartesia:
  - [TTS WebSocket](https://docs.cartesia.ai/api-reference/tts/websocket) · [list voices](https://docs.cartesia.ai/api-reference/voices/list)
  - [pricing](https://www.cartesia.ai/pricing) · [emotion values (StackAI integration docs)](https://docs.stackai.com/integrations/catalog/cartesia)
- Azure:
  - [TTS REST (voices list)](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-text-to-speech) · [IVoiceJson.StyleList](https://learn.microsoft.com/en-us/javascript/api/microsoft-cognitiveservices-speech-sdk/ivoicejson?view=azure-node-latest)
  - [Retail Prices API](https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices)
- Google Cloud: [Cloud Billing Catalog API](https://docs.cloud.google.com/billing/v1/how-tos/catalog-api)
- Community pricing data: [pydantic/genai-prices](https://github.com/pydantic/genai-prices)
