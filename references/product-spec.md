# Lectern — Product Spec (PRD)

> Draft v0.2 · 2026-12-08 · Owner: project author
>
> v0.2: open questions resolved (§12): provider-curated styles, sentence-only highlight by default, captions optional, no reading queue, refreshable rate table. OpenAI's TTS deprecation reflected.
>
> v0.3: **cost and usage display deferred** until after the core utility ships (not in M0–M2). See §6.3.

## 1. Summary

Lectern is a browser extension for Chrome and Firefox. It turns any long-form web article into a narrated reading session. You press play, and the article is read in a natural, expressive AI voice. The current sentence is highlighted and the current word is emphasized, and the page scrolls along with the narration. The experience should feel like being *taught* the piece, not like listening to a screen reader.

## 2. Problem

- People who read a lot of long-form writing (essays, newsletters, blog posts, journalism) often want to listen instead, or listen *and* read. Listening helps when tired, and the two together can improve focus and retention.
- Substack's mobile read-aloud shows how good this can feel, but it only exists inside one app and one publishing platform.
- Built-in browser options are weak:
  - **Browser `speechSynthesis` voices** sound robotic and monotone, and pace and emphasis are poor.
  - **Edge Read Aloud / OS screen readers** are tied to one browser or built for accessibility navigation, not for pleasant listening to long articles.
  - **Commercial readers (Speechify and similar)** are subscription-locked, heavy, and don't let you choose your own voice provider.
- Expressive AI TTS (ElevenLabs, Gemini TTS, Cartesia, OpenAI and others) is now cheap and good enough to narrate a 5,000-word essay for cents. No lightweight, provider-agnostic extension pairs it with a high-quality follow-along view.

## 3. Goals and non-goals

### Goals (v1)
1. **One-click narration** of the main content of any article-like page, on Chrome and Firefox.
2. **Expressive delivery.** It should sound like a thoughtful human reader, with natural prosody, pauses at paragraph breaks, and the voices and styles each provider offers.
3. **Tight follow-along.** Sentence highlighting (and optional word highlighting) stays in sync with the audio and the page auto-scrolls.
4. **Provider choice.** The user brings their own key for any supported provider, and a free fallback works with no key.
5. **Respect for the reader's page.** The original page layout is not altered, nothing is injected that breaks the site, and it works with dark mode.
6. *(Deferred to post-v1, §6.4)* **Cost transparency.** The user knows roughly what a listen costs before it starts.

### Non-goals (v1)
- A hosted backend, user accounts, subscriptions or a Lectern-paid TTS tier.
- Mobile browsers (Firefox Android is a possible later target).
- PDFs, EPUBs, Google Docs, or other non-HTML documents.
- Voice cloning or custom voice creation.
- Translation, summarisation, or other LLM rewriting of the content.
- Podcast-style export/download of audio files (candidate for later).

## 4. Personas

| Persona | Description | What they need most |
|---------|-------------|---------------------|
| **The Devoted Reader** (primary, the author) | Reads several long essays a week, likes listening while reading, values voice quality | A beautiful voice, accurate highlighting, resume where they left off |
| **The Power User** | Technically comfortable, already has an ElevenLabs/Gemini/Cartesia key, cares about control | Provider and voice choice, speed control, keyboard shortcuts (usage visibility comes post-v1) |
| **The Focus Seeker** (secondary) | Has dyslexia, ADHD or eye strain; uses audio to stay on the line | Strong visual tracking (word highlight, auto-scroll), adjustable highlight colours, slower speeds |

## 5. User stories

**Listening**
- As a reader, I click the Lectern toolbar button on an article and it starts reading the article body (not the nav, ads or comments) within about 1.5 seconds.
- As a reader, I select a paragraph and choose "Read from here" so I can start mid-article.
- As a reader, I click any sentence while it's playing and the narration jumps there.
- As a reader, I pause, resume, skip forward or back by a sentence, and change speed without losing my place.

**Following along**
- As a reader, I see the current sentence softly highlighted as it's spoken. If I want closer tracking, I turn on word highlighting with one click in the player.
- As a reader, the page scrolls to keep the spoken text in view. If I scroll away to look at something, auto-scroll pauses and a "Return to reading" chip appears.

**Voice and delivery**
- As a reader, after choosing a provider I see **that provider's own voices and styles, under the provider's names**. Examples: ElevenLabs voices filtered by their labels, Cartesia's emotions, or Gemini's voices plus a free-text "direction". The narration's tone changes to match what I pick.
- As a power user, I press **Refresh** to re-fetch a provider's voice and style catalog when it adds new voices.
- As a power user, I switch provider or voice mid-article and playback continues from the current sentence.

**Setup**
- As a new user, I can use Lectern right away with the free browser voice and add an API key later for better quality.
- As a power user, I paste my API key, hear a test sample, and set my default provider.
- As a reader, when I reopen an article I listened to before, Lectern offers to resume from where I stopped. Already-synthesized audio replays from cache at no cost.

## 6. Feature scope

### 6.1 MVP (must ship in v1.0)

| Area | Feature | Notes |
|------|---------|-------|
| Extraction | Main-content extraction (Readability-based) | Ignores nav, footer, ads and comments |
| Extraction | Read selection / "Read from here" | Context menu + shortcut |
| Extraction | What gets read | **Headings: read** (with a short pause). **Figure captions: optional** (setting, off by default). **Image alt text: never read** |
| Extraction | Skip / announce non-prose | Code blocks and tables: skip, or say "Code block skipped" (setting) |
| Playback | Floating mini-player | Play/pause, ±1 sentence, ±1 paragraph (long-press), speed 0.25–2× (0.5–2× with the browser voice), progress bar, time remaining, close |
| Playback | Prefetch and streaming | First chunk streams immediately; next chunk is fetched while current plays |
| Follow-along | Sentence highlight | **On by default.** Soft background highlight |
| Follow-along | Word highlight | **Off by default**, with a one-click toggle in the player (remembered). Uses provider timestamps where available, estimated timings otherwise (see [architecture.md §5](architecture.md#5-sync-engine-word-level-follow-along)) |
| Follow-along | Auto-scroll with user override | Pauses when the user scrolls away; "Return to reading" chip |
| Follow-along | Click-to-seek | Click any sentence to jump |
| Voice | Provider + voice picker | Voices fetched from the provider. Remembers the last choice per provider |
| Voice | Provider-curated styles | The style options the selected provider offers, under its own names (enum, tags or free-text direction). Catalog cached, with a **Refresh** button. See [tts-providers.md §4](tts-providers.md#4-voice-styles-curated-per-provider) |
| Providers | ElevenLabs, Web Speech API (free) | See [tts-providers.md](tts-providers.md) |
| Setup | Options page: keys, test voice, defaults, highlight colours | Keys stored locally only |
| Input | Keyboard shortcuts | `Alt+Shift+R` start/pause, `Alt+Shift+→/←` sentence skip, `Alt+Shift+↑/↓` speed (user-remappable via browser) |
| Platform | Chrome (MV3) and Firefox (MV3) builds from one codebase | |

### 6.2 v1.x (fast follow)

- Gemini TTS and Cartesia providers, each with its own style catalog.
- Audio cache in IndexedDB (200 MB LRU, 30-day expiry), plus resume position per URL.
- Pronunciation fixes: a user dictionary ("Nietzsche → NEE-chuh") applied before synthesis.
- Structure-aware delivery: headings get a longer pause before them and block quotes can use a different voice from the same provider (optional).
- Sleep timer and "stop at end of section".
- Domain allow/deny list and per-site auto-start.

### 6.3 Post-v1: cost and usage (deferred)

Not shown in M0, M1 or M2. Work on it after the core read-aloud utility has been delivered. The design is in [tts-providers.md §5](tts-providers.md#5-pricing-sources-and-refresh).

- Pre-play estimate ("≈ 32k chars · ≈ $2.56") and a per-article warning threshold.
- Bundled, user-editable rate table with **Refresh prices**, showing each rate's source and date.
- Remaining quota where the provider has a usage API (ElevenLabs `user/subscription`).
- Usage meter: characters and estimated spend per provider per month.

### 6.4 Later / exploratory

- Forced alignment for untimed providers (Gemini, and OpenAI if added), for exact word sync.
- OpenAI via the Realtime API (`gpt-realtime-2.1-mini`). Its Speech API models, including `gpt-4o-mini-tts`, shut down on 2027-01-06.
- Azure (per-voice style lists via API, public pricing API) and Google Cloud TTS.
- Exporting an article as an MP3 with chapter markers.
- PDF support (via pdf.js text layer).
- Firefox Android.
- An optional hosted tier (managed keys, sync across devices). This would need a backend, accounts and billing, and is out of scope until demand is proven.

**Not planned:** a multi-article "listen later" reading queue (decided 2026-12-08).

## 7. UX flows

### 7.1 First run
1. Install, then a welcome tab opens: "Lectern reads articles aloud. Try it on this page." A demo paragraph plays with the free voice.
2. An optional "Upgrade the voice" step offers a provider picker, a link to get a key, a key paste field, a **Test** button and a short sample.
3. A shortcut cheat-sheet is shown, then done.

### 7.2 Reading an article
1. The user clicks the toolbar icon (or presses `Alt+Shift+R`).
2. Lectern extracts the article. If extraction confidence is low, it shows "Couldn't find the article. Select text and choose *Read from here*."
3. The mini-player slides in bottom-right, showing the estimated listening time, and playback starts.
4. Sentence and word highlights advance and the page auto-scrolls.
5. At the end, the player shows "Finished · 18 min", plus replay and close.

### 7.3 Changing voice mid-article
Voice picker → select → the current sentence restarts in the new voice. Already-prefetched audio in the old voice is discarded (or kept in cache).

### 7.4 Error states

| Situation | Behaviour |
|-----------|-----------|
| Invalid / revoked key | Pause; "Your ElevenLabs key was rejected" with *Open settings* / *Use free voice* |
| Quota / rate limit (HTTP 429 or provider quota error) | Pause at sentence boundary; offer to switch provider or retry |
| Network drop mid-article | Keep playing buffered audio; retry with backoff; then pause with message |
| Page is not an article (app UI, feed, search results) | Suggest selection mode |
| Page mutates (SPA navigation, infinite scroll) | Stop if the reading root is removed; keep going if content is only appended |
| Restricted pages (`chrome://`, AMO, Chrome Web Store, `about:`) | Toolbar icon disabled with tooltip |

### 7.5 Mini-player anatomy (bottom-right, draggable, collapsible)

```
┌─────────────────────────────────────────────┐
│ ◀◀  ▶❚❚  ▶▶   1.25×   ━━━━━●──────  12:40 left │
│ Rachel · narrative ▾       Aa   ⚙  ✕ │
└─────────────────────────────────────────────┘
```

- The voice/style menu (`Rachel · narrative ▾`) lists the selected provider's own voices and styles. `Aa` toggles word highlighting (off by default).
- Rendered in a Shadow DOM so page CSS can't affect it and it can't affect the page.
- Follows system light/dark mode, and has a high-contrast option.
- Collapses to a pill showing only play/pause and progress.
- M1 ships a smaller player from the Figma design: a 185×80 bar that shows only Play/Pause until the pointer or keyboard focus reaches it, then the speed menu button and the settings button. There is no Stop: Play resumes where reading paused. Errors show in a small bubble above the bar.

## 8. Non-functional requirements

| ID | Requirement | Target |
|----|-------------|--------|
| NFR-1 | Time to first audio after pressing play (premium provider, broadband) | p50 < 1.5 s, p95 < 3 s |
| NFR-2 | Gap between consecutive chunks | < 150 ms (no audible gap at chunk boundaries) |
| NFR-3 | Word-highlight drift on timestamped providers | < 150 ms |
| NFR-4 | Word-highlight drift on estimated timing | Usually within ±1 word. The sentence is always correct |
| NFR-5 | Extraction success on test corpus (50 diverse article URLs) | ≥ 90% correct main body |
| NFR-6 | Content-script cost when idle | No injected UI or listeners until invoked (activeTab model) |
| NFR-7 | Accessibility | Player fully keyboard operable, ARIA-labelled controls, respects `prefers-reduced-motion` (smooth scroll off) |
| NFR-8 | Page integrity | Never rewrites page DOM text nodes. Highlighting uses the CSS Custom Highlight API |
| NFR-9 | Browser support | Latest stable Chrome and Firefox, and the previous ESR of Firefox if APIs allow |

## 9. Privacy and security

- **Keys** are stored only in `browser.storage.local`. They are never synced, logged, or sent anywhere except the provider's own API host.
- **Content:** article text is sent only to the TTS provider the user selected, and only while playing. With the Web Speech fallback, nothing leaves the machine unless the OS voice itself is a network voice. With the built-in voice, nothing leaves the machine at all. The options page says this.
- **Built-in voice download:** the model comes from `huggingface.co` and its CDN, once, after the user ticks the licence box and clicks Download. Hugging Face sees the user's IP address. The options page names the host before the download and offers "Delete downloaded voice".
- **No telemetry** by default. An optional, local-only stats view (articles finished, characters used).
- **Permissions are kept minimal:** `activeTab`, `scripting`, `storage`, `contextMenus`, plus optional host permissions per provider, requested when the user enables that provider (see [architecture.md §8](architecture.md#8-permissions)).
- The **store listings** (Chrome Web Store data disclosure, AMO data-collection consent) will state clearly that page text is sent to the third-party provider the user chose.
- A **privacy policy** page is required for store submission (M3).

## 10. Success metrics (personal / power-user tool)

| Metric | Why it matters | v1 target |
|--------|----------------|-----------|
| Articles listened to ≥ 80% complete | Is the experience pleasant enough to finish? | Owner uses it for most long reads within a month |
| Extraction success rate (test corpus + real use) | Core reliability | ≥ 90% |
| Manual "re-sync" or "jump" corrections per article | Proxy for sync quality | < 1 on average |
| Store rating (once published) | Power-user satisfaction | ≥ 4.5 |

## 11. Risks

| Risk | Impact | Mitigation |
|------|--------|------------|
| Expressive providers (Gemini, OpenAI) return **no timestamps** | Word highlight is approximate | Estimation heuristic in v1. Forced alignment later. ElevenLabs/Cartesia are the "precise sync" options |
| Provider **models change quickly** | Broken model IDs, stale voice lists | Model IDs selectable in settings. Voice and style catalogs fetched from the API where possible. (Pricing drift matters only once cost display ships post-v1) |
| **Provider deprecations** (e.g. OpenAI's Speech API models shut down 2027-01-06) | A whole adapter stops working | Check deprecation pages before adding a provider. Adapters fail with a clear "model retired" message. Keep the adapter layer thin |
| **API keys in a client extension** | Key theft by malicious pages | Calls are made only from the extension background, never the content script. Keys never enter page context |
| **CORS / browser-call restrictions** on some providers | Provider unusable without a proxy | Calls go from the background with host permissions, so page CORS doesn't apply. Check each provider during the M0 spike |
| **Extraction failures** on unusual sites | Reads junk or nothing | Selection mode, per-site override, test corpus |
| **Firefox / Chrome API differences** (offscreen, service worker vs event page) | Diverging code paths | In-page playback by default. WXT abstractions. CI builds both |
| **Store review** rejects broad permissions | Delayed publication | `activeTab` + optional host permissions only |
| **Long articles hit per-request limits** | Truncated audio | Chunker respects provider limits (e.g. ≤ 2–5k chars per request) |

## 12. Decisions (resolved 2026-12-08)

| # | Question | Decision |
|---|----------|----------|
| 1 | Same delivery presets across providers, or curated per provider? | **Curated per provider.** When a provider is selected, its own voices and styles are fetched (or loaded from a bundled catalog where it has no list API) and shown under the provider's own names. See [tts-providers.md §4](tts-providers.md#4-voice-styles-curated-per-provider) |
| 2 | Word highlight on by default? | **No.** Sentence highlight only by default. Word highlight is a one-click opt-in |
| 3 | Read headings, alt text, captions? | Headings **yes**. Captions **optional** (off by default). Alt text **no** |
| 4 | Audio cache size and lifetime? | **200 MB LRU, 30-day expiry** |
| 5 | "Listen later" queue in v1.x? | **No.** Not planned |
| 6 | Live pricing or bundled table? | **Bundled, user-editable table with "Refresh prices".** Research shows ElevenLabs, Gemini, OpenAI and Cartesia have no pricing API. Azure and Google Cloud do. Refresh pulls from official APIs where they exist, plus a Lectern-maintained `rates.json`. Remaining quota comes from usage APIs where available. See [tts-providers.md §5](tts-providers.md#5-pricing-sources-and-refresh). **Update (v0.3): the whole cost/usage feature is deferred until after the core utility ships (§6.3)** |

## 13. Remaining open questions

1. *(Post-v1)* Where to host `rates.json` (the project's GitHub repo raw URL vs a static site), and whether a CI job should update it automatically from provider pricing pages.
2. Is OpenAI worth a Realtime-API adapter post-v1, given the session-based workflow and no timestamps?
3. For `freeform` providers (Gemini), should Lectern ship a few suggested directions (taken from Google's documented examples), or leave the field empty?
