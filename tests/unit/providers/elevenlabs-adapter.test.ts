// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  ElevenLabsError,
  type TimestampChunk,
  concatAlignments,
  fetchAllVoices,
  parseTimestampStream,
} from '@/shared/providers/elevenlabs/api';
import { DEFAULT_MODEL_ID, MissingKeyError, createElevenLabsProvider } from '@/shared/providers/elevenlabs/adapter';
import { MAX_TAG_PREFIX_CHARS, bundledTagCatalog, tagPrefix, toModels, toVoice } from '@/shared/providers/elevenlabs/catalog';
import { alignmentFixture, modelsFixture, voicesFixture } from './fixtures';

const KEY = 'test-key-not-real';

function streamOf(parts: Array<string | Uint8Array>): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const p of parts) c.enqueue(typeof p === 'string' ? enc.encode(p) : p);
      c.close();
    },
  });
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

/** Splits a recorded alignment into stream chunks the way ElevenLabs does: some chunks carry no alignment. */
function asStreamBody(text: string, audio: string[]): string {
  const f = alignmentFixture('v4turbo-tag');
  expect(f.text).toBe(text);
  const a = f.alignment;
  const cut = Math.floor(a.characters.length / 2);
  const slice = (from: number, to: number) => ({
    characters: a.characters.slice(from, to),
    character_start_times_seconds: a.character_start_times_seconds.slice(from, to),
    character_end_times_seconds: a.character_end_times_seconds.slice(from, to),
  });
  const chunks: TimestampChunk[] = [
    { audio_base64: btoa(audio[0]!), alignment: slice(0, cut), normalized_alignment: null },
    { audio_base64: btoa(audio[1]!), alignment: null, normalized_alignment: null },
    { audio_base64: btoa(audio[2]!), alignment: slice(cut, a.characters.length), normalized_alignment: null },
  ];
  return chunks.map((c) => JSON.stringify(c)).join('\n') + '\n';
}

describe('parseTimestampStream', () => {
  it('parses newline-separated objects split at arbitrary byte boundaries', async () => {
    const objs = [
      { audio_base64: 'AAA=', alignment: { characters: ['{', '"', '}'], character_start_times_seconds: [0, 0.1, 0.2], character_end_times_seconds: [0.1, 0.2, 0.3] }, normalized_alignment: null },
      { audio_base64: 'BBB=', alignment: { characters: ['é', '🎉'], character_start_times_seconds: [0.3, 0.4], character_end_times_seconds: [0.4, 0.5] }, normalized_alignment: null },
    ];
    const bytes = new TextEncoder().encode(objs.map((o) => JSON.stringify(o)).join('\n\n'));
    // One byte per read: splits multi-byte characters and escaped quotes.
    const parts = Array.from(bytes, (b) => new Uint8Array([b]));
    expect(await collect(parseTimestampStream(streamOf(parts)))).toEqual(objs);
  });

  it('parses objects with no separator', async () => {
    const body = '{"audio_base64":"A","alignment":null,"normalized_alignment":null}{"audio_base64":"B","alignment":null,"normalized_alignment":null}';
    const out = await collect(parseTimestampStream(streamOf([body])));
    expect(out.map((c) => c.audio_base64)).toEqual(['A', 'B']);
  });

  it('throws when the stream ends inside an object', async () => {
    await expect(collect(parseTimestampStream(streamOf(['{"audio_base64":"A"'])))).rejects.toThrow(/inside a JSON object/);
  });
});

describe('concatAlignments', () => {
  it('skips null chunks and returns null when none has alignment', () => {
    expect(concatAlignments([null, undefined])).toBeNull();
    const a = { characters: ['a'], character_start_times_seconds: [0], character_end_times_seconds: [1] };
    expect(concatAlignments([null, a, a])?.characters).toEqual(['a', 'a']);
  });
});

describe('catalog mapping', () => {
  it('maps every recorded premade voice', () => {
    const voices = voicesFixture().map(toVoice);
    expect(voices.length).toBe(21);
    const george = voices.find((v) => v.id === 'JBFqnCBsd6RMkjVDRZzb')!;
    expect(george.name).toMatch(/^George/);
    expect(george.language).toBe('en-GB');
    expect(george.labels).toMatchObject({ use_case: 'narrative_story', accent: 'british' });
    expect(george.previewUrl).toMatch(/^https:\/\//);
  });

  it('lists TTS models with limits, cost and setting support', () => {
    const models = toModels(modelsFixture());
    expect(models.map((m) => m.id)).toEqual([
      'eleven_v4',
      'eleven_v4_turbo',
      'eleven_v3',
      'eleven_v3_conversational',
      'eleven_multilingual_v2',
      'eleven_flash_v2_5',
      'eleven_turbo_v2_5',
      'eleven_turbo_v2',
      'eleven_flash_v2',
    ]);
    const byId = Object.fromEntries(models.map((m) => [m.id, m]));
    // Models that read tags keep MAX_TAG_PREFIX_CHARS free for the tag.
    expect(byId.eleven_v4).toMatchObject({ maxCharsPerRequest: 99900, costMultiplier: 1, supportsStyles: true, supportsSpeed: false });
    expect(byId.eleven_v4_turbo).toMatchObject({ costMultiplier: 0.5, supportsStyles: true, supportsSpeed: false });
    expect(byId.eleven_flash_v2_5).toMatchObject({ maxCharsPerRequest: 40000, costMultiplier: 0.5, supportsStyles: false, supportsSpeed: true });
    expect(byId.eleven_v3!.maxCharsPerRequest).toBe(4900);
  });

  it('bundles audio tags as suggestions for v3 and v4', () => {
    const cat = bundledTagCatalog(123);
    expect(cat).toMatchObject({ source: 'bundled', fetchedAt: 123, appliesToModels: ['eleven_v4', 'eleven_v4_turbo', 'eleven_v3'] });
    expect(cat.options.map((o) => o.id)).toContain('[whispers]');
    expect(cat.docsUrl).toMatch(/^https:\/\/elevenlabs\.io\//);
  });

  it('turns a selection into a tag prefix only on models that read tags', () => {
    expect(tagPrefix('eleven_v4', { optionId: '[whispers]' })).toBe('[whispers] ');
    expect(tagPrefix('eleven_v4', { freeform: 'slow and suspenseful' })).toBe('[slow and suspenseful] ');
    expect(tagPrefix('eleven_v4', {})).toBe('');
    expect(tagPrefix('eleven_flash_v2_5', { optionId: '[whispers]' })).toBe('');
  });

  it('caps the tag so it fits in the room the limits leave', () => {
    const longest = 'x'.repeat(MAX_TAG_PREFIX_CHARS - 3); // "[" + text + "]" + " "
    expect(tagPrefix('eleven_v3', { freeform: longest })).toHaveLength(MAX_TAG_PREFIX_CHARS);
    expect(() => tagPrefix('eleven_v3', { freeform: `${longest}x` })).toThrow(RangeError);
    for (const o of bundledTagCatalog().options) {
      expect(tagPrefix('eleven_v4', { optionId: o.id }).length).toBeLessThanOrEqual(MAX_TAG_PREFIX_CHARS);
    }
  });
});

describe('createElevenLabsProvider', () => {
  function provider(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, key: string | null = KEY) {
    return createElevenLabsProvider({ getApiKey: async () => key, fetch: fetchImpl, now: () => 42 });
  }

  it('streams audio and returns word marks relative to the request text, tag removed', async () => {
    const sentText = '[excited] Dr. Lee paid $1,234.50 today.';
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(asStreamBody(sentText, ['one', 'two', 'three']), { status: 200 }),
    );
    const p = provider(fetchImpl);
    const ctrl = new AbortController();
    const result = await p.synthesize({
      text: 'Dr. Lee paid $1,234.50 today.',
      voiceId: 'JBFqnCBsd6RMkjVDRZzb',
      modelId: 'eleven_v4_turbo',
      style: { optionId: '[excited]' },
      speed: 1.25,
      signal: ctrl.signal,
    });

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb/stream/with-timestamps?output_format=mp3_44100_128');
    expect(init?.headers).toMatchObject({ 'xi-api-key': KEY });
    expect(init?.signal).toBe(ctrl.signal);
    // v4 has no speed setting, so none is sent; the player uses playbackRate.
    expect(JSON.parse(init!.body as string)).toEqual({ text: sentText, model_id: 'eleven_v4_turbo' });

    expect(result.mimeType).toBe('audio/mpeg');
    const audio = await new Response(result.audio as ReadableStream<Uint8Array>).text();
    expect(audio).toBe('onetwothree');

    const marks = (await result.timings)!;
    const text = 'Dr. Lee paid $1,234.50 today.';
    expect(marks.map((m) => text.slice(m.start, m.end))).toEqual(['Dr', 'Lee', 'paid', '1,234.50', 'today']);
    expect(marks[0]!.t0).toBeGreaterThan(0);
  });

  it('sends native speed and no tag on Flash', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response('', { status: 200 }));
    const p = provider(fetchImpl);
    const r = await p.synthesize({
      text: 'Hi.',
      voiceId: 'v',
      modelId: 'eleven_flash_v2_5',
      style: { optionId: '[whispers]' },
      speed: 1.1,
      signal: new AbortController().signal,
    });
    expect(JSON.parse(fetchImpl.mock.calls[0]![1]!.body as string)).toEqual({
      text: 'Hi.',
      model_id: 'eleven_flash_v2_5',
      voice_settings: { speed: 1.1 },
    });
    expect(await r.timings).toBeNull();
  });

  it('a chunk at the advertised limit plus the longest tag fits eleven_v3 (5,000 chars)', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response('', { status: 200 }));
    const p = provider(fetchImpl);
    await p.synthesize({
      text: 'a'.repeat(p.capabilities.maxCharsPerRequest),
      voiceId: 'v',
      modelId: 'eleven_v3',
      style: { freeform: 'x'.repeat(MAX_TAG_PREFIX_CHARS - 3) },
      signal: new AbortController().signal,
    });
    const sent = JSON.parse(fetchImpl.mock.calls[0]![1]!.body as string).text as string;
    const v3 = modelsFixture().find((m) => m.model_id === 'eleven_v3')!;
    expect(sent.length).toBe(v3.maximum_text_length_per_request);
  });

  it('rejects an over-long style tag before calling the API', async () => {
    const fetchImpl = vi.fn();
    const err = provider(fetchImpl).synthesize({
      text: 'Hi.',
      voiceId: 'v',
      modelId: 'eleven_v4',
      style: { freeform: 'x'.repeat(MAX_TAG_PREFIX_CHARS) },
      signal: new AbortController().signal,
    });
    await expect(err).rejects.toBeInstanceOf(RangeError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('uses the default model when none is given', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response('', { status: 200 }));
    await provider(fetchImpl).synthesize({ text: 'Hi.', voiceId: 'v', style: {}, signal: new AbortController().signal });
    expect(JSON.parse(fetchImpl.mock.calls[0]![1]!.body as string).model_id).toBe(DEFAULT_MODEL_ID);
  });

  it('rejects timings and errors the audio stream on a broken body', async () => {
    const p = provider(async () => new Response('{"audio_base64":"QQ==","alignment":', { status: 200 }));
    const r = await p.synthesize({ text: 'Hi.', voiceId: 'v', style: {}, signal: new AbortController().signal });
    await expect(r.timings).rejects.toThrow();
    await expect(new Response(r.audio as ReadableStream).arrayBuffer()).rejects.toThrow();
  });

  it('throws MissingKeyError without a key and never calls fetch', async () => {
    const fetchImpl = vi.fn();
    await expect(provider(fetchImpl, null).listVoices()).rejects.toBeInstanceOf(MissingKeyError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('surfaces HTTP errors without the key', async () => {
    const p = provider(async () => Response.json({ detail: { status: 'quota_exceeded', message: 'Out of credits.' } }, { status: 401 }));
    const err = await p.synthesize({ text: 'Hi.', voiceId: 'v', style: {}, signal: new AbortController().signal }).catch((e) => e);
    expect(err).toBeInstanceOf(ElevenLabsError);
    expect(err).toMatchObject({ status: 401, code: 'quota_exceeded' });
    expect(err.message).toBe('ElevenLabs HTTP 401 (quota_exceeded): Out of credits.');
    expect(err.message).not.toContain(KEY);
  });

  it('validateKey tells a bad key from a restricted one', async () => {
    const reply = (status: number, code?: string) => async () =>
      status === 200 ? Response.json({ voices: [], has_more: false, total_count: 0, next_page_token: null }) : Response.json({ detail: { status: code, message: 'x' } }, { status });
    expect(await provider(reply(200)).validateKey('k')).toEqual({ ok: true });
    expect(await provider(reply(401, 'invalid_api_key')).validateKey('k')).toMatchObject({ ok: false, message: expect.stringMatching(/does not recognise/) });
    expect(await provider(reply(401, 'missing_permissions')).validateKey('k')).toMatchObject({ ok: false, message: expect.stringMatching(/Voices \(read\)/) });
    expect(await provider(async () => { throw new TypeError('Failed to fetch'); }).validateKey('k')).toMatchObject({ ok: false, message: expect.stringMatching(/Could not reach/) });
  });

  it('getUsage returns null for a key without user_read (what the spike key gets)', async () => {
    const p = provider(async () =>
      Response.json(
        { detail: { type: 'authentication_error', code: 'unauthorized', status: 'missing_permissions', message: 'The API key you used is missing the permission user_read to execute this operation.' } },
        { status: 401 },
      ),
    );
    expect(await p.getUsage!()).toBeNull();
  });

  it('getUsage maps the subscription when allowed', async () => {
    const p = provider(async () => Response.json({ tier: 'creator', character_count: 90000, character_limit: 500000, next_character_count_reset_unix: 1767225600 }));
    expect(await p.getUsage!()).toEqual({ used: 90000, limit: 500000, unit: 'credits', resetsAt: 1767225600000 });
  });

  it('listVoices follows next_page_token and caches until refresh', async () => {
    const all = voicesFixture();
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      urls.push(url);
      const token = new URL(url).searchParams.get('next_page_token');
      const page = token ? 1 : 0;
      const voices = all.slice(page * 10, page * 10 + 10);
      return Response.json({ voices, has_more: page === 0, total_count: 20, next_page_token: page === 0 ? 'tok' : null });
    };
    const p = provider(fetchImpl);
    const voices = await p.listVoices();
    expect(voices.length).toBe(20);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain('next_page_token=tok');
    await p.listVoices();
    expect(urls).toHaveLength(2);
    await p.listVoices({ refresh: true });
    expect(urls).toHaveLength(4);
  });

  it('fetchAllVoices stops at maxPages', async () => {
    const fetchImpl = async () => Response.json({ voices: [voicesFixture()[0]], has_more: true, total_count: 99, next_page_token: 'again' });
    const v = await fetchAllVoices({ apiKey: KEY, fetch: fetchImpl }, { maxPages: 3 });
    expect(v).toHaveLength(3);
  });

  it('listStyles returns the bundled tag catalog', async () => {
    const cat = await provider(vi.fn()).listStyles('any');
    expect(cat).toMatchObject({ source: 'bundled', fetchedAt: 42 });
  });

  it('declares its host permission and capabilities', () => {
    const p = provider(vi.fn());
    expect(p.capabilities).toMatchObject({
      timing: 'char',
      streaming: true,
      styleKind: 'tags',
      maxCharsPerRequest: 4900,
      requiresHostPermission: ['https://api.elevenlabs.io/*'],
    });
  });
});
