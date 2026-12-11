# Built-in voice (offline): engine choice

> Researched and measured 2026-12-11 · Companion to [tts-providers.md](tts-providers.md) and [architecture.md](architecture.md)

## 1. Why Lectern needs one

On desktop Firefox on Linux (tested on Linux Mint Cinnamon 22.3), every English browser voice sounds "vague and wobbly", including the options page's Test voice. Firefox on Linux gets its voices from speech-dispatcher, and the default module there is eSpeak NG. The long voice list is eSpeak's languages times its variants, not thousands of different voices. Chrome sounds better on the same machine because it adds Google's network voices.

A system-level fix exists: install Piper as a speech-dispatcher module. [Mozilla bug 1907786](https://bugzilla.mozilla.org/show_bug.cgi?id=1907786) reported that Firefox didn't list those voices. The bug was closed as invalid after the reporter found that Piper voices do show up and speak on Firefox 144; only their names lack the engine label. That fix depends on each user's system setup, though. Lectern needs a voice that sounds the same on every OS and browser and keeps the article text on the machine. That means a small neural model that the extension downloads once and runs itself.

## 2. Requirements

1. **Licence.** Lectern ships under PolyForm Noncommercial 1.0.0. Every bundled dependency must allow that. GPL-3.0 code can't ship in it, because GPL forbids adding the noncommercial restriction. Model weights must allow runtime download and use, and Lectern must meet their attribution and notice terms.
2. **MV3 and store rules.** All JS and WASM is bundled. Weights are data and may be downloaded. Extension pages need `'wasm-unsafe-eval'`. The AMO package stays far below its limit.
3. **Runs in Chrome and Firefox,** on WebAssembly, in the player frame or a worker it owns. Firefox's player frame only gets `extension`, `i18n`, `manifest`, `menus`, `runtime`, `storage`, `test`, `trial` and `userScripts` ([spike Q3](spike-findings.md#q3-calls-and-storage-in-the-player-frame)), and a frame inside a web page is never cross-origin isolated, so WebAssembly runs on **one thread** (no SharedArrayBuffer).
4. **Speed and quality.** Clearly better than eSpeak. Faster than real time on a CPU-only laptop, so playback never waits. A download under about 100 MB.

## 3. Candidates

| Engine | Text front end | Front-end licence | Weights licence | Download | Verdict |
|---|---|---|---|---|---|
| **Supertonic 2** (Supertone) | Characters (Unicode table), no phonemizer | MIT sample code | OpenRAIL-M | 267 MB official fp32; **73 MB** compact int8 weights | **Chosen** |
| Supertonic 3 | Characters | MIT | OpenRAIL-M | 398 MB official; 103 MB third-party int8 | Rejected: the int8 export is 16 times slower on WASM and its output is garbled (below); the official files are too big |
| Kokoro-82M via `kokoro-js` | eSpeak NG through `phonemizer` | **GPL-3.0** (eSpeak NG compiled to WASM, though the npm package says Apache-2.0) | Apache-2.0 | 92 MB (q8) | Rejected: GPL front end, and too slow on one WASM thread |
| Kokoro-82M with a dictionary front end (as in [HeadTTS](https://github.com/met4citizen/HeadTTS): CMU dictionary plus NRL letter-to-sound rules) | Dictionary + rules | MIT / BSD-style | Apache-2.0 | 92 MB + ~3 MB dictionary | Rejected: same speed problem; would need our own text normalizer |
| Piper (`@mintplex-labs/piper-tts-web`) | eSpeak NG through `piper-phonemize` | **GPL-3.0** (eSpeak NG). The package also loads its WASM and ONNX Runtime from jsDelivr and cdnjs, which MV3 forbids | Per voice. `lessac` is trained on Blizzard 2013 data, licensed for research only | 63 MB (medium) | Rejected: GPL front end, remote code, voice licence |
| Kitten TTS | eSpeak NG through `phonemizer` | **GPL-3.0** | Apache-2.0 (0.x); KittenTTS 2 uses Stellon Labs' own licence | ~25 MB (nano) | Rejected: GPL front end. Not measured |
| Kyutai Pocket TTS | SentencePiece tokens, no phonemizer | MIT | CC-BY-4.0 plus Kyutai's use terms; the official repo is gated behind a Hugging Face login | ~125 MB int8 (community ONNX export) | Not measured: gated download, autoregressive (harder to cancel and time), over the size target. Worth a look later |

Sources: [Supertonic 2 model card](https://huggingface.co/supertone-oss-archive/supertonic-2), [Supertonic repo (archived)](https://github.com/supertone-oss-archive/supertonic), [Kokoro ONNX](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX), [kokoro-js on npm](https://www.npmjs.com/package/kokoro-js) (depends on `phonemizer`), [phonemizer.js](https://github.com/xenova/phonemizer.js) ("text to phones converter using eSpeak NG"), [eSpeak NG licence](https://github.com/espeak-ng/espeak-ng) (GPL-3.0), [piper1-gpl](https://github.com/OHF-Voice/piper1-gpl) (Piper's maintained fork, GPL-3.0), [piper-tts-web](https://github.com/Mintplex-Labs/piper-tts-web), [lessac data licence](https://www.cstr.ed.ac.uk/projects/blizzard/2013/lessac_blizzard2013/license.html), [KittenTTS](https://github.com/KittenML/KittenTTS), [Pocket TTS](https://huggingface.co/kyutai/pocket-tts), [Pocket TTS ONNX export](https://huggingface.co/KevinAHM/pocket-tts-onnx), [HeadTTS](https://github.com/met4citizen/HeadTTS).

## 4. Measurements

All numbers come from this repo's dev VM: an Intel Xeon Gold 6140 (2017, 2.3 GHz), 4 vCPUs, 4 GB RAM, no GPU. That is slower per core than a current laptop. Each engine ran on `onnxruntime-web` 1.31.1's WASM backend in Node with **one thread**, which is what the player frame gets. Five sentences of 44 to 104 characters, one voice per engine (Supertonic `M1`, Kokoro `af_heart`, Piper `lessac`). eSpeak NG audio came from its own WASM build, run only for this comparison.

Quality has two proxies, because nobody listened to these samples in this run:

- **Predicted MOS** from [UTMOS22 strong](https://huggingface.co/TigreGotico/utmos-onnx) (VoiceMOS 2022 winner, no reference audio, 1 to 5). It tracks listener ratings well across systems but can miss differences of a tenth of a point.
- **Word error rate** of Whisper small.en transcripts. Every engine got one "error" for "thirty" transcribed as "30", so 0.013 means no real errors.

| Engine (variant) | Licence of the whole stack | Download | Model load | First sentence (44 chars) | 100-char sentence | Real-time factor | Predicted MOS | WER |
|---|---|---|---|---|---|---|---|---|
| eSpeak NG (Firefox's Linux voice) | GPL-3.0 (part of the OS) | none | n/a | n/a | n/a | n/a | **1.93** | 0.026 |
| **Supertonic 2, compact** | MIT code + OpenRAIL-M weights | **73 MB** | 2.0 s | **2.0 s** | 3.7–4.7 s | **0.59–0.65** | **4.47** | 0.013 |
| Supertonic 2, full | same | 267 MB | 2.3 s | 2.1 s | 4.3 s | 0.59–0.65 | (same weights before int8 rounding) | 0 |
| Supertonic 2, compact, 3 steps | same | 73 MB | 1.9 s | 1.6 s | 3.3 s | 0.46–0.52 | not scored | 0 |
| Supertonic 3, third-party int8 | same | 103 MB | 4.0 s | 31.7 s | 69.4 s | 10.1 | not scored | 1.0 (heard "Okay.") |
| Kokoro-82M q8 + eSpeak NG | **GPL-3.0** | 92 MB | 2.2 s | 7.1 s | 12.8–15.1 s | **2.05–2.28** | 4.40 | 0.013 |
| Kokoro-82M q8, 4 threads (needs isolation the frame can't have) | GPL-3.0 | 92 MB | 1.5 s | 3.1 s | 5.7 s | 0.86–0.94 | not scored | not scored |
| Piper lessac medium + eSpeak NG | **GPL-3.0**, research-only voice data | 63 MB | 3.8 s | 1.0 s | 1.8–2.3 s | 0.35–0.39 | 4.29 | 0.038 |
| Piper lessac high + eSpeak NG | same | 114 MB | 4.5 s | 7.7 s | 14–19.5 s | 3.0–3.2 | 4.27 | 0.051 |

A real-time factor under 1 means synthesis is faster than playback, so the next sentence is ready before the current one ends. Above 1, playback stalls between sentences. Memory (resident set of the Node process) was 0.6 to 0.8 GB for every engine.

Supertonic's own card reports a real-time factor of 0.012 to 0.023 on an M4 Pro CPU with native multi-threaded ONNX Runtime. Single-threaded WASM on a 2017 server core is about 30 times slower, and still faster than real time.

### In the extension

`tests/e2e/local-voice.e2e.test.ts` has a live test (`LECTERN_LOCAL_VOICE_LIVE=1`) that installs the real compact model from Hugging Face through the options page and reads the test article with it. It runs in headless Chromium 1243 (Playwright) and Firefox 161 (Puppeteer) on the same VM, with the worker on one WASM thread.

| | Chromium | Firefox |
|---|---|---|
| Download of the 73 MB model, size and SHA-256 checked | 5.2 s | 9.3 s |
| Test voice, first click (starts the worker, loads the model, makes the sample) | 5.0 s | 4.7 s |
| Test voice, second click | 2.6 s | 2.5 s |
| Play to first audio, cold (worker start, model load, a 32-character sentence) | 4.1 s | 4.0 s |
| Seek to a sentence of 51 to 70 characters, until its audio starts | 3.3–3.8 s | 2.0–2.7 s |

Download time depends on the network. The player makes two sentences ahead. With only one, a 25-character sentence followed by an 85-character one left a gap of about 1.6 seconds while Chromium read on its own (3.7 s from one sentence start to the next, against 2.2 s now). With two, each of the first six sentences started when the one before it ended. A seek waits for the model run in progress to finish, since the worker can only stop between runs. ONNX Runtime's single-threaded WASM finishes a run without giving the worker's event loop a turn, so the worker yields once before each model run and before each job; otherwise cancel messages would only land after the whole queue had run. Before that fix, two sentences ahead made seeks take 6.3 s in Chromium and 7.0–8.3 s in Firefox. Headless Firefox has no audio output ([spike Q1](spike-findings.md#q1-audio-in-the-player-frame)), so its audio element fails right after it starts and the Firefox row has no read-along timing. The memory use matched the Node runs.

### How much better is the best GPL-dependent voice?

It isn't, on these measurements. Kokoro is the best GPL-dependent option, and it scored 4.40 against Supertonic 2's 4.47. That gap is within the predictor's noise, so call the two equal. On one WASM thread Kokoro needs 2.1 seconds per second of speech, so playback would stop for several seconds after every sentence. Piper medium is the only GPL-dependent option fast enough, and it scores lower (4.29), misreads more ("accept" for "except") and its English voice data is licensed for research only.

Listener arenas rank Kokoro well ([Artificial Analysis](https://artificialanalysis.ai/text-to-speech/leaderboard/open-weights) puts Kokoro 82M near Elo 1060). They don't list Supertonic, so there is no third-party head-to-head. Relicensing Lectern to GPL-3.0 would buy no clear quality gain and a voice that can't keep up on CPU. WebGPU could change the speed side, since Kokoro is a GPU-friendly model, but this VM has no GPU to measure it, and WebGPU isn't available in every browser Lectern supports on every OS.

## 5. The choice: Supertonic 2, compact by default

- **Licence.** No phonemizer, so no eSpeak NG and no GPL code. Lectern bundles only `onnxruntime-web` (MIT) and its own code, plus Supertonic's text clean-up and inference loop, adapted from Supertone's MIT sample code with the notice kept ([THIRD_PARTY_NOTICES.txt](../src/public/THIRD_PARTY_NOTICES.txt)). The `onnxruntime-web/wasm` bundle Lectern imports has no further dependencies.
- **Weights: OpenRAIL-M.** It allows use, copies and derivatives, with use restrictions (Attachment A: no unlawful use, harassment, impersonation without consent, and so on). Whoever distributes the model must pass the restrictions and the licence on (§4). Lectern doesn't distribute the weights; the user's browser downloads them from Hugging Face. The options page still names the model, its licence and its restrictions with links before the download, and asks the user to accept them. Nothing in OpenRAIL-M conflicts with PolyForm Noncommercial, because they cover different works.
- **Compact variant.** [2D TI's int8 export](https://huggingface.co/2DTi/supertonic2-int8-onnx) stores the Conv, MatMul and Gemm weights as int8 with one scale per channel, and keeps everything else. A check script compared it with the official files: all 189 quantized weights are within half a quantization step of the originals, and every other node and initializer is byte-identical. ONNX Runtime folds the weights back to fp32 on load (`disable_quant_qdq`), so speed matches the full model. The download drops from 267 MB to 73 MB. The full official variant stays available in the options page.
- **Risk: upstream is archived.** Supertone archived the project in September 2026 and moved the weights to the `supertone-oss-archive` namespace. The model is finished and pinned by commit and SHA-256, so it can't change under Lectern. If a host removes the files, the download fails cleanly and the browser voice still works. The compact files come from a small third-party repo, which is why the full official variant stays as a second source.
- **Languages.** English, Korean, Spanish, Portuguese and French. On other pages the player uses the browser voice and says why.
- **Timing.** The model returns audio only, with no word timings. The player plays one sentence per request, so sentence highlighting is exact and word highlighting stays off.
- **Speed: every menu speed, through the audio element.** The player plays the model's audio at `playbackRate` with `preservesPitch`, like ElevenLabs audio, so a speed change applies at once without making the audio again. Measured on real Supertonic speech (five sentences, voice M1): Chromium played each rate within 1% of its nominal speed, and Whisper (small.en) got the words back at every rate (word error rate 0.013 from 0.25x to 1.5x, 0.026 at 2x). UTMOS fell at the slow end, from 4.20 at 1x to 3.13 at 0.5x and 1.77 at 0.25x, because time-stretching smears speech; the words stay clear, so 0.25x stays in the menu. Headless Firefox has no audio output to record, but its media clock also ran within 1% at every rate. Supertonic's own speed input was worse: word error rate 0.55 to 0.65 at 0.25x, 0.5x and 2x, where it drops or garbles words. `SUPPORTED_SPEEDS` in `src/shared/player/speeds.ts` lists all six speeds for the built-in voice. The recordings and scores are in `.artifacts/local-voice/speed/` when the measurement is run.
- **Steps.** Five flow-matching steps, as in Supertone's example. Three steps are 20% faster; that is a possible setting for slow machines.

## 6. Store and browser rules

- **Chrome Web Store.** MV3 forbids remotely hosted code, meaning JS and WASM ([migration guide](https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code)); data such as JSON is fine. The [MV3 requirements policy](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements) allows fetching resources that don't carry logic. ONNX weights are tensors the bundled runtime evaluates, so they count as data, like a remote rates file. Lectern bundles ONNX Runtime and its WASM.
- **AMO.** Add-ons [must be self-contained and not load remote code for execution](https://extensionworkshop.com/documentation/publish/add-on-policies/), and must let the user control data transmission (§6.2). Downloads happen only after an explicit click, and only to fetch the model; no article text is sent. The [upload limit is 200 MB](https://extensionworkshop.com/documentation/publish/submitting-an-add-on/). The bundled WASM file is 14.9 MB, about 3.8 MB once compressed in the package.
- **CSP.** Firefox's MV3 default for extension pages is `script-src 'self'; upgrade-insecure-requests;`, which blocks WebAssembly compilation; Chrome's default already has `'wasm-unsafe-eval'` ([MDN](https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/manifest.json/content_security_policy)). `wxt.config.ts` sets `script-src 'self' 'wasm-unsafe-eval'; object-src 'self';` for both.
- **Host permission: none.** Hugging Face answers extension pages with CORS headers (`huggingface.co` echoes the origin; its CDN sends `*`). This was checked with `curl`, and the live e2e test downloads the model from the options page in both browsers with no host permission. The file CDN host changes (`us.aws.cdn.hf.co` and others), so a host permission would have to be a wildcard over `*.hf.co`. The download needs no permission, and only the options page starts it after the user agrees. The player frame never contacts the network for this voice.
- **WebGPU.** Not used yet. ONNX Runtime's WebGPU build adds 29 MB to the package, this VM has no GPU to test it, and WASM is already faster than real time.

## 7. Privacy

Reading with the built-in voice sends nothing anywhere. The one network use is the model download from `huggingface.co` (and its CDN), which tells Hugging Face the user's IP address and that they fetched these files. The options page says so before the download.
