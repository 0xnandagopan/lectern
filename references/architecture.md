# Lectern — Technical Architecture

> Draft v0.2 · 2026-12-08 · Companion to [product-spec.md](product-spec.md) and [tts-providers.md](tts-providers.md)

## 1. Stack

| Concern | Choice | Why |
|---------|--------|-----|
| Language | TypeScript (strict) | One typed codebase across contexts |
| Extension framework | **[WXT](https://wxt.dev)** | MV3-first, builds Chrome and Firefox from one source, normalises the `browser.*` API, has hot-reload dev mode |
| UI | Preact (or vanilla custom elements) inside Shadow DOM / extension frame | Tiny bundle. Isolated from page CSS |
| Extraction | `@mozilla/readability` | Battle-tested article extraction (the engine behind Firefox Reader View) |
| Segmentation | `Intl.Segmenter` (sentence + word), with abbreviation fix-ups | Native, locale-aware, no dependencies |
| Highlighting | **CSS Custom Highlight API** (`CSS.highlights`, `::highlight()`) | Highlights ranges without touching page DOM |
| Storage | `browser.storage.local` (settings, keys, resume points). IndexedDB (audio cache) | |
| Tests | Vitest (unit, happy-dom), Playwright (Chromium e2e), Puppeteer (Firefox e2e), `web-ext lint` (AMO) | Playwright's Firefox can't load extensions |

## 2. Components

```
┌──────────────────────── Web page tab ────────────────────────┐
│                                                              │
│  Page DOM (untouched text)                                   │
│     ▲ CSS.highlights (sentence / word)                       │
│     │                                                        │
│  ┌──┴───────────── Content script (isolated world) ───────┐  │
│  │ Extractor → TextMap → Segmenter → Highlighter          │  │
│  │ Scroll follower · Click-to-seek · Page-mutation watch  │  │
│  └──┬─────────────────────────────────────────────────────┘  │
│     │ postMessage over a MessageChannel (segments, events)   │
│  ┌──┴───── Player frame (extension origin iframe, ─────────┐ │
│  │          in a Shadow DOM host, bottom-right)            │ │
│  │ Mini-player UI · Playback engine · Timeline             │ │
│  │ Provider adapters (fetch) · Audio cache (IndexedDB)     │ │
│  └──┬──────────────────────────────────────────────────────┘ │
└─────┼────────────────────────────────────────────────────────┘
      │ runtime messaging (settings, commands)
┌─────┴──────────── Background ────────────────┐   ┌───────────────┐
│ Chrome: service worker · Firefox: event page │   │ Options page  │
│ Toolbar/command/context-menu handlers        │   │ keys, voices, │
│ Inject content script (activeTab+scripting)  │   │ voices/styles │
│ Settings broker · Onboarding                 │   └───────────────┘
└──────────────────────────────────────────────┘
```

### Why the engine lives in an extension-origin player frame

- **Page CSP can't block it.** A content script that plays `blob:` audio or `fetch`es provider APIs is exposed to the page's CSP (`media-src`, `connect-src`) in some browsers. An extension-origin frame is not.
- **Keys stay out of reach.** API keys are read inside the extension origin and never pass through the content script or the page.
- **Same design on both browsers.** It avoids the browser split: Chrome's background is a DOM-less service worker that needs an offscreen document for audio, while Firefox has no `offscreen` API but an event page with DOM. The frame is a normal page in both.
- **Native speed control.** `HTMLAudioElement` gives pitch-preserving `playbackRate` (`preservesPitch`) for free.

**Fallback, chosen in the M0 spike if needed:** run the engine in the background instead (Chrome offscreen document with `AUDIO_PLAYBACK` reason, Firefox event page) and keep only the UI in the frame. The engine interface is the same, only the host changes.

## 3. Text pipeline

### 3.1 Extraction
1. On invoke, clone the document (`document.cloneNode(true)`), and walk the live and cloned trees in parallel to build a `WeakMap<clonedNode, liveNode>`.
2. Run Readability on the clone with `serializer: el => el` so it returns the element tree, not an HTML string. Readability moves the clone's nodes into the article container, so each retained node maps back to its **live** node through the WeakMap.
3. Use Readability's `isProbablyReaderable()` plus the length of the result as a confidence score. Below the threshold, show the "select text and *Read from here*" prompt instead.
4. **Selection mode:** if the user has a selection, or invokes "Read from here" via the context menu, use the selection's common ancestor block. Reading starts at the selection start and continues to the end of the article.

### 3.2 TextMap: one string, exact offsets back to the DOM
- Walk the live text nodes under the retained elements, in document order, and skip:
  - Elements that aren't rendered (`display:none`, `visibility:hidden`, `aria-hidden="true"`)
  - `<pre>`, `<code>` blocks, `<table>` (announce or skip depending on settings)
  - Image alt text, which is **never read**. `<img>` contributes no text
  - `<figcaption>` (and other non-caption `<figure>` content), unless the **"Read figure captions"** setting is on (off by default)
  - Footnote markers (`sup > a[href^="#"]`), `<script>`/`<style>`
- Headings (`h1`–`h6`) **are read** and tagged as heading blocks, so the player can add a longer pause before them.
- Concatenate into a single `text` string, inserting `\n\n` between block elements (p, li, h1–h6, blockquote) to get paragraph boundaries.
- Store `segments: {node: Text, nodeOffset: number, textOffset: number, length: number}[]`.
- `rangeFor(start, end)` → binary search over segments → `new Range()` spanning the live text nodes. This is the single bridge between "what's spoken" and "what's highlighted".
- Store a **block index** too (heading, paragraph, quote, list item, caption), so pauses and the optional quote voice can treat headings and quotes differently.

### 3.3 Segmentation
- Sentences: `Intl.Segmenter(lang, {granularity: 'sentence'})`, using the page `lang` attribute or the detected language. Fix up false splits on common abbreviations (`e.g.`, `i.e.`, `Dr.`, `Mr.`, `U.S.`, `vs.`), initials, and decimals.
- Words: `Intl.Segmenter(lang, {granularity: 'word'})`, keeping `isWordLike` segments. These are the units that the word highlight and the estimation heuristic share.
- Every sentence and word is stored as `[start, end)` offsets into `TextMap.text`.

### 3.4 Chunking for synthesis
| Rule | Reason |
|------|--------|
| The first chunk is the first sentence only (or ≤ 200 chars) | Fastest time to first audio (NFR-1) |
| Later chunks are whole sentences, up to one paragraph, capped at `min(provider.maxCharsPerRequest, ~1,500)` | Keeps prosody natural across sentences while bounding latency |
| Chunks never cross a heading boundary | Lets the player add a pause at section starts |
| Untimed providers (Gemini) use 1–3-sentence chunks | Sentence timing stays exact, and estimation error is confined to a short span |
| Send neighbouring text as context where supported (e.g. ElevenLabs `previous_text`/`next_text` ⚠︎ verify) | Smoother prosody between chunks |
| The text sent equals the source substring. Pronunciation-dictionary substitutions keep an offset map | Timing offsets stay valid against TextMap |

## 4. Audio pipeline

- **Playback element:** one `HTMLAudioElement` per chunk (or a `MediaSource` with a `SourceBuffer` for streamed MP3 where supported), with `preservesPitch = true`.
- **Prefetch:** keep **N = 2** chunks ahead synthesized and decoded. On skip or seek, `AbortController.abort()` any in-flight requests that are no longer needed.
- **Seamless join:** start the next chunk's element on the `ended` event, or slightly before it by scheduling against `currentTime` near the end, to stay under 150 ms (NFR-2). If gaps are audible on some providers, switch to WebAudio (`AudioBufferSourceNode` scheduled on one `AudioContext` clock, time-stretch only at 1×). This is a spike decision.
- **Raw PCM providers** (per the docs, M0: Gemini streams 24 kHz 16-bit mono PCM and returns WAV for unary calls; Cartesia SSE and WebSocket return only raw PCM): wrap it in a WAV header in memory and treat it as a regular blob.
- **Speed:** use `audio.playbackRate`. Timings are in media time, so the sync engine reads `currentTime` and doesn't need to rescale.
- **Web Speech driver:** calls `speechSynthesis.speak()` per sentence, uses `boundary` events (`charIndex`, `charLength`) as word timings, and falls back to estimation if no events fire. Speed is set through `utterance.rate`, which engines clamp, so the browser voice offers fewer speeds ([spike findings](spike-findings.md#m1-reading-speed-per-voice)).
- **Autoplay policy ⚠︎:** the frame is created after a toolbar click, which may not count as a user gesture inside the frame. If playback is blocked, the first play requires one click on the mini-player's Play button. Later playback in the session is allowed. Verify in M0 on both browsers.

## 5. Sync engine: word-level follow-along

### 5.1 Timeline model
Each chunk produces a `ChunkTimeline`:
```ts
{ chunkId, textStart, textEnd,          // offsets into TextMap.text
  duration,                              // seconds (from decoded audio)
  marks: { start, end, t0, t1 }[],       // word-level, offsets relative to TextMap.text
  source: 'provider' | 'webspeech' | 'estimated' }
```
The player frame owns the clock. It does a binary search on `audio.currentTime` → current mark, and **posts only on change** (`{sentenceIdx, wordIdx}`) to the content script. That's about 3–5 messages a second at normal speech rate.

### 5.2 Timing sources, best first
1. **Provider timestamps.**
   - ElevenLabs gives character alignment: map `alignment` (the input text, one entry per code point) to source characters, group it into words using the shared word segmentation, then correct words around expanded numbers with `normalized_alignment`. See [spike-findings.md](spike-findings.md#q4-elevenlabs-alignment-to-source-text).
   - Cartesia gives word timestamps directly: match them to source words with a greedy, normalised-token match.
2. **Web Speech `boundary` events.**
3. **Estimation**, for untimed providers:
   - Decode the chunk and compute an RMS envelope (~10 ms frames).
   - Detect **leading/trailing silence** and **internal pauses** (≥ 150 ms below threshold).
   - Anchor sentence boundaries and strong punctuation (`. ? ! ; :`) to the longest detected pauses, in order.
   - Within each anchored span, distribute time across words proportionally to a weight: `syllableEstimate(word) + punctuationPause(word)`.
   - Expected result: the sentence is always right and the word is usually within ±1 (NFR-4).
4. **Later, forced alignment:** run speech-to-text with word timestamps on the generated audio (e.g. a WASM CTC aligner locally, or a hosted STT such as AssemblyAI's), then map the words back to the source. This gives exact sync for Gemini and OpenAI at extra cost or CPU.

### 5.3 Highlighter
- On activation, inject a stylesheet with `browser.scripting.insertCSS` (not subject to page CSP):
  ```css
  ::highlight(lectern-sentence) { background-color: var(--lectern-sentence, rgba(255, 214, 102, .35)); }
  ::highlight(lectern-word)     { background-color: var(--lectern-word, rgba(255, 170, 0, .55)); text-decoration: underline; }
  ```
  Colours come from settings, with light and dark defaults.
- `CSS.highlights.set('lectern-sentence', new Highlight(rangeFor(sentence)))`. Only the Range objects get swapped, and the DOM never changes (NFR-8).
- **Defaults:** the sentence highlight is always on. The word highlight (`lectern-word`) is **off by default** and turned on with the player's `Aa` toggle, which is saved in settings. Word timings are still computed when it's off, so turning it on mid-article takes effect immediately.
- **Fallback** where the Highlight API is unavailable or doesn't work from the content-script world ⚠︎ (check Firefox Xray behaviour in M0): draw absolutely positioned overlay boxes from `range.getClientRects()` in a Shadow DOM layer, and recompute them on scroll and resize.

### 5.4 Scroll follower
- Keep the current sentence inside a comfortable band (about 25%–65% of viewport height). When it leaves the band, call `scrollBy` with smooth behaviour, or instant if `prefers-reduced-motion` is set.
- **User override:** `wheel`, `touchmove`, `keydown` (PageUp/Down, arrows, space) or a scrollbar drag pause auto-scroll and show the **"Return to reading"** chip. Clicking the chip, or the sentence coming back into the band on its own, resumes it.
- Handle scrollable containers too: find the nearest scrollable ancestor of the range rather than assuming `window`.

### 5.5 Click-to-seek
- Only while a session is active, add a capture-phase `click` listener. Use `document.caretPositionFromPoint` (or Chrome's `caretRangeFromPoint`) → text node + offset → TextMap offset → sentence index → `engine.seek(sentenceIdx)`.
- Ignore clicks on links, buttons and inputs. A setting can require `Alt`+click for users who click-select text a lot.

### 5.6 Page changes
- A `MutationObserver` watches the reading root.
  - If retained text nodes are removed (SPA navigation), stop the session and offer to restart.
  - If content is only appended (infinite scroll), ignore it in v1.
- `pagehide` / URL change → save the resume point and tear down.

## 6. Data and storage

| Data | Where | Shape / notes |
|------|-------|---------------|
| Settings | `storage.local` | Default provider. Voice + style selection **per provider**. Speed, colours, word-highlight toggle (default off), read-captions toggle (default off) |
| Style catalogs | `storage.local` | `{ [provider]: { voices, stylesByVoice, source, fetchedAt } }`. Refreshed on demand or when older than 7 days. `bundled` catalogs ship in `src/config/style-catalogs/` |
| API keys | `storage.local` (never `storage.sync`) | `{ provider: key }`. Read only by the player frame / options page. On Chrome the background calls `storage.local.setAccessLevel('TRUSTED_CONTEXTS')`, so content scripts can't read storage at all. Firefox has no such call, so there the guarantee is that no content-script code path reads the key. A player frame uses the key only after the background confirms that Lectern's content script created it (`frame-trust.ts`), because a page can load its own copy of `player.html` |
| Resume points | `storage.local` | `{ [sha256(canonicalUrl)]: { textHash, sentenceIdx, updatedAt } }`. Ignored if `textHash` no longer matches |
| Usage stats *(post-v1)* | `storage.local` | `{ [yyyy-mm]: { [provider]: chars } }` |
| Built-in voice model | IndexedDB `lectern-local-voice` (extension origin), key `<variant>/<file>`; install record in `storage.local` key `localVoice` | Downloaded by the options page only after the user agrees. Every file must match its pinned size and SHA-256. The record is written last, so an install is all or nothing, and its change event tells open player frames. See [local-voice.md](local-voice.md) |
| Audio cache | IndexedDB (extension origin) | Key `sha256(provider · model · voice · styleSelection · chunkText)` → `{ blob, mime, timeline }`. **200 MB LRU, 30-day expiry** (decided). May need `unlimitedStorage` |
| Rate table *(post-v1)* | Layered: bundled `rates.json` → remote Lectern `rates.json` → official pricing APIs (Azure/Google Cloud, later) → user overrides | Each entry is `{ provider, model, unit, price, currency, source, asOf }`. **Refresh prices** re-fetches the remote and official layers. See [tts-providers.md §5](tts-providers.md#5-pricing-sources-and-refresh) |
| Usage snapshot *(post-v1)* | `storage.local` | Latest result of `provider.getUsage()` (e.g. ElevenLabs `user/subscription`), shown in the player and options |

⚠︎ Check whether storage partitioning affects IndexedDB in an extension frame embedded in a third-party page. If it does, move cache reads and writes to the background and pass blobs by message.

## 7. Messaging

| From → To | Channel | Messages |
|-----------|---------|----------|
| Background → Content | `tabs.sendMessage` | `start({fromSelection})`, `toggle`, `skip(±1)`, `speed(±)` (from commands and context menu) |
| Content ↔ Player frame | `MessageChannel` port, handed over once the frame loads, with origin checks | Content → frame: `load({chunks, sentences, words, lang})`, `seek(idx)`. Frame → content: `position({sentenceIdx, wordIdx})`, `state(playing/paused/ended/error)` |
| Player frame / Options ↔ Background | `runtime.sendMessage` | Settings reads and writes (usage updates post-v1) |

Page scripts can see the frame element but **can't read** extension-origin content. Every message on the port is checked against an expected schema. The content script never accepts page `postMessage`s.

The player frame is 185×80 px, 32 px from the right and 24 px from the bottom. To show its speed menu or a message above the bar, it sends `resize` with the size it needs, and the content script grows the host up and to the left, never past 220×240 px, then shrinks it back. `resize` also says whether the bar is expanded, so the content script can draw a blurred dark backdrop behind it in the shadow root, which keeps the white controls readable on light pages. Chromium doesn't always tell an extension frame that the pointer left it, so the content script sends `pointer-away` when a trusted `mousemove` lands on the page while the bar is expanded.

## 8. Permissions

```jsonc
{
  "permissions": ["activeTab", "scripting", "storage", "contextMenus"],
  "optional_host_permissions": [
    "https://api.elevenlabs.io/*",
    "https://generativelanguage.googleapis.com/*",
    "https://api.cartesia.ai/*",
    "https://raw.githubusercontent.com/*"      // post-v1: remote rates.json (host TBD)
  ],
  "commands": { "toggle-reading": { "suggested_key": { "default": "Alt+Shift+R" } } /* + skip/speed */ },
  "web_accessible_resources": [{ "resources": ["player.html"], "matches": ["<all_urls>"], "use_dynamic_url": true }]
}
```
- `activeTab` + `scripting`: inject only into the tab the user invoked on, with no always-on content script (NFR-6).
- Provider host permissions are requested **when the user enables that provider** in options. Granting it counts as consent to send article text to that provider. If the user later removes it in the browser, the background switches the provider back to the browser voice. (Post-v1) The rates host is requested the first time the user presses **Refresh prices**.
- The remote `rates.json` is **data only**. It's validated against a JSON schema and never executed, which keeps it within MV3's no-remote-code rule.
- `use_dynamic_url` (Chrome) reduces fingerprinting of the extension through its web-accessible resource. Firefox already uses per-install UUID URLs.
- Possibly `unlimitedStorage` for the cache, decided in v1.x.
- The built-in voice needs no host permission: Hugging Face sends CORS headers, and only the options page fetches the model. Running the model needs `content_security_policy.extension_pages` = `script-src 'self' 'wasm-unsafe-eval'; object-src 'self';`, because Firefox's MV3 default blocks WebAssembly. ONNX Runtime and its WASM are bundled; the model files are data. The player frame runs the model in a module worker it owns, on one thread, since a frame inside a web page is never cross-origin isolated.

## 9. Browser differences to handle

| Area | Chrome | Firefox | Lectern approach |
|------|--------|---------|------------------|
| Background | Service worker (no DOM, ends when idle) | Event page (has DOM) | Keep the background thin and stateless. Engine runs in the player frame |
| Offscreen audio | `chrome.offscreen` (`AUDIO_PLAYBACK`, closes after 30 s of silence) | Not implemented | Not needed by default. Only used in the fallback architecture |
| Host permissions | Granted at install if listed as required | User-controlled, effectively optional in MV3 | Always use optional host permissions and request them at runtime |
| Custom Highlight API | Supported | Supported from Firefox 140, which the manifest sets as `strict_min_version` | Overlay fallback |
| `caretPositionFromPoint` | Supported in recent versions (older: `caretRangeFromPoint`) | Supported | Feature-detect both |
| API namespace | `chrome.*` (promises in MV3) | `browser.*` | WXT `browser` wrapper |

## 10. Project layout (WXT conventions)

Files marked *(M0)* exist. The rest are planned.

```
lectern/
├── wxt.config.ts                  # (M0) manifest, per-browser keys, e2e build mode
├── vitest.config.ts               # (M0) unit tests (happy-dom)
├── vitest.e2e.config.ts           # (M0) browser tests (node)
├── src/
│   ├── entrypoints/
│   │   ├── background.ts          # (M0) toolbar → inject; later commands, context menu, settings broker
│   │   ├── content.ts             # (M0) injected on demand (registration: 'runtime')
│   │   ├── player/index.html      # (M0) → player.html: engine + mini-player UI
│   │   └── options/index.html     # (M0) → options.html
│   ├── core/
│   │   ├── extract/               # readability wrapper, live-node mapping
│   │   ├── textmap/               # TextMap, rangeFor()
│   │   ├── segment/               # sentence/word segmentation + fix-ups
│   │   ├── chunk/                 # chunking rules per provider capabilities
│   │   ├── sync/                  # timelines, estimation, alignment
│   │   └── highlight/             # CSS highlights + overlay fallback, scroll follower
│   ├── providers/                 # elevenlabs.ts, gemini.ts, cartesia.ts, webspeech.ts (+ later: azure, openai-realtime)
│   ├── pricing/                   # post-v1: RateService (bundled → remote → official → overrides)
│   ├── config/                    # style-catalogs/<provider>.json (bundled catalogs); rates.json post-v1
│   └── shared/                    # (M0) page-marker.ts; later messaging schemas, storage helpers, types
├── tests/
│   ├── fixtures/articles/         # (M0) saved HTML; grows into the 50-URL extraction corpus
│   ├── unit/                      # (M0) vitest, *.test.ts
│   └── e2e/                       # (M0) *.e2e.test.ts: Playwright (Chromium) + Puppeteer (Firefox), see its README
└── references/                    # ← these docs
```

An entrypoint that needs more than one file is a directory with `index.html`
or `index.ts`; WXT names the output after the directory (`player/` →
`player.html`). Build output goes to `.output/<browser>-mv3` and, for the
test-only e2e build, `.output/<browser>-mv3-e2e`.

## 11. Testing strategy

| Layer | What | How |
|-------|------|-----|
| Extraction | Correct main body on a 50-article corpus (Substack, Medium, Ghost, WordPress, NYT-style, Wikipedia, personal blogs, docs pages) | Saved HTML fixtures. Snapshot of the extracted text. Target ≥ 90% (NFR-5) |
| TextMap / segmentation | Offsets round-trip (`rangeFor(o).toString() === text.slice(o)`), abbreviations, unicode, RTL smoke test | Vitest + happy-dom/jsdom |
| Sync estimation | Word-error vs ground truth | Use ElevenLabs timestamped output as ground truth. Run the estimator on the same audio as if it were untimed. Report the mean word offset |
| Providers | Adapter contract | Recorded HTTP fixtures for unit tests, plus a manual live smoke test per provider |
| E2E | Invoke → play → highlight moves → skip → seek → close | `npm run test:e2e`: Playwright loads the unpacked extension in Chromium, Puppeteer installs it in Firefox, both headless against fixtures served on 127.0.0.1 ([tests/e2e/README.md](../tests/e2e/README.md)) |
| Lint / store | Manifest validity, AMO lint | `web-ext lint`. Chrome Web Store checklist |

## 12. Security checklist

- [ ] Keys are only ever read in extension-origin contexts (player frame, options, background).
- [ ] No `eval` or remote code, and the extension pages use a strict CSP (required by MV3 anyway).
- [ ] Every `postMessage` is validated by origin and schema.
- [ ] The content script makes no network requests.
- [ ] Logs never include keys or article text. Debug mode redacts them.
- [ ] Provider errors are surfaced without echoing keys back.
