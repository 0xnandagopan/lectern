# Lectern — Roadmap

> Draft v0.2 · 2026-12-08 · No calendar dates. Each milestone ends with an exit check.
>
> v0.3: cost/usage display moved out of M1/M2 into a post-v1 milestone.
>
> v0.2: reflects the decisions in [product-spec.md §12](product-spec.md#12-decisions-resolved-2026-12-08). OpenAI moved to Later because of its TTS deprecation. Reading queue dropped.

## Overview

| Milestone | Theme | Outcome |
|-----------|-------|---------|
| **M0** | Spike / de-risk | Proves the riskiest assumptions on both browsers with the free voice |
| **M1** | MVP | Owner uses Lectern daily with ElevenLabs and sentence follow-along (word highlight opt-in) |
| **M2** | More voices and polish | Gemini + Cartesia with their own style catalogs, estimated sync, cache and resume |
| **M3** | Publish | Chrome Web Store + AMO listings, privacy policy, onboarding |
| **M4** | Cost and usage (post-v1) | Estimates, refreshable rates, remaining quota, usage meter. Starts only after the core utility has been delivered |
| **Later** | Exploratory | Forced alignment, OpenAI Realtime, Azure, export, PDF, hosted tier |

**MVP cut line:** M0 + M1 = v1.0 for personal use. M3 is required before any public listing. M2 can ship before or after M3.

## M0 — Spike: prove the hard parts

**Scope**
- WXT scaffold that produces Chrome and Firefox builds. Toolbar click injects the content script.
- Readability extraction → TextMap → sentence and word segmentation on 5 sample articles (headings read, captions toggle, alt text excluded).
- Web Speech playback with sentence highlighting via the CSS Custom Highlight API.
- A throwaway ElevenLabs call with timestamps, highlighting words for a single paragraph. Also call `GET /v2/voices` and `GET /v1/user/subscription`.

**Questions it must answer** (record the answers in a new `references/spike-findings.md`)
1. Does the **extension-origin player frame** play audio on both browsers? Is a click inside the frame required by the autoplay policy?
2. Does `CSS.highlights` work when called from the **content-script world** in Firefox and Chrome? Or do we need the overlay fallback?
3. Do provider `fetch` calls work from the player frame (host permissions, CORS)? Is IndexedDB in the frame affected by storage partitioning?
4. How does ElevenLabs character alignment map back to source text for numbers, abbreviations and smart quotes?
5. How reliable are Web Speech `boundary` events on the default voices (Linux, macOS, Windows × Chrome, Firefox)?
6. What do the voice and style catalogs actually return for ElevenLabs, Gemini and Cartesia? Which parts must be `bundled` (see the [tts-providers.md §7](tts-providers.md#7-things-to-verify-in-the-m0-spike) checklist)?

**Exit check:** A paragraph reads aloud on both browsers with a moving sentence highlight. Each of the six questions has a written answer and, where needed, a chosen fallback.

## M1 — MVP (v1.0, personal)

**Scope**
- Full text pipeline: extraction with confidence, selection / "Read from here", what-gets-read rules, chunking rules.
- Playback engine: streaming, 2-chunk prefetch, abort on skip, speed 0.75–2.5×.
- Providers: **ElevenLabs** (timed) and **Web Speech** (free).
- **Provider-curated voices and styles:** a `listVoices` / `listStyles` catalog for ElevenLabs (voices via API, labels as filters, audio tags from a bundled catalog). Catalogs are cached, with a **Refresh** button.
- Sync: sentence highlight on by default. **Word highlight off by default** with the `Aa` toggle. Scroll follower with user override. Click-to-seek.
- Mini-player: controls, progress, time remaining, voice/style menu, collapse, light/dark.
- Options page: API key entry and validation, test voice, defaults, highlight colours, read-captions toggle.
- Keyboard commands and context menu.
- Error states from [product-spec.md §7.4](product-spec.md#74-error-states).
- Extraction corpus (50 fixtures) and unit tests for TextMap and segmentation.

**Exit check:**
- The owner listens to 10 real long-form articles across at least 5 sites in both browsers, with no blocking bugs.
- NFR-1, 2, 3 and 5 are met.

## M2 — More voices and polish (v1.1)

**Scope**
- Providers: **Gemini TTS** (voices via API, free-form direction with Google's examples as suggestions) and **Cartesia** (voices via API, emotion enum).
- **Estimated sync** for Gemini (RMS-envelope pause anchoring + weighted word distribution), with a test harness against ElevenLabs ground truth. This only matters when the user has turned word highlight on.
- Audio cache (IndexedDB, **200 MB LRU, 30-day expiry**) and resume position per URL.
- Pronunciation dictionary.
- Sleep timer and "stop at end of section".

**Exit check:**
- Estimated sync's mean word offset is ≤ 1 word on the test set.
- Re-listening to a cached article makes no provider calls.
- Switching provider, voice or style mid-article works, and the per-provider selection is remembered.

## M3 — Publish (v1.0 public)

**Scope**
- Privacy policy page, and store data disclosures (page text is sent to the third-party TTS the user chose, keys are stored locally).
- Onboarding flow: welcome tab, demo paragraph, optional key setup.
- Store assets: icons, screenshots, short demo video, description.
- Chrome Web Store submission and AMO submission (`web-ext lint` clean, source upload if a bundler is used).
- Basic help page and FAQ (getting API keys, troubleshooting extraction).

**Exit check:** Live on both stores and installable by a fresh user, who reaches first audio in under 2 minutes using only the free voice.

## M4 — Cost and usage (post-v1)

Deferred on 2026-12-08: no price or usage information is shown in M0, M1 or M2. Picked up after the core utility has been delivered. Design: [tts-providers.md §5](tts-providers.md#5-pricing-sources-and-refresh).

**Scope**
- `RateService`: bundled, user-editable rate table, plus **Refresh prices** (remote `rates.json`, then official pricing APIs where they exist), with source and date shown.
- Pre-play estimate and a per-article warning threshold.
- Remaining quota from usage APIs (ElevenLabs `user/subscription`).
- Usage meter (characters and estimated spend per provider per month).
- Create and host the first public `rates.json`.
- Update store disclosures (prices fetched from the rates host).

**Exit check:** Estimates are within ±10% of the provider's billed usage on 10 real articles.

## Later / exploratory

| Idea | Notes |
|------|-------|
| Forced alignment for untimed providers | WASM aligner locally, or hosted STT with word timestamps. Exact sync for Gemini |
| OpenAI via the Realtime API | `gpt-realtime-2.1-mini`. The Speech API models (`gpt-4o-mini-tts` etc.) shut down 2027-01-06 |
| Azure AI Speech | Per-voice `StyleList` via API, word boundaries, and a public Retail Prices API. Best fit for "fetch styles" and "fetch prices" |
| Google Cloud TTS | Cloud Billing Catalog API for prices. Heavier auth |
| AssemblyAI TTS-1 | Revisit once it supports speed and style controls |
| Audio export | MP3 with chapter markers per heading |
| PDF support | pdf.js text layer → TextMap |
| Firefox Android | Mini-player layout for small screens |
| Hosted tier | Managed keys, sync, billing. Only if there's demand beyond power users |

**Dropped:** multi-article reading queue / "listen later" (decided 2026-12-08).

## Open questions

Resolved questions are in [product-spec.md §12](product-spec.md#12-decisions-resolved-2026-12-08). Still open:

| # | Question | Leaning | Decide by |
|---|----------|---------|-----------|
| 1 | Engine in the player frame or the background? | Player frame, background as fallback | End of M0 |
| 2 | `HTMLAudioElement` chaining or WebAudio scheduling for gapless playback? | Audio element first | End of M0 |
| 3 | Click-to-seek: plain click or Alt+click? | Plain click on non-interactive text, Alt+click as an option | M1 dogfooding |
| 4 | Where to host `rates.json`, and should CI update it automatically? | GitHub repo raw URL, updated by hand at first | M4 |
| 5 | OpenAI Realtime adapter: worth it post-v1? | Only if Gemini/ElevenLabs leave a quality gap | Post-M2 |
| 6 | Ship suggested directions for free-form providers (Gemini)? | Yes, from Google's documented examples, clearly labelled | M2 |
