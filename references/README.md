# Lectern — References

Planning and spec documents for Lectern. Read them in this order:

| # | Doc | What it covers |
|---|-----|----------------|
| 1 | [product-spec.md](product-spec.md) | The PRD: problem, goals, personas, user stories, feature scope (MVP / v1.x / Later), UX flows, non-functional requirements, privacy, metrics, risks |
| 2 | [tts-providers.md](tts-providers.md) | AI voice provider comparison, recommendation, and the `TTSProvider` adapter contract |
| 3 | [architecture.md](architecture.md) | Technical design for one MV3 codebase targeting Chrome + Firefox: extraction, segmentation, audio, word-sync engine, storage, permissions |
| 4 | [roadmap.md](roadmap.md) | Milestones M0–M4 (M4 = deferred cost/usage), MVP cut line, later work, open questions |
| 5 | [local-voice.md](local-voice.md) | The built-in offline voice: candidate engines (including the GPL-dependent ones), licences, measured size, speed and quality, and why Supertonic 2 |

**Status:** Draft v0.3 · **Last updated:** 2026-12-08

## Decisions so far

| Decision | Choice | Date |
|----------|--------|------|
| Working name | Lectern | 2026-12-08 |
| v1 audience | Owner + power users. Bring-your-own API key, no backend, published on Chrome Web Store + AMO | 2026-12-08 |
| Follow-along granularity | Word-level highlight + sentence highlight + auto-scroll | 2026-12-08 |
| Default premium provider | ElevenLabs (it has character-level timestamps) | 2026-12-08 (proposed) |
| Free fallback | Browser Web Speech API | 2026-12-08 (proposed) |
| Extension framework | WXT (TypeScript, MV3, cross-browser builds) | 2026-12-08 (proposed) |
| Voice styles | Curated per provider: fetched (or bundled from the provider's docs) and shown under the provider's own names | 2026-12-08 |
| Highlight default | Sentence only. Word highlight is opt-in | 2026-12-08 |
| What gets read | Headings yes, captions optional (off), alt text no | 2026-12-08 |
| Audio cache | 200 MB LRU, 30-day expiry | 2026-12-08 |
| Reading queue | Not planned | 2026-12-08 |
| Pricing | Bundled, user-editable rate table + "Refresh prices" (remote `rates.json`, official APIs where they exist) + live quota where available | 2026-12-08 |
| Cost / usage display | **Deferred**: not shown in M0–M2, built post-v1 (M4) after the core utility ships | 2026-12-08 |
| OpenAI | Deferred to post-v1, and only via the Realtime API (Speech API models shut down 2027-01-06) | 2026-12-08 |
| License | PolyForm Noncommercial 1.0.0: free to use, fork and change for noncommercial purposes; commercial use needs the maintainer's permission | 2026-12-09 |
| Firefox add-on id | `lectern@0xnandagopan.github.io` (permanent once uploaded to AMO) | 2026-12-09 |
| Default ElevenLabs model | `eleven_v4_turbo` (half-rate billing, reads audio tags, fast first audio; no speed setting, so playback rate handles speed) | 2026-12-09 |
| Built-in offline voice | Supertonic 2 (MIT code, OpenRAIL-M weights), compact 73 MB int8 download from Hugging Face after the user agrees; no GPL front end. See [local-voice.md](local-voice.md) | 2026-12-11 |
