/**
 * M0 spike, roadmap question 3 for ElevenLabs: can an extension page call the
 * API with the `xi-api-key` header? Loads the production Chrome build (no
 * host permissions) in Playwright's Chromium, opens player.html, and runs two
 * fetches from that page: `GET /v2/voices?page_size=1` and a 9-character
 * `POST .../stream/with-timestamps`.
 *
 *   npm run build && npm run spike:elevenlabs:cors
 *
 * The key is read from $LECTERN_SECRETS_FILE in this Node process and passed
 * to the page as an evaluate argument. Nothing is recorded: no trace, video,
 * screenshot or console log, and the output prints only statuses and counts.
 * Firefox is not covered: WebDriver BiDi can't open moz-extension:// pages
 * (see tests/e2e/README.md).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '../..');
const BUILD = path.join(ROOT, '.output/chrome-mv3');
const LEDGER = path.join(ROOT, '.artifacts/spike/elevenlabs/ledger.json');
const BUDGET_CHARS = 3000;
const TEXT = 'Hi there.';
const VOICE_ID = 'JBFqnCBsd6RMkjVDRZzb';

function readKey(): string | null {
  const file = process.env.LECTERN_SECRETS_FILE || path.join(os.homedir(), '.config/lectern/secrets.env');
  if (!existsSync(file)) return null;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*ELEVENLABS_API_KEY\s*=\s*(.*)\s*$/.exec(line);
    if (m?.[1]) return m[1].replace(/^["']|["']$/g, '').trim() || null;
  }
  return null;
}

interface PageResult {
  origin: string;
  voices: { status: number; count: number } | { error: string };
  tts:
    | { status: number; lines: number; alignedChars: number; audioBase64Chars: number; characterCostReadable: boolean; readableHeaders: string[] }
    | { error: string };
}

async function main(): Promise<void> {
  const apiKey = readKey();
  if (!apiKey) {
    console.log('spike:elevenlabs:cors skipped: no ELEVENLABS_API_KEY in $LECTERN_SECRETS_FILE.');
    return;
  }
  if (!existsSync(path.join(BUILD, 'manifest.json'))) {
    console.log('spike:elevenlabs:cors: run `npm run build` first.');
    process.exitCode = 1;
    return;
  }
  const ledger = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, 'utf8')) : { chars: 0, calls: [] };
  if (ledger.chars + TEXT.length > BUDGET_CHARS) {
    console.log(`spike:elevenlabs:cors skipped: the ${BUDGET_CHARS}-char budget is spent (${ledger.chars}).`);
    return;
  }
  const manifest = JSON.parse(readFileSync(path.join(BUILD, 'manifest.json'), 'utf8'));
  console.log(`build host_permissions: ${JSON.stringify(manifest.host_permissions ?? [])}`);

  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${BUILD}`, `--load-extension=${BUILD}`],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const extensionId = new URL(worker.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/player.html`);

    ledger.chars += TEXT.length;
    ledger.calls.push({ id: 'cors-extension-page', chars: TEXT.length, at: new Date().toISOString() });
    mkdirSync(path.dirname(LEDGER), { recursive: true });
    writeFileSync(LEDGER, JSON.stringify(ledger, null, 2));

    const result: PageResult = await page.evaluate(
      async ({ key, text, voiceId }) => {
        const out: PageResult = { origin: location.origin, voices: { error: 'not run' }, tts: { error: 'not run' } };
        try {
          const r = await fetch('https://api.elevenlabs.io/v2/voices?page_size=1', { headers: { 'xi-api-key': key } });
          const body = await r.json();
          out.voices = { status: r.status, count: Array.isArray(body.voices) ? body.voices.length : -1 };
        } catch (e) {
          out.voices = { error: String((e as Error).name) };
        }
        try {
          const r = await fetch(
            `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}/stream/with-timestamps?output_format=mp3_44100_128`,
            {
              method: 'POST',
              headers: { 'xi-api-key': key, 'content-type': 'application/json' },
              body: JSON.stringify({ text, model_id: 'eleven_flash_v2_5' }),
            },
          );
          const raw = await r.text();
          let alignedChars = 0;
          let audioBase64Chars = 0;
          const lines = raw.split('\n').filter((l) => l.trim());
          for (const l of lines) {
            const o = JSON.parse(l);
            alignedChars += o.alignment?.characters?.length ?? 0;
            audioBase64Chars += o.audio_base64?.length ?? 0;
          }
          out.tts = {
            status: r.status,
            lines: lines.length,
            alignedChars,
            audioBase64Chars,
            characterCostReadable: r.headers.get('character-cost') != null,
            readableHeaders: [...r.headers.keys()],
          };
        } catch (e) {
          out.tts = { error: String((e as Error).name) };
        }
        return out;
      },
      { key: apiKey, text: TEXT, voiceId: VOICE_ID },
    );
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await context.close();
  }
  console.log(`Characters sent for synthesis across all runs: ${ledger.chars} of ${BUDGET_CHARS}`);
}

main().catch((e: unknown) => {
  console.error(`spike:elevenlabs:cors failed: ${(e as Error).message}`);
  process.exitCode = 1;
});
