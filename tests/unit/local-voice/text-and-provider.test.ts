import { describe, expect, it, vi } from 'vitest';
import { classifyProviderError } from '@/shared/player/provider-errors';
import { MODEL_VARIANTS, formatSize, localLanguageFor, variantBytes } from '@/shared/providers/local/catalog';
import { LocalVoiceError, codeForEngineError } from '@/shared/providers/local/errors';
import { LOCAL_CAPABILITIES, createLocalProvider, localVoices } from '@/shared/providers/local/provider';
import { MAX_MODEL_CHARS, chunkForModel, prepareText } from '@/shared/providers/local/text';

describe('prepareText', () => {
  it('normalizes punctuation the way the model was trained and adds the language tag', () => {
    expect(prepareText('“Don’t stop,” she said — e.g., now', 'en')).toBe(`<en>"Don't stop," she said - for example, now.</en>`);
    expect(prepareText('Mail me @ home  ', 'en')).toBe('<en>Mail me at home.</en>');
    expect(prepareText('Already ends?', 'fr')).toBe('<fr>Already ends?</fr>');
  });

  it('returns null when nothing speakable is left', () => {
    expect(prepareText('🎉 🎉', 'en')).toBeNull();
    expect(prepareText('  — ', 'en')).toBeNull();
  });
});

describe('chunkForModel', () => {
  it('keeps short text whole and joins sentences up to the limit', () => {
    expect(chunkForModel('One. Two.')).toEqual(['One. Two.']);
    const sentence = `${'word '.repeat(30).trim()}.`;
    const chunks = chunkForModel(Array(5).fill(sentence).join(' '));
    expect(chunks.every((c) => c.length <= MAX_MODEL_CHARS)).toBe(true);
    expect(chunks.join(' ')).toBe(Array(5).fill(sentence).join(' '));
  });

  it('splits a sentence that is too long at a comma, else at a space', () => {
    const long = `${'a'.repeat(200)}, ${'b'.repeat(200)}.`;
    expect(chunkForModel(long)).toEqual([`${'a'.repeat(200)},`, `${'b'.repeat(200)}.`]);
    const spaces = Array(80).fill('word').join(' ');
    expect(chunkForModel(spaces).every((c) => c.length <= MAX_MODEL_CHARS && !c.startsWith(' '))).toBe(true);
  });
});

describe('catalog', () => {
  it('maps page languages to the five the model reads', () => {
    expect(localLanguageFor('en-US')).toBe('en');
    expect(localLanguageFor('pt_BR')).toBe('pt');
    expect(localLanguageFor('ko')).toBe('ko');
    expect(localLanguageFor('de')).toBeNull();
    expect(localLanguageFor('')).toBeNull();
  });

  it('pins every file by commit, size and SHA-256', () => {
    for (const variant of Object.values(MODEL_VARIANTS)) {
      for (const file of variant.files) {
        expect(file.url).toMatch(/^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//);
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(file.bytes).toBeGreaterThan(0);
      }
    }
    expect(formatSize(variantBytes(MODEL_VARIANTS.compact))).toBe('73 MB');
    expect(formatSize(variantBytes(MODEL_VARIANTS.full))).toBe('267 MB');
    expect([formatSize(17_750), formatSize(999_499), formatSize(999_500)]).toEqual(['18 kB', '999 kB', '1 MB']);
  });
});

describe('local provider', () => {
  it('returns WAV audio and no timings, for the page language', async () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1]);
    const client = { synthesize: vi.fn(async () => ({ samples, sampleRate: 44_100 })) };
    const provider = createLocalProvider({ client, lang: 'en-GB' });
    const signal = new AbortController().signal;
    const result = await provider.synthesize({ text: 'Hi.', voiceId: 'M2', style: {}, signal });

    expect(client.synthesize).toHaveBeenCalledWith('Hi.', { lang: 'en', voiceId: 'M2', signal });
    expect(result.mimeType).toBe('audio/wav');
    expect(await result.timings).toBeNull();
    const bytes = new Uint8Array(await (result.audio as Blob).arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('RIFF');
    expect(bytes.length).toBe(44 + samples.length * 2);
    expect(new DataView(bytes.buffer).getUint32(24, true)).toBe(44_100);
  });

  it("refuses a language the model can't read", async () => {
    const client = { synthesize: vi.fn() };
    const provider = createLocalProvider({ client, lang: 'ja' });
    await expect(
      provider.synthesize({ text: 'こんにちは', voiceId: 'F1', style: {}, signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'unsupported-text' });
    expect(client.synthesize).not.toHaveBeenCalled();
  });

  it('lists ten voices and needs no host permission', () => {
    expect(localVoices().map((v) => v.name)).toContain('F1 (female)');
    expect(localVoices()).toHaveLength(10);
    expect(LOCAL_CAPABILITIES).toMatchObject({ timing: 'none', requiresHostPermission: [], outputFormats: ['wav'] });
  });
});

describe('errors', () => {
  it('sorts engine failures into codes', () => {
    expect(codeForEngineError(new RangeError('WebAssembly.Memory(): could not allocate memory'))).toBe('out-of-memory');
    expect(codeForEngineError(new Error('no available backend found. ERR: [wasm] CompileError'))).toBe('wasm-unavailable');
    expect(codeForEngineError(new Error('something else'))).toBe('engine-failed');
    expect(codeForEngineError(new LocalVoiceError('model-missing', 'x'))).toBe('model-missing');
  });

  it('pauses the player with the message, without retrying', () => {
    const failure = classifyProviderError(new LocalVoiceError('model-missing', 'The built-in voice is not downloaded.'));
    expect(failure).toEqual({ code: 'provider-error', message: 'The built-in voice is not downloaded.', retryable: false });
  });
});
