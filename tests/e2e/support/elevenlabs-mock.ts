import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { FIXTURES_DIR } from './paths';

/**
 * A stand-in for api.elevenlabs.io on 127.0.0.1, so browser tests never call
 * the real API. e2e builds send ElevenLabs calls here when `storage.local`
 * holds `e2eElevenLabsBase` (see extension-provider.ts).
 *
 * It serves the recorded voices and models, and answers synthesis with a
 * short MP3 tone repeated to fit the text, plus one alignment entry per code
 * point at `secondsPerChar`.
 */
export interface MockRequest {
  method: string;
  path: string;
  /** The `xi-api-key` header. Tests only ever use fake keys. */
  key: string | null;
  text?: string;
  modelId?: string;
  /** The client went away before the answer was sent (an aborted fetch). */
  aborted?: boolean;
}

export interface ElevenLabsMock {
  origin: string;
  requests: MockRequest[];
  /** When set, every call answers with this status and ElevenLabs-style error body. */
  failWith: { status: number; code: string; message: string } | null;
  secondsPerChar: number;
  /** Wait before each speech answer, so a test can act while requests are in flight. */
  delayMs: number;
  close(): Promise<void>;
}

/** tests/fixtures/elevenlabs/tone-0.5s.mp3: 22.05 kHz mono, 32 kb/s, no Xing or ID3 header. */
const TONE_SECONDS = 0.5747;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function startElevenLabsMock(): Promise<ElevenLabsMock> {
  const dir = path.join(FIXTURES_DIR, 'elevenlabs');
  const [voices, models, tone] = await Promise.all([
    readFile(path.join(dir, 'voices-v2.json'), 'utf8'),
    readFile(path.join(dir, 'models.json'), 'utf8'),
    readFile(path.join(dir, 'tone-0.5s.mp3')),
  ]);

  const mock: ElevenLabsMock = {
    origin: '',
    requests: [],
    failWith: null,
    secondsPerChar: 0.03,
    delayMs: 0,
    close: async () => {},
  };

  const server = createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS).end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const key = typeof req.headers['xi-api-key'] === 'string' ? req.headers['xi-api-key'] : null;
    const record: MockRequest = { method: req.method ?? 'GET', path: url.pathname, key };
    mock.requests.push(record);
    const json = (status: number, body: unknown) =>
      res.writeHead(status, { ...CORS, 'content-type': 'application/json' }).end(JSON.stringify(body));

    if (!key) return json(401, { detail: { status: 'needs_authorization', message: 'Missing xi-api-key' } });
    if (mock.failWith) {
      return json(mock.failWith.status, { detail: { status: mock.failWith.code, message: mock.failWith.message } });
    }
    if (req.method === 'GET' && url.pathname === '/v2/voices') {
      const all = JSON.parse(voices) as { voices: unknown[] };
      return json(200, { voices: all.voices, has_more: false, total_count: all.voices.length, next_page_token: null });
    }
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      return json(200, (JSON.parse(models) as { models: unknown[] }).models);
    }
    if (req.method === 'POST' && /^\/v1\/text-to-speech\/[^/]+\/stream\/with-timestamps$/.test(url.pathname)) {
      const body = JSON.parse(await bodyOf(req)) as { text: string; model_id: string };
      record.text = body.text;
      record.modelId = body.model_id;
      if (mock.delayMs > 0) {
        res.once('close', () => {
          if (!res.writableFinished) record.aborted = true;
        });
        await new Promise((resolve) => setTimeout(resolve, mock.delayMs));
        if (record.aborted || res.destroyed) {
          record.aborted = true;
          return;
        }
      }
      const chars = [...body.text];
      const step = mock.secondsPerChar;
      const copies = Math.max(1, Math.ceil((chars.length * step) / TONE_SECONDS));
      const audio = Buffer.concat(Array.from({ length: copies }, () => tone));
      const half = Math.ceil(chars.length / 2);
      const alignment = (from: number, to: number) => ({
        characters: chars.slice(from, to),
        character_start_times_seconds: chars.slice(from, to).map((_, i) => (from + i) * step),
        character_end_times_seconds: chars.slice(from, to).map((_, i) => (from + i + 1) * step),
      });
      const cut = Math.floor(audio.length / 2);
      const lines = [
        { audio_base64: audio.subarray(0, cut).toString('base64'), alignment: alignment(0, half), normalized_alignment: null },
        { audio_base64: audio.subarray(cut).toString('base64'), alignment: alignment(half, chars.length), normalized_alignment: null },
      ];
      res.writeHead(200, { ...CORS, 'content-type': 'application/json' });
      res.end(lines.map((line) => JSON.stringify(line)).join('\n'));
      return;
    }
    return json(404, { detail: { status: 'not_found', message: url.pathname } });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  mock.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mock.close = () =>
    new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    });
  return mock;
}
