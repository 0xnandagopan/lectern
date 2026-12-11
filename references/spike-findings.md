# M0 spike findings

[Roadmap M0](roadmap.md#m0--spike-prove-the-hard-parts) asks six questions. The player branch (PR #4) answered questions 1, 2, 3 and 5. The ElevenLabs spike (PR #2) answered questions 4 and 6, and the ElevenLabs part of question 3.

How the player answers were produced: the e2e suite on a headless Linux VM, with Chromium 153.0.8010.12 (Playwright 1.63.0) and Firefox 161.0.1 (Puppeteer, BiDi). `npm run test:e2e` writes the raw results to `.artifacts/e2e/<browser>-spike.json`, `-spike-partition.json` and `-player.json`. After M0 merged, the user also ran the extension by hand in headed desktop Chrome and Firefox. Notes that start with "Headed" come from those runs.

How the ElevenLabs answers were produced: `npm run spike:elevenlabs` and `npm run spike:elevenlabs:cors` on 2026-12-08 and 2026-12-09, with the premade voice George (`JBFqnCBsd6RMkjVDRZzb`) and a restricted API key. The probes synthesized 969 characters in total. The recordings are in `tests/fixtures/elevenlabs/` (text and timing arrays only).

## Q1. Audio in the player frame

Yes on both browsers. Chrome needs one click inside the frame before the first play, and the player's Play button is that click. Firefox needs no click at all.

| Probe (headless) | Chromium | Firefox |
|---|---|---|
| `HTMLAudioElement` in the frame, no gesture anywhere | `play()` rejects: `NotAllowedError ... user didn't interact with the document first` | `play()` resolves and reaches `ended` |
| Same, after a real click inside the frame | resolves, `currentTime` reaches 0.6, `ended` after 734 ms for a 0.6 s tone | resolves and reaches `ended`, but with `MediaError 3: OnMediaSinkAudioError` after about 50 ms. With no audio device, the clock jumps to the end |
| Control: an ordinary web page, no gesture | `NotAllowedError` | `NotAllowedError` |

- A toolbar click doesn't count as a gesture in the frame. That matches [architecture §4](architecture.md#4-audio-pipeline): the first play needs one click on the mini-player. Firefox exempts the extension frame from autoplay blocking, while the web control on the same browser is blocked.
- Headless Chromium plays through a fake sink at real speed. Headless Firefox has no sink, so it never tested playback speed.
- Playwright and Puppeteer give the page a user gesture whenever they evaluate script. So the no-gesture probe starts from the content script on connect (`?lectern-autoprobe=audio`), and the test reads the result afterwards. The page's `hasBeenActive` was `false` at probe time in both browsers.
- Headed: on Chrome, no click on the page content is needed. Loading an essay, clicking the toolbar button and then pressing the player's Play button starts reading. Firefox behaves the same. These runs read with Web Speech, which M0's player uses; the `HTMLAudioElement` rows above are still headless only.

## Q2. `CSS.highlights` from the content script

It works from the content-script world on both browsers, so Chrome and Firefox don't need the overlay fallback.

- Headless: a pixel check on the highlighted sentence passes in both browsers, and the page's main world reads the same ranges from `CSS.highlights`.
- Headed: the sentence highlight works on desktop Chrome and Firefox.
- The highlight CSS goes in through `scripting.insertCSS` from the background, which the page CSP can't block. If that call fails, the content script falls back to a `<style>` element.

## Q3. Calls and storage in the player frame

Provider calls work from the frame, and IndexedDB in the frame is not partitioned, so the audio cache can stay there. Firefox's frame can't request permissions, though.

| Probe (headless) | Chromium | Firefox |
|---|---|---|
| `fetch https://api.elevenlabs.io/v1/models` from the frame, no key, optional permission not granted | HTTP 404 (`workspace_not_found`), `response.type` `cors`, body readable. Node gets the same 404 | HTTP 404, `cors`, body readable |
| `permissions` API in the frame | present. `contains()` is `false` | missing. A moz-extension frame inside a web page only gets `extension, i18n, manifest, menus, runtime, storage, test, trial, userScripts` |
| IndexedDB in the frame, write on `127.0.0.1`, read on `localhost` | shared, not partitioned. `hasStorageAccess()` true | shared. `hasStorageAccess()` false, yet the value is there |
| Control: web iframe from `localhost` inside `127.0.0.1` | partitioned (top-level `localhost` reads `null`) | partitioned |

- Both drivers switch storage partitioning off by default: Playwright disables `ThirdPartyStoragePartitioning`, and Puppeteer's Firefox profile sets `cookieBehavior` 0. The partition test turns it back on, and the web control proves it is on.
- The e2e build has host access to both sites, which is what activeTab gives after a click in production. A frame without host access wasn't tested.
- On Firefox the frame can't call `permissions.request()`, so the options page or the background has to request the provider host. `storage` works in the frame on both browsers, so the frame can read keys.

### ElevenLabs from an extension page

`npm run spike:elevenlabs:cors` loads the production Chrome build, which has no host permissions, opens `player.html`, and calls ElevenLabs from that page. `GET /v2/voices` returned 200 and `POST …/stream/with-timestamps` returned 200 with two JSON lines, 9 aligned characters and audio. ElevenLabs answers preflights with `Access-Control-Allow-Origin: *` and `Access-Control-Allow-Headers: *`, so `xi-api-key` passes. The page could read `character-cost`, `request-id`, `history-item-id`, `current-concurrent-requests` and `maximum-concurrent-requests`. Firefox wasn't tested, because the e2e harness can't open `moz-extension://` pages.

## Q4. ElevenLabs alignment to source text

Map `alignment`, not `normalized_alignment`. In all 16 probes, across five models, `alignment.characters` joined back together is exactly the text we sent. The only subtlety is that entries are Unicode code points, not UTF-16 units. `normalized_alignment` is the text as ElevenLabs' front end rewrote it, and its offsets don't line up with the input. It is still useful for one thing: fixing word times around numbers when text normalization is forced on.

What the probes showed:

1. One `alignment` entry per code point. `🎉` is one entry that covers two UTF-16 units, and `👏🏽` is two entries (the hand and the skin-tone modifier). A mapper that treats entry *i* as string offset *i* is three units off after that line's emoji. `mapAlignment` walks the entries and advances by each entry's `.length`.
2. Tokens the voice expands keep their original characters, and the spoken time is spread over them. `$1,234.50` covers 2.1 s on Flash, which is long enough for "one thousand two hundred thirty-four dollars and fifty cents". The `$` gets its own short slot right before the digits.
3. Audio tags count as text. On v3, v4 and v4 Turbo, `[whispers] Dr. Lee…` comes back with `[`, `w`, `h`, … timed at the start of the audio (v4: 0.03 to 0.05 s; v3's `[sighs]`: 0.04 to 0.32 s, which is the sigh itself). The tags are billed too. The adapter sends the tag as a prefix and drops the marks that fall inside it (`marksForRequest`).
4. With `apply_text_normalization: 'on'`, `alignment` times drift after an expanded token. For "12.5% on 2026’s", `alignment` puts "on" at 4.49 s, but `normalized_alignment` shows "percent" ending at 5.24 s. `refineWithNormalized` matches the source words that also appear in the normalized text (longest common subsequence), takes their times, and rescales the words in between. That moves "on" to 5.32 s. A word can appear twice in the spoken text: "I bought 100 one-dollar bills" is spoken "I bought one hundred one-dollar bills". When several matches are equally long, the function picks the one closest to each word's `alignment` time, so "one" gets 1.07 s (the second "one") instead of 0.46 s (the start of "100"). "Only one 100-page report" checks the opposite order. With the default (`auto`), Flash's `normalized_alignment` never spelled out numbers, even though the audio did, so there is nothing to correct and the function returns the words unchanged.
5. Streaming and non-streaming endpoints return the same characters. Times differ by up to 0.36 s on the long number, because each call is a new generation. In the stream, alignment times count from the start of the whole audio, not the chunk, and many chunks carry audio with `alignment: null`.

Where `normalized_alignment` differs from the input (Flash v2.5 unless noted):

| Probe | Input | `alignment` | `normalized_alignment` | Mapped words (seconds) |
|---|---|---|---|---|
| numbers | `It cost $1,234.50, up 12.5% on 2026’s 3rd quarter.` | same as input | `␠It cost $1,234.50, up 12.5% on 2026's 3rd quarter.␠` (padding spaces, `’` → `'`) | It 0.00–0.13, cost 0.19–0.44, 1,234.50 0.53–2.65, up 3.18–3.30, 12.5 3.38–4.26, on 4.62–4.71, 2026 4.81–5.58, s 5.70–5.73, 3rd 5.85–6.09, quarter 6.15–6.57 |
| numbers, normalization `on` | same | same as input | `␠It cost one thousand two hundred thirty-four dollars and fifty cents, up twelve point five percent on twenty twenty-six's third quarter.␠` | Raw: up 3.89, 12.5 4.14–4.41, **on 4.49**. Refined: up 3.73, 12.5 3.90–5.32, **on 5.32**, 2026 5.45–6.66 |
| numbers, non-stream | same | same as input | same as the stream | 1,234.50 0.55–3.01, up 3.51–3.62 (new generation, not a mapping error) |
| abbrev | `Dr. Lee met U.S. officials, e.g. the FBI, at 9 a.m.` | same as input | padding only | Dr 0.00–0.31, Lee 0.38–0.66, U.S 1.00–1.30, e.g 2.04–2.36, FBI 2.59–3.10, 9 3.47–3.64, a.m 3.85–4.25 |
| quotes | `“Don’t stop,” she said—‘it’s fine’… really.` | same as input | `␠"Don't stop," she said--'it's fine'... really.␠` (quotes straightened, `—` → `--`, `…` → `...`) | Don’t 0.06–0.29, stop 0.34–0.61, she 0.71–0.82, said 0.87–1.08, it’s 1.29–1.46, fine 1.50–1.77, really 2.01–2.35 |
| emoji | `We shipped it 🎉 and the team cheered 👏🏽.` | same as input; 40 entries for 43 UTF-16 units | `␠We shipped it and the team cheered .␠` (emoji removed) | We 0.00–0.15 … cheered 1.25–1.65 |
| cyrillic | `Привет, мир! Как дела?` | same as input | padding only | Привет 0.00–0.38, мир 0.45–0.70, Как 0.82–1.00, дела 1.06–1.36 |
| japanese | `東京は今日晴れです。` | same as input | `␠Dong Jing haJin Ri Qing redesu.␠` (transliterated with Chinese readings) | 東京 0.00–0.46, は 0.46–0.57, 今日 0.57–0.99, 晴れ 0.99–1.25, です 1.25–1.59 |
| misc | `Version 2.0 shipped 12/08/2026 at 10:30 PM.⏎⏎It was␠␠50°F outside.` | same as input, newlines and double space included | `␠Version 2.0 … PM. It was 50degF outside.␠` (whitespace collapsed, `°` → `deg`) | 2.0 0.49–1.16, 12 1.74–2.29, 08 2.57–3.02, 2026 3.15–4.02, 50 6.46–6.86, F 7.28–7.52 (refined: 50 6.37–6.87, F 7.38–7.67) |
| repeat after number, normalization `on` | `I bought 100 one-dollar bills.` | same as input | `␠I bought one hundred one-dollar bills.␠` | 100 0.40–1.07, one 1.07–1.23, dollar 1.27–1.50 |
| repeat before number, normalization `on` | `Only one 100-page report.` | same as input | `␠Only one one hundred-page report.␠` | one 0.35–0.57, 100 0.57–1.11, page 1.11–1.39 |
| v4 + tag | `[whispers] Dr. Lee paid $1,234.50 today.` | same as input | same as input | tag 0.03–0.05 (dropped), Dr 0.08–0.40, 1,234.50 1.57–4.32 |
| v4 Turbo + tag | `[excited] Dr. Lee paid $1,234.50 today.` | same as input | same as input | tag 0.05–0.11 (dropped), Dr 0.16–0.40, 1,234.50 1.65–4.48 |
| v3 + tag | `[sighs] Dr. Lee paid $1,234.50 today.` | same as input | same as input | tag 0.04–0.32 (dropped), Dr 0.48–0.64, 1,234.50 1.68–5.44 |
| Multilingual v2 | `Dr. Lee paid $1,234.50 today.` | same as input | padding only | Dr 0.00–0.36, 1,234.50 0.95–2.58, today 2.65–3.06 |

All 16 probes map 100% of the source text with no skipped entries and no estimated words. The mapper still copes with drift in case a model ever changes this: it skips alignment entries the source doesn't have, leaves source characters without an entry untimed, and interpolates words that end up with no timed character. Unit tests cover each case.

Word boundaries above come from `Intl.Segmenter`, which the adapter uses until the text pipeline's segmenter lands. Some of its choices matter for highlighting and belong to the text pipeline: `2026’s` becomes `2026` and `s`; `12/08/2026` becomes three words; `a.m.` loses its final period; `50°F` becomes `50` and `F`.

## Q5. Web Speech `boundary` events

Still open. No run has measured boundary events on a desktop voice yet. Headless runs have no voices, and the headed runs found a voice-loading bug instead.

| Probe (headless) | Chromium | Firefox |
|---|---|---|
| Voices (frame / content script) | 0 / 0. `voiceschanged` fired in the content script only | 0 / 0 |
| `speak()` events after a gesture (frame / content script) | `error(synthesis-failed)` after 1 to 2 ms. No `start`, `boundary` or `end` | no events in 5 s, and `pending` stays true. The engine's Play run got an `error` with no code |

- Web Speech runs in the player frame. Voices and events were the same in the frame and the content script on both browsers. The Play click lands in the frame and gives it the activation that Chrome needs. It also keeps the content script out of audio, per [architecture §2](architecture.md#2-components).
- Headed, Firefox: the first Play read in a noisy default voice, and later Plays read the same sentence in a clearer voice. Firefox fills the voice list after the first `getVoices()` call, so the first utterance found no voices, got no `utterance.voice`, and fell back to the engine's default. `WebSpeechSpeaker` in [`speakers.ts`](../src/shared/player/speakers.ts) now waits up to 1.5 s for `voiceschanged` before the first sentence when the list is empty. Once it finds a matching voice, it keeps it for the whole session. If none arrives in time, the first sentence uses the default voice, and each later sentence checks the list again without waiting.
- To measure boundary events on a desktop, check: the `getVoices()` count after `voiceschanged`; `start`, `boundary` (`name`, `charIndex`, `charLength`) and `end` for a two-sentence utterance with the default voice; whether `charLength` is 0, in which case the speaker measures the word itself; and whether `boundary` events keep up at `rate` 1.5. Repeat on Linux, macOS and Windows.
- The Q5 e2e test can't take these measurements as it stands. Both launchers in [`browsers.ts`](../tests/e2e/support/browsers.ts) set `headless: true`, and `probeSpeech` in [`probes.ts`](../src/shared/player/probes.ts) leaves `rate` at 1. To use it on a desktop, set `headless: false` and add a pass at `rate` 1.5, then run `npx vitest run --config vitest.e2e.config.ts tests/e2e/spike.e2e.test.ts -t Q5`. The test already branches on voice count. Without those changes, run the same steps by hand in the player frame's devtools console.

## Q6. Voice and style catalogs

### ElevenLabs (verified live)

**Voices.** `GET /v2/voices` returns `{ voices, has_more, total_count, next_page_token }`. With `page_size=10` the 21 voices took three pages. All 21 are `category: "premade"`; this account has no voices of its own. `GET /v1/voices` returns the same 21. Each voice has `voice_id`, `name` (for example "George - Warm, Captivating Storyteller"), `description`, `labels`, `preview_url`, `verified_languages` (language, model, accent, locale, preview), `high_quality_base_model_ids`, `fine_tuning`, `settings`, `sharing`, `is_owner`, `created_at_unix` and some account-scoped fields (`favorited_at_unix`, `is_bookmarked`, `collection_ids`, `permission_on_resource`). Label keys: `accent`, `age`, `descriptive`, `gender`, `language`, `use_case`. Lectern keeps id, name, description, labels, preview URL, and a BCP-47 language taken from the verified locale (George: `en-GB`). The repo fixture keeps only premade voices and drops the account-scoped fields.

`high_quality_base_model_ids` on the premade voices lists the v2 and v2.5 models but not v3 or v4. George still synthesized fine on v3, v4 and v4 Turbo.

**Models.** `GET /v1/models` returns 11 models, 9 of them TTS:

| Model | Max chars per request | Cost multiplier | `can_use_style` | Languages |
|---|---|---|---|---|
| `eleven_v4` | 100,000 | 1 | false | 94 |
| `eleven_v4_turbo` | 100,000 | 0.5 | false | 94 |
| `eleven_v3` | 5,000 | 1 | false | 74 |
| `eleven_v3_conversational` | 5,000 | 0.5 | false | 74 |
| `eleven_multilingual_v2` | 10,000 | 1 | true | 29 |
| `eleven_flash_v2_5` | 40,000 | 0.5 | false | 32 |
| `eleven_turbo_v2_5` | 40,000 | 0.5 | false | 32 |
| `eleven_turbo_v2` | 30,000 | 0.5 | false | 1 |
| `eleven_flash_v2` | 30,000 | 0.5 | false | 1 |

The model list is the same for any key, so it can be cached for a long time.

**Styles.** ElevenLabs has two kinds:

- Audio tags (v3 and v4 only). No endpoint lists them. The [help page](https://elevenlabs.io/docs/help-center/product/core-capabilities/text-to-speech/how-do-audio-tags-work-with-eleven-v3-and-v4) names eight, and the [tag list blog post](https://elevenlabs.io/blog/elevenlabs-audio-tags-list) names about 80 and says the set is open: any short bracketed cue works. Older models read tags aloud.
- Voice settings: `stability`, `similarity_boost`, `style`, `speed`, `use_speaker_boost`. On v4 only stability and similarity apply; style and speed don't (per the [v4 docs](https://elevenlabs.io/docs/overview/capabilities/text-to-speech/eleven-v4), and `can_use_style` is false for v4 above).

Decision: voices `api`, models `api`, tags `bundled`. The bundled catalog in `src/config/style-catalogs/elevenlabs.json` has 27 narration-friendly tags from those pages, with the source URL and date. Because tags are open-ended, free text is accepted too and sent as `[text]`. Voice settings stay hidden in M1; speed comes from the player's `playbackRate` on v4 and from `voice_settings.speed` on other models.

**Usage.** `GET /v1/user/subscription` (and `GET /v1/user`) return 401 with `detail.status: "missing_permissions"`: "The API key you used is missing the permission user_read". ElevenLabs lets users restrict keys, and a key made for TTS alone won't have `user_read`. For M4 this means remaining-quota display works only when the user's key has that permission. Options should say so, and `getUsage()` returns `null` in this case rather than failing. Every TTS response also carries a `character-cost` header, which an extension page can read (see [Q3](#q3-calls-and-storage-in-the-player-frame)). Summing it gives a usage meter for any key. On this key it was 0.8× the model's multiplier per code point (Flash: 375 chars cost 150; v4: 40 chars cost 32), so the account appears to have a discount; don't assume list rates.

**Time to first chunk** on `stream/with-timestamps`, warm: Flash v2.5 127 to 155 ms (684 ms on the first call of the run), v4 Turbo 145 ms, Multilingual v2 296 ms, v3 507 ms, v4 843 ms.

### Gemini TTS (docs only, not verified live)

No key was available. From the [speech generation docs](https://aistudio.google.com/docs/speech-generation), the [3.8 Flash TTS model page](https://aistudio.google.com/docs/models/gemini-3.8-flash-tts) and the [voices API reference](https://aistudio.google.com/api-reference/voices/get-voice):

- Models: `gemini-3.8-flash-tts` and `gemini-3.8-flash-lite-tts`. Older ones still listed: `gemini-3.1-flash-tts-preview`, `gemini-2.5-pro-preview-tts`. 8,192 input tokens, 16,384 output tokens.
- Request: the docs show the Interactions API. Style goes in `annotations: [{ type: 'speech_metadata', style: 'cheerful and friendly' }]` on the text part; the voice goes in `generation_config.speech_config: [{ voice: 'Kore' }]`. The text is read verbatim, so directions belong in `style`. Inline tags such as `<short pause>` and `<laugh>` are allowed.
- Voices: `GET /v1beta/voices` lists voices, filterable by `language_code`, `region_code`, `accent`, `gender`, `pitch`, `persona`, `contexts`, `type`, `search`, with `page_size` and `page_token`. A voice object has `type` (`prebuilt`, `prompted`, `replicated`), `id` (the speaker name for prebuilt voices), `display_name`, `language_code`, `accent`, `persona`, `gender`, `pitch`, `description` and `sample_audio`. The docs list 30 prebuilt voices, each with a one-word descriptor (Zephyr: Bright, Kore: Firm, Charon: Informative, …). Whether the API returns that descriptor, in `persona` or `description`, needs a live check.
- Output: unary calls return WAV (24 kHz, mono, 16-bit); streaming returns headerless 16-bit PCM at 24 kHz.
- Timing: none. Auth: `x-goog-api-key`.
- Catalog sources: voices `api`, styles `freeform` with Google's examples bundled as suggestions ("warm and enthusiastic", "calm and relaxed", "speaking slowly", "whispered urgently").

### Cartesia (docs only, not verified live)

No key was available. From the [SSE](https://docs.cartesia.ai/api-reference/tts/sse.md) and [WebSocket](https://docs.cartesia.ai/api-reference/tts/websocket) references, [list voices](https://docs.cartesia.ai/api-reference/voices/list), [emotion controls](https://docs.cartesia.ai/build-with-cartesia/sonic-3/volume-speed-emotion) and [balance](https://docs.cartesia.ai/api-reference/usage/balance.md):

- Headers: `Cartesia-Version: 2026-08-14` and `Authorization: Bearer sk_car_…`. The docs want browsers to use short-lived access tokens instead of the API key.
- Models: `sonic-3.6` (default), `sonic-3.5`, `sonic-3`, `sonic-latest`.
- Voices: `GET /voices` with `limit` (up to 100), cursor pagination (`starting_after`, `ending_before`, response `next_page`), and filters `q`, `is_owner`, `gender`, `language`. `expand[]=preview_file_url` adds the preview. A voice has `id`, `name`, `tagline`, `description`, `gender`, `accents[]` (`accent`, `locale`, `is_native`), `access` (public or private), `is_owner` and `is_pro`.
- Emotions: `generation_config.emotion` is a fixed enum in the API schema, with no endpoint to list it. Six primary values (`neutral`, `calm`, `angry`, `content`, `sad`, `scared`) and about 60 in all. English only and in beta. `speed` is 0.6 to 1.5, `volume` 0.5 to 2.0. This fits `bundled`: copy the enum from the schema.
- Timing: set `add_timestamps: true`. SSE and WebSocket send `type: "timestamps"` events with `word_timestamps: { words, start, end }` (seconds). `use_normalized_timestamps` picks normalized or original words.
- Output: SSE and WebSocket return only raw PCM (`pcm_f32le`, `pcm_s16le`, μ-law, A-law), so the player needs the WAV wrapper.
- Usage: `GET /balance` returns `remaining_credits`, but only with an admin key (`sk_car_admin_…`). Lectern shouldn't ask users for one, so Cartesia gets no remaining-quota display.

## M1. Reading speed per voice

The player offers 0.25x, 0.5x, 1x, 1.25x, 1.5x and 2x. [`speeds.ts`](../src/shared/player/speeds.ts) lists the speeds each voice can play. The menu disables the others, with a title that gives the reason. A saved speed that the current voice can't play is read at the nearest one it can, and the saved choice stays for voices that support it.

**ElevenLabs** plays through `HTMLAudioElement.playbackRate` with `preservesPitch`, not the API's own `speed` setting, which covers only 0.7 to 1.2. The `rates` probe in [`probes.ts`](../src/shared/player/probes.ts) plays a 440 Hz tone through the same kind of element at each speed and reads it with a Web Audio analyser. Results from `tests/e2e/speed.e2e.test.ts` on 2026-12-11, headless, same browsers as above:

| Rate | Chromium: pitch, silent frames, clock speed | Firefox: clock speed |
|---|---|---|
| 0.25 | 441 Hz, 0 of 16, 0.22 | 0.26 |
| 0.5 | 441 Hz, 0 of 16, 0.48 | 0.53 |
| 1 | 441 Hz, 0 of 16, 1.01 | 0.99 |
| 1.25 | 441 Hz, 0 of 16, 1.23 | 1.24 |
| 1.5 | 441 Hz, 0 of 16, 1.48 | 1.51 |
| 2 | 441 Hz, 0 of 16, 1.99 | 1.98 |
| 2, `preservesPitch` off (control) | 877 Hz | 2.01 |

- Chromium keeps the pitch and the level at every speed, and the control shows the probe would catch a pitch shift. Chrome stopped muting extreme rates in Chrome 64.
- Headless Firefox hands Web Audio silence even at 1x, because it has no audio sink, so only its clock could be measured. Firefox mutes only outside 1/t to t, where t is the `media.audio.playbackrate.muting_threshold` pref (4), so 0.25 is inside. Headed Firefox still needs a listen at 0.25x and 2x.
- No speed was excluded. With the ElevenLabs mock, the test reads `playbackRate` 2 and `preservesPitch` on every audio element at 2x in both browsers, and 1.25 after a change mid-sentence.

**Web Speech** sets `utterance.rate`, and engines clamp it. Chrome on Linux clamps to 0.334 to 3 before speech-dispatcher (`content/browser/speech/tts_linux.cc`). Firefox on Linux clamps to 0.5 to 2.5 (`SpeechDispatcherService.cpp`, bug 1254738). 0.25x would quietly play at 0.33x or 0.5x, so the browser voice offers 0.5x to 2x. The Windows and macOS engines were not checked. An utterance keeps the rate it was queued with, so a change mid-sentence cancels it and speaks the rest of the sentence from the current word. Resuming after a pause restarts the sentence, as before.

**Timer** (the silent test driver) paces any rate. At 2x, sentences 1 to 4 took 1370 ms against 2737 ms at 1x in Chromium, and 1376 against 2741 ms in Firefox.
