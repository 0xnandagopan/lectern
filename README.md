# Lectern

Lectern is a Chrome and Firefox extension that reads web articles and essays aloud in an expressive AI voice. As it reads, it highlights each sentence on the page, so you can follow along the way you would with a good teacher.

It uses your own API keys for providers such as ElevenLabs, Google Gemini TTS and Cartesia. If you have no key, it falls back to the browser's built-in speech.

**Status:** M0 (spike) in progress. The extension builds for Chrome and Firefox and injects a placeholder content script. It doesn't read anything aloud yet. See [references/roadmap.md](references/roadmap.md).

## Use your ElevenLabs key

Open Lectern's settings: the ⚙ button in the player, or the extension's Options in `chrome://extensions` or `about:addons`. Choose ElevenLabs, paste your API key, press **Check key**, pick a voice and model, then **Save**. The browser asks once for access to `api.elevenlabs.io`. Lectern uses the new settings the next time you press Play.

The key lives only in the extension's `storage.local`. Builds never read `.env` files or environment variables for keys, so putting a key in `.env` does nothing.

## Use the built-in voice (offline)

With no key, you can still get a natural voice. In settings, find **Built-in voice (offline)**, tick the box to accept the model's licence, and press **Download** (73 MB, once, from huggingface.co). Then choose it and **Save**. Lectern runs the model on your computer, so the article text never leaves it. It reads English, Spanish, French, Portuguese and Korean. **Delete downloaded voice** removes it. [references/local-voice.md](references/local-voice.md) explains the choice of model.

## Develop

You need Node 22.12 or later. Firefox builds target Firefox 140 or later.

```sh
npm install                 # also runs `wxt prepare` to generate types
npm run build               # Chrome  → .output/chrome-mv3
npm run build:firefox       # Firefox → .output/firefox-mv3
npm run dev                 # Chrome with hot reload (needs a display)
```

To try a build, load `.output/chrome-mv3` from `chrome://extensions` (Developer mode, Load unpacked), or `.output/firefox-mv3/manifest.json` from `about:debugging` in Firefox. Click the toolbar button on any page to inject the content script.

Checks:

```sh
npm run typecheck           # tsc --noEmit
npm test                    # Vitest unit tests
npm run lint:firefox        # web-ext lint on the Firefox build
npm run test:e2e            # builds, then runs headless Chromium and Firefox
```

`test:e2e` needs Playwright's Chromium (`npx playwright install chromium`) and a Firefox 140+ binary in `LECTERN_FIREFOX_BIN`. [tests/e2e/README.md](tests/e2e/README.md) explains the setup.

Specs and plans live in [references/](references/). Agent workflow rules are in [AGENTS.md](AGENTS.md).

## License

Lectern is source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). You may use, fork, change and share it for any noncommercial purpose. Commercial use needs written permission from the maintainer; open an issue to ask.

Files under `.claude/skills/` are vendored from other projects and keep their own licenses.
