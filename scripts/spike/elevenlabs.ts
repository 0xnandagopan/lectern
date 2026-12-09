/**
 * M0 ElevenLabs spike: live calls that answer roadmap questions 4 and 6.
 *
 *   npm run spike:elevenlabs              # cached probes are reused, new ones are called
 *   npm run spike:elevenlabs -- --fresh   # call every probe again (spends characters)
 *   npm run spike:elevenlabs -- --fixtures  # also rewrite tests/fixtures/elevenlabs/*
 *   npm run spike:elevenlabs -- --only=numbers  # one probe
 *
 * The key comes from $LECTERN_SECRETS_FILE (default ~/.config/lectern/secrets.env).
 * The script never prints, logs or saves it. Without a key it says so and
 * exits 0. Raw recordings go to .artifacts/spike/elevenlabs/ (git-ignored):
 * text and timing arrays, audio byte counts and an allowlist of response
 * headers, never audio or request headers.
 *
 * scripts/spike/ledger.ts caps synthesized text at BUDGET_CHARS across all runs.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type ApiModel,
  type ApiVoiceV2,
  type CharAlignment,
  ElevenLabsError,
  type TimestampChunk,
  type TtsBody,
  concatAlignments,
  decodeBase64,
  fetchAllVoices,
  getJson,
  parseTimestampStream,
  postStreamWithTimestamps,
  postWithTimestamps,
} from '../../src/shared/providers/elevenlabs/api.ts';
import { BUDGET_CHARS, readLedger, reserve } from './ledger.ts';
import { type WordTiming, mapAlignment, marksForRequest, refineWithNormalized } from '../../src/shared/providers/elevenlabs/alignment.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, '.artifacts/spike/elevenlabs');
const PROBES_DIR = path.join(OUT, 'probes');
const FIXTURES = path.join(ROOT, 'tests/fixtures/elevenlabs');

/** George, a premade voice. Premade ids are public, so fixtures may name it. */
const VOICE_ID = 'JBFqnCBsd6RMkjVDRZzb';
const FLASH = 'eleven_flash_v2_5';

/** Response headers worth keeping. Everything else is dropped. */
const HEADER_ALLOWLIST = ['content-type', 'character-cost', 'x-character-count', 'request-id', 'history-item-id', 'access-control-allow-origin'];

interface Probe {
  id: string;
  note: string;
  text: string;
  model: string;
  stream: boolean;
  normalization?: 'auto' | 'on' | 'off';
  /** Written to tests/fixtures/elevenlabs/ with --fixtures. */
  fixture?: boolean;
}

const PARAGRAPH =
  'Lectern reads long articles aloud and follows along as it goes. Each sentence lights up while it is spoken, ' +
  'and, if you turn it on, each word does too. The timing comes straight from the voice provider, so the ' +
  'highlight should never drift ahead of the audio or fall behind it. On a quiet evening, that makes a ' +
  'ten-thousand-word essay feel more like a radio play than a chore.';

const PROBES: Probe[] = [
  { id: 'numbers', note: 'numbers, currency, percent, ordinal, year', text: 'It cost $1,234.50, up 12.5% on 2026’s 3rd quarter.', model: FLASH, stream: true, fixture: true },
  { id: 'abbrev', note: 'abbreviations', text: 'Dr. Lee met U.S. officials, e.g. the FBI, at 9 a.m.', model: FLASH, stream: true, fixture: true },
  { id: 'quotes', note: 'smart quotes, apostrophes, em dash, ellipsis', text: '“Don’t stop,” she said—‘it’s fine’… really.', model: FLASH, stream: true, fixture: true },
  { id: 'emoji', note: 'emoji (astral code points)', text: 'We shipped it 🎉 and the team cheered 👏🏽.', model: FLASH, stream: true, fixture: true },
  { id: 'cyrillic', note: 'non-Latin script, spaced', text: 'Привет, мир! Как дела?', model: FLASH, stream: true, fixture: true },
  { id: 'japanese', note: 'non-Latin script, unspaced', text: '東京は今日晴れです。', model: FLASH, stream: true, fixture: true },
  { id: 'misc', note: 'date, time, units, version, whitespace runs, newline', text: 'Version 2.0 shipped 12/08/2026 at 10:30 PM.\n\nIt was  50°F outside.', model: FLASH, stream: true, fixture: true },
  { id: 'numbers-norm-on', note: 'numbers with apply_text_normalization=on', text: 'It cost $1,234.50, up 12.5% on 2026’s 3rd quarter.', model: FLASH, stream: true, normalization: 'on', fixture: true },
  { id: 'numbers-nonstream', note: 'non-stream /with-timestamps, same text', text: 'It cost $1,234.50, up 12.5% on 2026’s 3rd quarter.', model: FLASH, stream: false, fixture: true },
  { id: 'repeat-after-number', note: 'word repeated right after an expanded number, normalization=on', text: 'I bought 100 one-dollar bills.', model: FLASH, stream: true, normalization: 'on', fixture: true },
  { id: 'repeat-before-number', note: 'word repeated right before an expanded number, normalization=on', text: 'Only one 100-page report.', model: FLASH, stream: true, normalization: 'on', fixture: true },
  { id: 'v4-tag', note: 'eleven_v4 with an audio tag', text: '[whispers] Dr. Lee paid $1,234.50 today.', model: 'eleven_v4', stream: true, fixture: true },
  { id: 'v4turbo-tag', note: 'eleven_v4_turbo with an audio tag', text: '[excited] Dr. Lee paid $1,234.50 today.', model: 'eleven_v4_turbo', stream: true, fixture: true },
  { id: 'v3-tag', note: 'eleven_v3 with an audio tag', text: '[sighs] Dr. Lee paid $1,234.50 today.', model: 'eleven_v3', stream: true, fixture: true },
  { id: 'multilingual-v2', note: 'eleven_multilingual_v2', text: 'Dr. Lee paid $1,234.50 today.', model: 'eleven_multilingual_v2', stream: true, fixture: true },
  { id: 'paragraph', note: 'one paragraph for the word-highlight demo', text: PARAGRAPH, model: FLASH, stream: true, fixture: true },
];

interface Recording {
  id: string;
  note: string;
  text: string;
  model: string;
  voiceId: string;
  endpoint: 'stream/with-timestamps' | 'with-timestamps';
  normalization: string;
  recordedAt: string;
  status: number;
  headers: Record<string, string>;
  /** Milliseconds from request to the first parsed chunk (stream) or the full body. */
  firstChunkMs: number;
  totalMs: number;
  audioBytes: number;
  chunkCount: number;
  /** Per chunk: char count and first start time, to see whether times are absolute. */
  chunks: Array<{ audioBytes: number; chars: number; normalizedChars: number; firstStart: number | null }>;
  alignment: CharAlignment | null;
  normalized_alignment: CharAlignment | null;
}

function readKey(): string | null {
  const file = process.env.LECTERN_SECRETS_FILE || path.join(os.homedir(), '.config/lectern/secrets.env');
  if (!existsSync(file)) return null;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*ELEVENLABS_API_KEY\s*=\s*(.*)\s*$/.exec(line);
    if (m?.[1]) return m[1].replace(/^["']|["']$/g, '').trim() || null;
  }
  return null;
}

function pickHeaders(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of HEADER_ALLOWLIST) {
    const v = res.headers.get(name);
    if (v != null) out[name] = v;
  }
  return out;
}

async function record(apiKey: string, probe: Probe): Promise<Recording> {
  const body: TtsBody = { text: probe.text, model_id: probe.model };
  if (probe.normalization) body.apply_text_normalization = probe.normalization;
  const call = { apiKey, voiceId: VOICE_ID, body };
  const t0 = performance.now();
  const chunks: TimestampChunk[] = [];
  let res: Response;
  let firstChunkMs = 0;
  if (probe.stream) {
    res = await postStreamWithTimestamps(call);
    for await (const chunk of parseTimestampStream(res.body!)) {
      if (chunks.length === 0) firstChunkMs = performance.now() - t0;
      chunks.push(chunk);
    }
  } else {
    const r = await postWithTimestamps(call);
    res = r.res;
    firstChunkMs = performance.now() - t0;
    chunks.push(r.chunk);
  }
  const totalMs = performance.now() - t0;
  const perChunk = chunks.map((c) => ({
    audioBytes: c.audio_base64 ? decodeBase64(c.audio_base64).length : 0,
    chars: c.alignment?.characters.length ?? 0,
    normalizedChars: c.normalized_alignment?.characters.length ?? 0,
    firstStart: c.alignment?.character_start_times_seconds[0] ?? null,
  }));
  return {
    id: probe.id,
    note: probe.note,
    text: probe.text,
    model: probe.model,
    voiceId: VOICE_ID,
    endpoint: probe.stream ? 'stream/with-timestamps' : 'with-timestamps',
    normalization: probe.normalization ?? 'auto',
    recordedAt: new Date().toISOString(),
    status: res.status,
    headers: pickHeaders(res),
    firstChunkMs: Math.round(firstChunkMs),
    totalMs: Math.round(totalMs),
    audioBytes: perChunk.reduce((s, c) => s + c.audioBytes, 0),
    chunkCount: chunks.length,
    chunks: perChunk,
    alignment: concatAlignments(chunks.map((c) => c.alignment)),
    normalized_alignment: concatAlignments(chunks.map((c) => c.normalized_alignment)),
  };
}

function show(s: string): string {
  return JSON.stringify(s);
}

function summarize(rec: Recording): void {
  const joined = rec.alignment?.characters.join('') ?? '';
  const norm = rec.normalized_alignment?.characters.join('') ?? '';
  console.log(`\n## ${rec.id} (${rec.model}, ${rec.endpoint}, normalization=${rec.normalization})`);
  console.log(`  input      ${show(rec.text)}`);
  console.log(`  alignment  ${joined === rec.text ? '== input' : show(joined)}  [${rec.alignment?.characters.length ?? 0} entries, input has ${rec.text.length} UTF-16 units]`);
  console.log(`  normalized ${norm === rec.text ? '== input' : show(norm)}`);
  console.log(`  chunks ${rec.chunkCount}, audio ${rec.audioBytes} B, first chunk ${rec.firstChunkMs} ms, total ${rec.totalMs} ms, headers ${JSON.stringify(rec.headers)}`);
  if (rec.chunkCount > 1) {
    console.log(`  per-chunk first start: ${rec.chunks.map((c) => c.firstStart).join(', ')}`);
  }
  if (!rec.alignment) return;
  const mapped = mapAlignment(rec.text, rec.alignment);
  const fmt = (ws: WordTiming[]) => ws.map((w) => `${rec.text.slice(w.start, w.end)}@${w.t0.toFixed(2)}-${w.t1.toFixed(2)}${w.estimated ? '*' : ''}`).join(' ');
  console.log(`  mapper: ${mapped.stats.matched}/${rec.text.length} source units timed, ${mapped.stats.skippedAlignment} alignment entries unmatched, ${mapped.stats.estimatedWords} words estimated`);
  console.log(`  words  ${fmt(mapped.words)}`);
  const refined = wordsFor(rec);
  if (JSON.stringify(refined) !== JSON.stringify(mapped.words)) console.log(`  refined with normalized_alignment: ${fmt(refined)}`);
}

/** The same steps the adapter runs: map `alignment`, then refine with `normalized_alignment`. */
function wordsFor(rec: Recording): WordTiming[] {
  const words = mapAlignment(rec.text, rec.alignment!).words;
  return rec.normalized_alignment ? refineWithNormalized(rec.text, words, rec.normalized_alignment) : words;
}

/** Fields of a voice entry that are safe in the repo, for premade voices only. */
function redactVoice(v: ApiVoiceV2): Record<string, unknown> {
  return {
    voice_id: v.voice_id,
    name: v.name,
    category: v.category,
    description: v.description ?? null,
    labels: v.labels ?? {},
    preview_url: v.preview_url ?? null,
    high_quality_base_model_ids: v.high_quality_base_model_ids ?? [],
    verified_languages: (v.verified_languages ?? []).map((l) => ({
      language: l.language,
      model_id: l.model_id ?? null,
      accent: l.accent ?? null,
      locale: l.locale ?? null,
    })),
  };
}

function fixtureFromRecording(rec: Recording): Record<string, unknown> {
  return {
    id: rec.id,
    note: rec.note,
    text: rec.text,
    model: rec.model,
    voiceId: rec.voiceId,
    endpoint: rec.endpoint,
    normalization: rec.normalization,
    recordedAt: rec.recordedAt.slice(0, 10),
    alignment: rec.alignment,
    normalized_alignment: rec.normalized_alignment,
  };
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const fresh = args.has('--fresh');
  const writeFixtures = args.has('--fixtures');
  const only = [...args].find((a) => a.startsWith('--only='))?.slice('--only='.length);
  const probes = only ? PROBES.filter((p) => p.id === only) : PROBES;
  const apiKey = readKey();
  mkdirSync(PROBES_DIR, { recursive: true });

  const haveAll = probes.every((p) => existsSync(path.join(PROBES_DIR, `${p.id}.json`)));
  if (!apiKey && (fresh || !haveAll)) {
    console.log('spike:elevenlabs skipped: no ELEVENLABS_API_KEY in $LECTERN_SECRETS_FILE (or ~/.config/lectern/secrets.env).');
    return;
  }

  // Catalog calls cost no characters, so they always run live when a key exists.
  if (apiKey) {
    const opts = { apiKey };
    console.log('# Catalog');
    try {
      await getJson('/v1/user/subscription', opts);
      console.log('GET /v1/user/subscription: 200');
    } catch (e) {
      const err = e as ElevenLabsError;
      console.log(`GET /v1/user/subscription: ${err.message}`);
    }
    const models = await getJson<ApiModel[]>('/v1/models', opts);
    const tts = models.filter((m) => m.can_do_text_to_speech);
    console.log(`GET /v1/models: ${models.length} models, ${tts.length} can do TTS`);
    for (const m of tts) {
      console.log(
        `  ${m.model_id.padEnd(26)} max ${String(m.maximum_text_length_per_request).padStart(6)} chars, ` +
          `cost x${m.model_rates?.character_cost_multiplier ?? '?'}, style ${m.can_use_style}, ${m.languages.length} langs`,
      );
    }
    const voices = await fetchAllVoices(opts, { pageSize: 10 });
    const byCategory: Record<string, number> = {};
    for (const v of voices) byCategory[v.category] = (byCategory[v.category] ?? 0) + 1;
    console.log(`GET /v2/voices (page_size=10, paginated): ${voices.length} voices, by category ${JSON.stringify(byCategory)}`);
    const labelKeys = new Set(voices.flatMap((v) => Object.keys(v.labels ?? {})));
    console.log(`  label keys: ${[...labelKeys].sort().join(', ')}`);

    writeFileSync(path.join(OUT, 'models.json'), JSON.stringify(models, null, 2));
    if (writeFixtures) {
      mkdirSync(FIXTURES, { recursive: true });
      const premade = voices.filter((v) => v.category === 'premade');
      const dropped = voices.length - premade.length;
      writeFileSync(
        path.join(FIXTURES, 'voices-v2.json'),
        `${JSON.stringify({ recordedAt: new Date().toISOString().slice(0, 10), note: `premade voices only; ${dropped} account voices dropped`, voices: premade.map(redactVoice) }, null, 2)}\n`,
      );
      writeFileSync(
        path.join(FIXTURES, 'models.json'),
        `${JSON.stringify({ recordedAt: new Date().toISOString().slice(0, 10), models }, null, 2)}\n`,
      );
    }
  }

  console.log('\n# Timestamp probes');
  for (const probe of probes) {
    const file = path.join(PROBES_DIR, `${probe.id}.json`);
    let rec: Recording;
    if (!fresh && existsSync(file)) {
      rec = JSON.parse(readFileSync(file, 'utf8'));
    } else {
      // Reserve before sending, so an interrupted or overlapping run still counts it.
      const budget = reserve(probe.id, probe.text.length);
      if (!budget.ok) {
        console.log(`\n## ${probe.id}: skipped, would exceed the ${BUDGET_CHARS}-char budget (${budget.spent} spent)`);
        continue;
      }
      try {
        rec = await record(apiKey!, probe);
      } catch (e) {
        console.log(`\n## ${probe.id}: ${(e as Error).message}`);
        continue;
      }
      writeFileSync(file, JSON.stringify(rec, null, 2));
    }
    summarize(rec);
    if (writeFixtures && probe.fixture) {
      mkdirSync(path.join(FIXTURES, 'alignment'), { recursive: true });
      writeFileSync(path.join(FIXTURES, 'alignment', `${probe.id}.json`), `${JSON.stringify(fixtureFromRecording(rec), null, 2)}\n`);
    }
    if (writeFixtures && probe.id === 'paragraph' && rec.alignment) {
      // Ready-made word marks for driving the highlighter without a key.
      const marks = marksForRequest(wordsFor(rec), 0);
      const alignmentEndSec = Math.max(...rec.alignment.character_end_times_seconds);
      writeFileSync(
        path.join(FIXTURES, 'paragraph-word-timings.json'),
        `${JSON.stringify({ source: `alignment/${probe.id}.json`, model: rec.model, voiceId: rec.voiceId, recordedAt: rec.recordedAt.slice(0, 10), alignmentEndSec, text: rec.text, marks }, null, 1)}\n`,
      );
    }
  }
  console.log(`\nCharacters sent for synthesis across all runs: ${readLedger().chars} of ${BUDGET_CHARS}`);
}

main().catch((e: unknown) => {
  // Error messages from api.ts never include request headers.
  console.error(`spike:elevenlabs failed: ${(e as Error).message}`);
  process.exitCode = 1;
});
