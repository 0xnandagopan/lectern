import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SentenceEngine } from '@/shared/player/engine';
import { GroupSpeaker, providerSynthesizer, type GroupSpeakerOptions } from '@/shared/player/group-speaker';
import { classifyProviderError } from '@/shared/player/provider-errors';
import type { FrameToPage } from '@/shared/player/protocol';
import type { SpeakCallbacks } from '@/shared/player/speakers';
import { MissingKeyError, createElevenLabsProvider } from '@/shared/providers/elevenlabs/adapter';
import { ElevenLabsError, type FetchLike } from '@/shared/providers/elevenlabs/api';
import { FakeAudio, fakeSynthesizer, flush } from './player-fakes';

const SENTENCES = ['One two.', 'Three four.', 'Five six.'];

function setup(sentences: string[] = SENTENCES, options: Partial<GroupSpeakerOptions> & { playError?: () => Error } = {}) {
  const synth = fakeSynthesizer();
  const audios: FakeAudio[] = [];
  const created: string[] = [];
  const revoked: string[] = [];
  const speaker = new GroupSpeaker({
    sentences,
    synthesize: synth.synthesize,
    createAudio: () => {
      const audio = new FakeAudio();
      if (options.playError) audio.playError = options.playError();
      audios.push(audio);
      return audio;
    },
    createObjectURL: () => {
      created.push(`blob:${created.length}`);
      return created.at(-1)!;
    },
    revokeObjectURL: (url) => revoked.push(url),
    retryDelaysMs: [10, 20],
    ...options,
  });
  const events: FrameToPage[] = [];
  const engine = new SentenceEngine((m) => events.push(m), () => speaker);
  engine.load({ sentences, driver: 'webspeech', lang: 'en' });
  events.length = 0;
  return { synth, audios, speaker, engine, events, created, revoked };
}

/** Sentence and word events only. */
function progress(events: FrameToPage[]): string[] {
  return events.flatMap((e) => {
    if (e.type === 'sentence-start') return [`s${e.index}`];
    if (e.type === 'word-boundary') return [`w${e.index}:${e.charIndex}+${e.charLength}`];
    if (e.type === 'ended' || e.type === 'error') return [e.type === 'error' ? `error:${e.code}` : 'ended'];
    return [];
  });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('GroupSpeaker playback', () => {
  it('starts with one sentence, prefetches the rest, and maps timings across groups', async () => {
    const { synth, audios, engine, events } = setup();
    engine.play();

    // The first group is the first sentence alone; the next one is fetched at once.
    expect(synth.calls.map((c) => c.text)).toEqual(['One two.', 'Three four. Five six.']);

    synth.answer(0);
    await flush();
    expect(audios[0]!.playCalls).toBe(1);
    expect(progress(events)).toEqual(['s0', 'w0:0+3']);

    audios[0]!.advance(0.45);
    expect(progress(events).at(-1)).toBe('w0:4+3');

    // The first group ends before the second is ready: the speaker waits.
    audios[0]!.finish();
    expect(progress(events).at(-1)).toBe('w0:4+3');
    synth.answer(1);
    await flush();
    expect(audios[1]!.currentTime).toBe(0);
    expect(progress(events).slice(3)).toEqual(['s1', 'w1:0+5']);

    audios[1]!.advance(0.65);
    // "Five" starts at char 12 of the group, 1.2 s, which is sentence 2's first audio.
    audios[1]!.advance(1.25);
    audios[1]!.advance(1.75);
    expect(progress(events).slice(5)).toEqual(['w1:6+4', 's2', 'w2:0+4', 'w2:5+3']);

    audios[1]!.finish();
    expect(progress(events).at(-1)).toBe('ended');
    expect(engine.state).toBe('ended');
    // Everything came from the two requests.
    expect(synth.calls).toHaveLength(2);
  });

  it('reports only the latest word when a tick comes late', async () => {
    const { synth, audios, engine, events } = setup(['One two three four.']);
    engine.play();
    synth.answer(0);
    await flush();
    audios[0]!.advance(1.5);
    expect(progress(events)).toEqual(['s0', 'w0:0+3', 'w0:14+4']);
  });

  it('checks the position on a timer as well as on timeupdate', async () => {
    const { synth, audios, engine, events } = setup(['One two.']);
    engine.play();
    synth.answer(0);
    await flush();
    audios[0]!.currentTime = 0.45;
    await vi.advanceTimersByTimeAsync(50);
    expect(progress(events)).toEqual(['s0', 'w0:0+3', 'w0:4+3']);
  });

  it('fetches one group ahead as playback moves on', async () => {
    const sentences = ['Aa.', 'Bb.', 'Cc.', 'Dd.'];
    const { synth, audios, engine } = setup(sentences, { maxChars: 3 });
    engine.play();
    expect(synth.calls.map((c) => c.text)).toEqual(['Aa.', 'Bb.']);
    synth.answer(0);
    synth.answer(1);
    await flush();
    audios[0]!.finish();
    await flush();
    expect(synth.calls.map((c) => c.text)).toEqual(['Aa.', 'Bb.', 'Cc.']);
  });

  it('fetches two groups ahead with lookahead 2, and keeps both through pruning', async () => {
    const sentences = ['Aa.', 'Bb.', 'Cc.', 'Dd.', 'Ee.'];
    const { synth, audios, engine } = setup(sentences, { maxChars: 0, lookahead: 2 });
    engine.play();
    expect(synth.calls.map((c) => c.text)).toEqual(['Aa.', 'Bb.', 'Cc.']);
    synth.answer(0);
    await flush();
    // Sentence 0 plays while 1 and 2 are still being made: neither is aborted.
    expect(synth.calls.slice(1).map((c) => c.signal.aborted)).toEqual([false, false]);
    synth.answer(1);
    synth.answer(2);
    await flush();
    audios[0]!.finish();
    await flush();
    expect(synth.calls.map((c) => c.text)).toEqual(['Aa.', 'Bb.', 'Cc.', 'Dd.']);
    expect(audios[1]!.playCalls).toBe(1);
  });

  it('waits for the duration when the provider gave no timings', async () => {
    const { synth, audios, engine, events } = setup(['One.', 'Two.']);
    engine.play();
    synth.answer(0, null);
    await flush();
    expect(audios[0]!.playCalls).toBe(0);
    audios[0]!.duration = 1;
    audios[0]!.emit('loadedmetadata');
    await flush();
    expect(audios[0]!.playCalls).toBe(1);
    expect(progress(events)).toEqual(['s0']);
  });

  it('starts and ends sentences with no speakable text at once', async () => {
    const { synth, engine, events } = setup(['  ', 'Two.']);
    engine.play();
    expect(synth.calls.map((c) => c.text)).toEqual(['Two.']);
    await flush();
    expect(progress(events)).toEqual(['s0']);
  });
});

describe('GroupSpeaker rate', () => {
  it('plays every group at the rate it was given, after the source resets it', async () => {
    const { synth, audios, engine } = setup(SENTENCES, { rate: 2 });
    engine.play();
    synth.answer(0);
    synth.answer(1);
    await flush();
    expect(audios.map((a) => [a.playbackRate, a.defaultPlaybackRate])).toEqual([
      [2, 2],
      [2, 2],
    ]);
  });

  it('changes the rate of the playing and the prefetched audio live, and keeps the words in step', async () => {
    const { synth, audios, speaker, engine, events } = setup();
    engine.play();
    synth.answer(0);
    synth.answer(1);
    await flush();
    audios[0]!.advance(0.1);
    expect(progress(events)).toEqual(['s0', 'w0:0+3']);

    speaker.setRate(1.5);
    expect(audios.map((a) => [a.playbackRate, a.defaultPlaybackRate])).toEqual([
      [1.5, 1.5],
      [1.5, 1.5],
    ]);
    // Words follow the media clock, which the rate drives, so the same
    // currentTime maps to the same word at any rate.
    audios[0]!.advance(0.45);
    expect(progress(events).at(-1)).toBe('w0:4+3');
    audios[0]!.finish();
    await flush();
    expect(audios[1]!.playbackRate).toBe(1.5);
    expect(progress(events)).toContain('s1');
  });
});

describe('GroupSpeaker cancel, pause and seek', () => {
  it('aborts every request in flight on pause, and on load', async () => {
    const { synth, engine } = setup();
    engine.play();
    engine.pause();
    expect(synth.calls.map((c) => c.signal.aborted)).toEqual([true, true]);

    engine.play();
    engine.load({ sentences: SENTENCES, driver: 'webspeech', lang: 'en' });
    expect(synth.calls.slice(2).map((c) => c.signal.aborted)).toEqual([true, true]);
  });

  it('fires no callbacks after cancel, even when the request lands later', async () => {
    const { synth, speaker, audios } = setup();
    const cb: SpeakCallbacks = { onStart: vi.fn(), onBoundary: vi.fn(), onEnd: vi.fn(), onError: vi.fn() };
    speaker.speak('One two.', cb, 0);
    synth.answer(0);
    speaker.cancel();
    await flush();
    expect(audios[0]?.playCalls ?? 0).toBe(0);
    expect(cb.onStart).not.toHaveBeenCalled();
    expect(cb.onError).not.toHaveBeenCalled();
  });

  it('cancels mid-sentence: the audio pauses and later ticks do nothing', async () => {
    const { synth, audios, speaker } = setup();
    const cb: SpeakCallbacks = { onStart: vi.fn(), onBoundary: vi.fn(), onEnd: vi.fn(), onError: vi.fn() };
    speaker.speak('One two.', cb, 0);
    synth.answer(0);
    await flush();
    expect(cb.onStart).toHaveBeenCalledTimes(1);
    speaker.cancel();
    expect(audios[0]!.paused).toBe(true);
    audios[0]!.advance(0.5);
    audios[0]!.finish();
    await vi.advanceTimersByTimeAsync(200);
    expect(cb.onBoundary).toHaveBeenCalledTimes(1);
    expect(cb.onEnd).not.toHaveBeenCalled();
  });

  it('pause keeps the fetched audio and resumes where it stopped', async () => {
    const { synth, audios, engine, events } = setup();
    engine.play();
    synth.answer(0);
    await flush();
    audios[0]!.advance(0.45);
    engine.pause();

    expect(audios[0]!.paused).toBe(true);
    // The prefetch in flight is aborted.
    expect(synth.calls[1]!.signal.aborted).toBe(true);

    engine.play();
    await flush();
    // No new request for the first group; the second is fetched again.
    expect(synth.calls.map((c) => c.text)).toEqual(['One two.', 'Three four. Five six.', 'Three four. Five six.']);
    expect(audios).toHaveLength(1);
    expect(audios[0]!.currentTime).toBe(0.45);
    expect(audios[0]!.playCalls).toBe(2);
    expect(progress(events).slice(-2)).toEqual(['s0', 'w0:4+3']);
  });

  it('seeks into a fetched group without synthesizing again', async () => {
    const { synth, audios, speaker, engine } = setup();
    engine.play();
    synth.answer(0);
    synth.answer(1);
    await flush();
    audios[0]!.finish();
    await flush();
    expect(audios[1]!.paused).toBe(false);

    // What a seek does: cancel, then speak the target sentence.
    speaker.cancel();
    const cb: SpeakCallbacks = { onStart: vi.fn(), onBoundary: vi.fn(), onEnd: vi.fn(), onError: vi.fn() };
    speaker.speak('Five six.', cb, 2);
    await flush();
    expect(synth.calls).toHaveLength(2);
    // A little before "Five" (1.2 s), not before the end of "four" (1.0 s).
    expect(audios[1]!.currentTime).toBeCloseTo(1.0, 5);
    audios[1]!.advance(1.21);
    expect(cb.onStart).toHaveBeenCalledTimes(1);
    expect(cb.onBoundary).toHaveBeenCalledWith(0, 4);

    // Back to the first group, which is still cached.
    speaker.cancel();
    speaker.speak('One two.', cb, 0);
    await flush();
    expect(synth.calls).toHaveLength(2);
    expect(audios[0]!.currentTime).toBe(0);
    expect(audios[0]!.playCalls).toBe(2);
  });

  it('seeking into a group still in flight aborts it and regroups from the new sentence', async () => {
    const sentences = ['One two.', 'Three four.', 'Five six.', 'Seven eight.'];
    const { synth, audios, speaker, engine } = setup(sentences);
    engine.play();
    synth.answer(0);
    await flush();
    expect(synth.calls[1]!.text).toBe('Three four. Five six. Seven eight.');

    // SentenceEngine.seek (m1/whole-article) cancels, then speaks the target.
    speaker.cancel();
    const cb: SpeakCallbacks = { onStart: vi.fn(), onBoundary: vi.fn(), onEnd: vi.fn(), onError: vi.fn() };
    speaker.speak('Five six.', cb, 2);

    expect(synth.calls[1]!.signal.aborted).toBe(true);
    expect(audios[0]!.paused).toBe(true);
    // A quick first group at the target, then the rest of the article.
    expect(synth.calls.slice(2).map((c) => c.text)).toEqual(['Five six.', 'Seven eight.']);
    synth.answer(2);
    await flush();
    expect(cb.onStart).toHaveBeenCalledTimes(1);
    expect(cb.onBoundary).toHaveBeenCalledWith(0, 4);
  });

  it('engine.seek mid-group aborts the in-flight and prefetched requests and plays from the target', async () => {
    const sentences = ['One two.', 'Three four.', 'Five six.', 'Seven eight.', 'Nine ten.', 'Eleven.'];
    const { synth, audios, engine, events } = setup(sentences);
    engine.play();
    synth.answer(0);
    await flush();
    // Sentence 0 plays; the group after it is still loading.
    audios[0]!.advance(0.1);
    engine.seek(4);
    expect(synth.calls[1]!.signal.aborted).toBe(true);
    expect(audios[0]!.paused).toBe(true);
    engine.seek(2);
    // The group requested for the first seek is dropped as well.
    expect(synth.calls.slice(2, 4).every((c) => c.signal.aborted)).toBe(true);
    expect(synth.calls.slice(4).map((c) => c.text)).toEqual(['Five six.', 'Seven eight. Nine ten. Eleven.']);

    events.length = 0;
    synth.answer(4);
    await flush();
    expect(progress(events)).toEqual(['s2', 'w2:0+4']);
  });

  it('frees object URLs on dispose', async () => {
    const { synth, speaker, engine, created, revoked } = setup();
    engine.play();
    synth.answer(0);
    synth.answer(1);
    await flush();
    speaker.dispose();
    expect(created).toHaveLength(2);
    expect(revoked.sort()).toEqual([...created].sort());
  });
});

describe('GroupSpeaker errors', () => {
  it('reports a rejected key as provider-auth', async () => {
    const { synth, engine, events } = setup();
    engine.play();
    synth.calls[0]!.reject(new ElevenLabsError(401, 'invalid_api_key', 'ElevenLabs HTTP 401 (invalid_api_key)'));
    await flush();
    expect(progress(events)).toEqual(['error:provider-auth']);
    expect(events.find((e) => e.type === 'error')).toMatchObject({ message: 'ElevenLabs rejected your key.' });
  });

  it('reports a missing key without retrying', async () => {
    const { synth, engine, events } = setup();
    engine.play();
    synth.calls[0]!.reject(new MissingKeyError());
    await vi.advanceTimersByTimeAsync(100);
    expect(synth.calls).toHaveLength(2);
    expect(progress(events)).toEqual(['error:provider-key-missing']);
  });

  it('retries a network error with backoff, then gives up', async () => {
    const { synth, engine, events } = setup(['One two.']);
    engine.play();
    synth.calls[0]!.reject(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(10);
    expect(synth.calls).toHaveLength(2);
    synth.calls[1]!.reject(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(20);
    expect(synth.calls).toHaveLength(3);
    synth.calls[2]!.reject(new TypeError('Failed to fetch'));
    await flush();
    expect(progress(events)).toEqual(['error:provider-network']);
  });

  it('plays after a retry succeeds', async () => {
    const { synth, audios, engine, events } = setup(['One two.']);
    engine.play();
    synth.calls[0]!.reject(new ElevenLabsError(503, undefined, 'ElevenLabs HTTP 503'));
    await vi.advanceTimersByTimeAsync(10);
    synth.answer(1);
    await flush();
    expect(audios[0]!.playCalls).toBe(1);
    expect(progress(events)).toEqual(['s0', 'w0:0+3']);
  });

  it('says to click Play when the browser blocks autoplay', async () => {
    const { synth, engine, events } = setup(['One.'], {
      playError: () => new DOMException("play() failed because the user didn't interact", 'NotAllowedError'),
    });
    engine.play();
    synth.answer(0);
    await flush();
    expect(events.find((e) => e.type === 'error')).toMatchObject({
      code: 'audio-blocked',
      message: 'Click Play in the player to start the audio.',
    });
  });

  it('reports audio that fails to play', async () => {
    const { synth, audios, engine, events } = setup(['One.']);
    engine.play();
    synth.answer(0);
    await flush();
    audios[0]!.emit('error');
    expect(progress(events)).toEqual(['s0', 'w0:0+3', 'error:audio-error']);
  });

  it('fetches a failed prefetch again when playback reaches it', async () => {
    const { synth, audios, engine, events } = setup();
    engine.play();
    synth.answer(0);
    synth.calls[1]!.reject(new ElevenLabsError(400, 'bad_request', 'ElevenLabs HTTP 400'));
    await flush();
    audios[0]!.finish();
    await flush();
    // Sentence 1 alone first, for a quick start, then the rest.
    expect(synth.calls.slice(2).map((c) => c.text)).toEqual(['Three four.', 'Five six.']);
    synth.answer(2);
    await flush();
    expect(progress(events)).toContain('s1');
  });
});

describe('classifyProviderError', () => {
  it('maps provider failures to player codes', () => {
    const cases: Array<[unknown, string | null, boolean?]> = [
      [new DOMException('x', 'AbortError'), null],
      [new MissingKeyError(), 'provider-key-missing', false],
      [new ElevenLabsError(401, 'invalid_api_key', ''), 'provider-auth', false],
      [new ElevenLabsError(401, 'missing_permissions', ''), 'provider-permission', false],
      [new ElevenLabsError(401, 'quota_exceeded', ''), 'provider-quota', false],
      [new ElevenLabsError(429, 'too_many_concurrent_requests', ''), 'provider-quota', true],
      [new ElevenLabsError(502, undefined, ''), 'provider-network', true],
      [new ElevenLabsError(404, 'voice_not_found', 'ElevenLabs HTTP 404 (voice_not_found)'), 'provider-error', false],
      [new TypeError('Failed to fetch'), 'provider-network', true],
    ];
    for (const [error, code, retryable] of cases) {
      const failure = classifyProviderError(error);
      expect(failure?.code ?? null, String(error)).toBe(code);
      if (failure) expect(failure.retryable).toBe(retryable);
    }
  });
});

describe('providerSynthesizer', () => {
  it('reads the ElevenLabs stream into one Blob and word marks', async () => {
    vi.useRealTimers();
    const text = 'Hi there.';
    const alignment = {
      characters: [...text],
      character_start_times_seconds: [...text].map((_, i) => i * 0.1),
      character_end_times_seconds: [...text].map((_, i) => (i + 1) * 0.1),
    };
    const body = [
      { audio_base64: btoa('ab'), alignment, normalized_alignment: null },
      { audio_base64: btoa('cd'), alignment: null, normalized_alignment: null },
    ]
      .map((c) => JSON.stringify(c))
      .join('\n');
    const fetch = vi.fn<FetchLike>(async () => new Response(body, { status: 200 }));
    const provider = createElevenLabsProvider({ getApiKey: async () => 'sk_test_fake', fetch });
    const synthesize = providerSynthesizer(provider, { voiceId: 'v1', modelId: 'eleven_flash_v2_5' });

    const { blob, marks } = await synthesize(text, new AbortController().signal);

    expect(blob.type).toBe('audio/mpeg');
    expect(await blob.text()).toBe('abcd');
    expect(marks?.map((m) => text.slice(m.start, m.end))).toEqual(['Hi', 'there']);
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toMatchObject({ text, model_id: 'eleven_flash_v2_5' });
  });
});
