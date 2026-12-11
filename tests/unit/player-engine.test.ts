import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SentenceEngine } from '@/shared/player/engine';
import type { FrameToPage } from '@/shared/player/protocol';
import {
  TimerSpeaker,
  WebSpeechSpeaker,
  pickVoice,
  wordLengthAt,
  type SpeakCallbacks,
  type SentenceSpeaker,
} from '@/shared/player/speakers';

/** Speaker that the test drives by hand. */
class ManualSpeaker implements SentenceSpeaker {
  calls: string[] = [];
  current: SpeakCallbacks | null = null;
  speak(text: string, cb: SpeakCallbacks) {
    this.calls.push(text);
    this.current = cb;
  }
  cancel() {
    this.current = null;
  }
  /** Starts and finishes the current sentence. */
  finish() {
    const cb = this.current!;
    cb.onStart();
    cb.onEnd();
  }
}

function setup(sentences = ['One.', 'Two.', 'Three.']) {
  const events: FrameToPage[] = [];
  const speaker = new ManualSpeaker();
  const engine = new SentenceEngine((m) => events.push(m), () => speaker);
  engine.load({ sentences, driver: 'timer', lang: 'en' });
  return { engine, speaker, events };
}

describe('SentenceEngine', () => {
  it('speaks every sentence in order, then ends', () => {
    const { engine, speaker, events } = setup();
    engine.play();
    speaker.finish();
    speaker.finish();
    speaker.finish();

    expect(speaker.calls).toEqual(['One.', 'Two.', 'Three.']);
    expect(events).toEqual([
      { type: 'state', state: 'playing' },
      { type: 'sentence-start', index: 0 },
      { type: 'sentence-start', index: 1 },
      { type: 'sentence-start', index: 2 },
      { type: 'state', state: 'ended' },
      { type: 'ended' },
    ]);
  });

  it('forwards word boundaries with the sentence index', () => {
    const { engine, speaker, events } = setup();
    engine.play();
    speaker.current!.onStart();
    speaker.current!.onBoundary(0, 3);
    expect(events.at(-1)).toEqual({ type: 'word-boundary', index: 0, charIndex: 0, charLength: 3 });
  });

  it('pauses and restarts the current sentence on play', () => {
    const { engine, speaker, events } = setup();
    engine.play();
    speaker.finish();
    engine.pause();
    expect(engine.state).toBe('paused');
    expect(speaker.current).toBeNull();

    engine.play();
    expect(speaker.calls).toEqual(['One.', 'Two.', 'Two.']);
    expect(events.filter((e) => e.type === 'state').map((e) => e.state)).toEqual([
      'playing',
      'paused',
      'playing',
    ]);
  });

  it('plays from the first sentence, then resumes where it paused', () => {
    const { engine, speaker } = setup();
    engine.play();
    expect(speaker.calls).toEqual(['One.']);
    speaker.finish();
    engine.pause();
    expect(engine.state).toBe('paused');
    expect(engine.index).toBe(1);
    engine.play();
    expect(speaker.calls).toEqual(['One.', 'Two.', 'Two.']);
  });

  it('replays from the start after it ends', () => {
    const { engine, speaker } = setup(['Only.']);
    engine.play();
    speaker.finish();
    expect(engine.state).toBe('ended');
    engine.play();
    expect(speaker.calls).toEqual(['Only.', 'Only.']);
  });

  it('reports speaker errors and retries the failed sentence on the next play', () => {
    const { engine, speaker, events } = setup();
    engine.play();
    speaker.finish();
    speaker.current!.onError('speech-timeout', 'no start');
    expect(events.slice(-2)).toEqual([
      { type: 'error', code: 'speech-timeout', message: 'no start' },
      { type: 'state', state: 'error' },
    ]);
    engine.play();
    expect(engine.state).toBe('playing');
    expect(speaker.calls).toEqual(['One.', 'Two.', 'Two.']);
  });

  it('seeks: cancels the current sentence and plays from the new one', () => {
    const { engine, speaker, events } = setup();
    engine.play();
    const first = speaker.current!;
    engine.seek(2);
    // The cancelled sentence's callbacks are gone.
    expect(speaker.current).not.toBe(first);
    expect(engine.index).toBe(2);
    speaker.finish();

    expect(speaker.calls).toEqual(['One.', 'Three.']);
    expect(events.filter((e) => e.type === 'sentence-start')).toEqual([{ type: 'sentence-start', index: 2 }]);
    expect(engine.state).toBe('ended');
  });

  it('seeks without playing, then plays from there', () => {
    const { engine, speaker, events } = setup();
    engine.seek(1, false);
    expect(engine.state).toBe('paused');
    expect(speaker.calls).toEqual([]);
    expect(events.at(-1)).toEqual({ type: 'state', state: 'paused' });

    engine.play();
    expect(speaker.calls).toEqual(['Two.']);
  });

  it('plays from the seek target after speech was refused', () => {
    const { engine, speaker } = setup();
    engine.seek(2);
    // Chrome refuses speech before the frame has had a click.
    speaker.current!.onError('speech-error', 'not-allowed');
    expect(engine.state).toBe('error');
    engine.play();
    expect(speaker.calls).toEqual(['Three.', 'Three.']);
  });

  it('ignores out-of-range seeks and errors when nothing is loaded', () => {
    const { engine, speaker } = setup();
    engine.seek(3);
    engine.seek(-1);
    engine.seek(1.5);
    expect(speaker.calls).toEqual([]);
    expect(engine.state).toBe('idle');

    const events: FrameToPage[] = [];
    const empty = new SentenceEngine((m) => events.push(m), () => speaker);
    empty.seek(0);
    expect(events[0]).toMatchObject({ type: 'error', code: 'not-loaded' });
  });

  it('pauses through the speaker\'s pause when it has one', () => {
    const { engine, speaker } = setup();
    const pause = vi.fn();
    Object.assign(speaker, { pause });
    engine.play();
    engine.pause();
    expect(pause).toHaveBeenCalledTimes(1);
    expect(speaker.current).not.toBeNull();
    expect(engine.state).toBe('paused');
  });

  it('errors when nothing is loaded or the driver is missing', () => {
    const events: FrameToPage[] = [];
    const engine = new SentenceEngine((m) => events.push(m), () => null);
    engine.play();
    expect(events[0]).toMatchObject({ type: 'error', code: 'not-loaded' });
    engine.load({ sentences: ['A.'], driver: 'webspeech', lang: 'en' });
    expect(events).toContainEqual(expect.objectContaining({ code: 'speech-unsupported' }));
  });
});

describe('TimerSpeaker', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('paces start, word boundaries and end by length', () => {
    const log: string[] = [];
    const speaker = new TimerSpeaker({ msPerChar: 10 });
    speaker.speak('Hi there.', {
      onStart: () => log.push('start'),
      onBoundary: (i, n) => log.push(`word ${i}+${n}`),
      onEnd: () => log.push('end'),
      onError: () => log.push('error'),
    });
    vi.advanceTimersByTime(50);
    expect(log).toEqual(['start', 'word 0+2', 'word 3+5']);
    vi.advanceTimersByTime(50);
    expect(log.at(-1)).toBe('end');
  });

  it('paces at the rate it was given', () => {
    const log: string[] = [];
    const speaker = new TimerSpeaker({ msPerChar: 10, rate: 2 });
    speaker.speak('Hi there.', {
      onStart: () => log.push('start'),
      onBoundary: (i, n) => log.push(`word ${i}+${n}`),
      onEnd: () => log.push('end'),
      onError: () => log.push('error'),
    });
    // 9 chars at 5ms each.
    vi.advanceTimersByTime(44);
    expect(log).toEqual(['start', 'word 0+2', 'word 3+5']);
    vi.advanceTimersByTime(1);
    expect(log.at(-1)).toBe('end');
  });

  it('keeps the words already read and paces the rest at a new rate', () => {
    const log: string[] = [];
    // 'One two three four.': words at 0, 4, 8 and 14, 19 chars.
    const speaker = new TimerSpeaker({ msPerChar: 10 });
    speaker.speak('One two three four.', {
      onStart: () => log.push('start'),
      onBoundary: (i) => log.push(`word ${i}`),
      onEnd: () => log.push('end'),
      onError: () => log.push('error'),
    });
    vi.advanceTimersByTime(50);
    expect(log).toEqual(['start', 'word 0', 'word 4']);
    // 5 chars covered; the other 14 take 5ms each at 2x.
    speaker.setRate(2);
    vi.advanceTimersByTime(15);
    expect(log).toEqual(['start', 'word 0', 'word 4', 'word 8']);
    vi.advanceTimersByTime(30);
    expect(log).toEqual(['start', 'word 0', 'word 4', 'word 8', 'word 14']);
    vi.advanceTimersByTime(25);
    // No word twice and no second start.
    expect(log).toEqual(['start', 'word 0', 'word 4', 'word 8', 'word 14', 'end']);
  });

  it('fires nothing after cancel', () => {
    const onEnd = vi.fn();
    const speaker = new TimerSpeaker({ msPerChar: 10 });
    speaker.speak('Hello.', { onStart: vi.fn(), onBoundary: vi.fn(), onEnd, onError: vi.fn() });
    speaker.cancel();
    vi.runAllTimers();
    expect(onEnd).not.toHaveBeenCalled();
  });
});

/** Minimal speechSynthesis with utterances the test fires events on. */
function fakeSpeech(initialVoices: Partial<SpeechSynthesisVoice>[] = []) {
  let voices = initialVoices;
  class Utterance extends EventTarget {
    lang = '';
    rate = 1;
    voice: SpeechSynthesisVoice | null = null;
    constructor(public text: string) {
      super();
    }
  }
  const spoken: Utterance[] = [];
  const synth = Object.assign(new EventTarget(), {
    getVoices: () => voices as SpeechSynthesisVoice[],
    speak: vi.fn((u: Utterance) => void spoken.push(u)),
    cancel: vi.fn(),
  });
  const fire = (u: Utterance, type: string, init: Record<string, unknown> = {}) =>
    u.dispatchEvent(Object.assign(new Event(type), init));
  /** Replaces the voice list and fires `voiceschanged`, as Firefox does after loading. */
  const loadVoices = (next: Partial<SpeechSynthesisVoice>[]) => {
    voices = next;
    synth.dispatchEvent(new Event('voiceschanged'));
  };
  return {
    synth: synth as unknown as SpeechSynthesis,
    Utterance: Utterance as unknown as typeof SpeechSynthesisUtterance,
    spoken,
    fire,
    loadVoices,
    raw: synth,
  };
}

function recorder() {
  const log: string[] = [];
  const cb: SpeakCallbacks = {
    onStart: () => log.push('start'),
    onBoundary: (i, n) => log.push(`word ${i}+${n}`),
    onEnd: () => log.push('end'),
    onError: (code, message) => log.push(`${code} ${message}`),
  };
  return { log, cb };
}

const EN_VOICE = { name: 'En', lang: 'en-US', default: true };

describe('WebSpeechSpeaker', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('maps utterance events and picks a matching voice', () => {
    const speech = fakeSpeech([
      { name: 'Fr', lang: 'fr-FR', default: true },
      { name: 'En', lang: 'en-GB', default: false },
    ]);
    const speaker = new WebSpeechSpeaker(speech.synth, speech.Utterance, { lang: 'en' });
    const { log, cb } = recorder();
    speaker.speak('Hello world.', cb);
    const [u] = speech.spoken;

    expect(u!.voice?.name).toBe('En');
    speech.fire(u!, 'start');
    speech.fire(u!, 'boundary', { name: 'word', charIndex: 6, charLength: 0 });
    speech.fire(u!, 'end');
    expect(log).toEqual(['start', 'word 6+5', 'end']);
  });

  it('speaks at the rate it was given', () => {
    const speech = fakeSpeech([EN_VOICE]);
    const speaker = new WebSpeechSpeaker(speech.synth, speech.Utterance, { lang: 'en', rate: 1.5 });
    speaker.speak('One.', recorder().cb);
    expect(speech.spoken[0]!.rate).toBe(1.5);
  });

  it('restarts mid-sentence at a new rate from the word being spoken', () => {
    const speech = fakeSpeech([EN_VOICE]);
    const speaker = new WebSpeechSpeaker(speech.synth, speech.Utterance, { lang: 'en' });
    const { log, cb } = recorder();
    speaker.speak('One two three four.', cb);
    const [first] = speech.spoken;
    speech.fire(first!, 'start');
    speech.fire(first!, 'boundary', { name: 'word', charIndex: 0, charLength: 3 });
    speech.fire(first!, 'boundary', { name: 'word', charIndex: 4, charLength: 3 });

    speaker.setRate(2);
    expect(speech.raw.cancel).toHaveBeenCalledTimes(1);
    const second = speech.spoken[1]!;
    expect(second.text).toBe('two three four.');
    expect(second.rate).toBe(2);
    // The cancelled utterance's late events don't count.
    speech.fire(first!, 'error', { error: 'interrupted' });
    speech.fire(first!, 'boundary', { name: 'word', charIndex: 8, charLength: 5 });
    speech.fire(first!, 'end');

    // Offsets stay relative to the whole sentence, and start doesn't repeat.
    speech.fire(second, 'start');
    speech.fire(second, 'boundary', { name: 'word', charIndex: 0, charLength: 3 });
    speech.fire(second, 'boundary', { name: 'word', charIndex: 4, charLength: 5 });
    speech.fire(second, 'end');
    expect(log).toEqual(['start', 'word 0+3', 'word 4+3', 'word 4+3', 'word 8+5', 'end']);

    // A second change restarts from the last word again, after the first restart.
    speaker.speak('Five six.', cb);
    const third = speech.spoken[2]!;
    speech.fire(third, 'boundary', { name: 'word', charIndex: 5, charLength: 3 });
    speaker.setRate(0.5);
    expect(speech.spoken[3]!.text).toBe('six.');
    expect(speech.spoken[3]!.rate).toBe(0.5);
    speech.fire(speech.spoken[3]!, 'boundary', { name: 'word', charIndex: 0, charLength: 3 });
    expect(log.at(-1)).toBe('word 5+3');
  });

  it('applies a new rate before speech starts, and does nothing with no sentence', () => {
    const speech = fakeSpeech([EN_VOICE]);
    const speaker = new WebSpeechSpeaker(speech.synth, speech.Utterance, { lang: 'en' });
    speaker.setRate(2);
    expect(speech.spoken).toHaveLength(0);
    expect(speech.raw.cancel).not.toHaveBeenCalled();
    speaker.speak('One.', recorder().cb);
    expect(speech.spoken[0]!.rate).toBe(2);
    // Same rate again: no restart.
    speaker.setRate(2);
    expect(speech.spoken).toHaveLength(1);
  });

  it('uses the new rate for a sentence still waiting for voices', async () => {
    const speech = fakeSpeech([]);
    const speaker = new WebSpeechSpeaker(speech.synth, speech.Utterance, { lang: 'en', voiceWaitMs: 1000 });
    speaker.speak('One.', recorder().cb);
    speaker.setRate(1.25);
    expect(speech.spoken).toHaveLength(0);
    speech.loadVoices([EN_VOICE]);
    await vi.advanceTimersByTimeAsync(0);
    expect(speech.spoken).toHaveLength(1);
    expect(speech.spoken[0]!.rate).toBe(1.25);
    expect(speech.spoken[0]!.voice?.name).toBe('En');
  });

  it('ignores events from a cancelled utterance', () => {
    const speech = fakeSpeech([EN_VOICE]);
    const speaker = new WebSpeechSpeaker(speech.synth, speech.Utterance, { lang: 'en' });
    const { log, cb } = recorder();
    speaker.speak('One.', cb);
    const [u] = speech.spoken;
    speech.fire(u!, 'start');
    speaker.cancel();
    speech.fire(u!, 'error', { error: 'interrupted' });
    speech.fire(u!, 'end');

    expect(speech.raw.cancel).toHaveBeenCalledTimes(1);
    expect(log).toEqual(['start']);
  });

  it('reports a timeout when speech never starts', () => {
    const speech = fakeSpeech([EN_VOICE]);
    const speaker = new WebSpeechSpeaker(speech.synth, speech.Utterance, {
      lang: 'en',
      startTimeoutMs: 1000,
    });
    const { log, cb } = recorder();
    speaker.speak('One.', cb);
    vi.advanceTimersByTime(1000);
    expect(log).toEqual(['speech-timeout speechSynthesis did not start']);
  });

  it('reports engine errors such as synthesis-failed', () => {
    const speech = fakeSpeech([EN_VOICE]);
    const speaker = new WebSpeechSpeaker(speech.synth, speech.Utterance, { lang: 'en' });
    const { log, cb } = recorder();
    speaker.speak('One.', cb);
    speech.fire(speech.spoken[0]!, 'error', { error: 'synthesis-failed' });
    vi.advanceTimersByTime(10_000);
    expect(log).toEqual(['speech-error synthesis-failed']);
  });

  it('speaks at once when the voices are already loaded', () => {
    const speech = fakeSpeech([EN_VOICE]);
    const speaker = new WebSpeechSpeaker(speech.synth, speech.Utterance, { lang: 'en' });
    speaker.speak('One.', recorder().cb);

    expect(speech.spoken).toHaveLength(1);
    expect(speech.spoken[0]!.voice?.name).toBe('En');
  });

  it('waits for voiceschanged so the first sentence gets the matched voice', async () => {
    const speech = fakeSpeech();
    const speaker = new WebSpeechSpeaker(speech.synth, speech.Utterance, { lang: 'en' });
    const { log, cb } = recorder();
    speaker.speak('One.', cb);
    await vi.advanceTimersByTimeAsync(200);
    speech.loadVoices([
      { name: 'Fr', lang: 'fr-FR', default: true },
      { name: 'En', lang: 'en-GB', default: false },
    ]);
    await vi.advanceTimersByTimeAsync(0);

    expect(speech.spoken).toHaveLength(1);
    expect(speech.spoken[0]!.voice?.name).toBe('En');
    speech.fire(speech.spoken[0]!, 'start');
    expect(log).toEqual(['start']);

    // The voice stays for the session even if the list changes again.
    speech.loadVoices([{ name: 'Other', lang: 'en-US', default: true }]);
    speaker.speak('Two.', cb);
    expect(speech.spoken[1]!.voice?.name).toBe('En');
  });

  it('speaks with the default voice when no voices arrive in time', async () => {
    const speech = fakeSpeech();
    const speaker = new WebSpeechSpeaker(speech.synth, speech.Utterance, {
      lang: 'en',
      startTimeoutMs: 1000,
      voiceWaitMs: 1500,
    });
    const { log, cb } = recorder();
    speaker.speak('One.', cb);
    await vi.advanceTimersByTimeAsync(1499);
    expect(speech.spoken).toHaveLength(0);
    // The voice wait doesn't count towards the start timeout.
    expect(log).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(speech.spoken).toHaveLength(1);
    expect(speech.spoken[0]!.voice).toBeNull();

    await vi.advanceTimersByTimeAsync(1000);
    expect(log).toEqual(['speech-timeout speechSynthesis did not start']);

    // Later sentences don't wait again.
    speaker.speak('Two.', cb);
    expect(speech.spoken).toHaveLength(2);
  });

  it('picks up voices that arrive after the wait, without waiting again', async () => {
    const speech = fakeSpeech();
    const speaker = new WebSpeechSpeaker(speech.synth, speech.Utterance, {
      lang: 'en',
      voiceWaitMs: 1500,
    });
    const { cb } = recorder();
    speaker.speak('One.', cb);
    await vi.advanceTimersByTimeAsync(1500);
    expect(speech.spoken[0]!.voice).toBeNull();

    speech.loadVoices([
      { name: 'Fr', lang: 'fr-FR', default: true },
      { name: 'En', lang: 'en-GB', default: false },
    ]);
    speaker.speak('Two.', cb);
    expect(speech.spoken).toHaveLength(2);
    expect(speech.spoken[1]!.voice?.name).toBe('En');

    // Once a matching voice is picked, it stays for the session.
    speech.loadVoices([{ name: 'Other', lang: 'en-US', default: true }]);
    speaker.speak('Three.', cb);
    expect(speech.spoken[2]!.voice?.name).toBe('En');
  });

  it('drops a sentence cancelled while it waits for voices', async () => {
    const speech = fakeSpeech();
    const speaker = new WebSpeechSpeaker(speech.synth, speech.Utterance, { lang: 'en' });
    const { log, cb } = recorder();
    speaker.speak('One.', cb);
    speaker.speak('Two.', cb);
    speaker.cancel();
    speaker.speak('Three.', cb);
    speech.loadVoices([EN_VOICE]);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(speech.spoken.map((u) => u.text)).toEqual(['Three.']);
    expect(log).toEqual(['speech-timeout speechSynthesis did not start']);
  });
});

describe('speaker helpers', () => {
  it('prefers the default voice for the language', () => {
    const voices = [
      { name: 'A', lang: 'en-US', default: false },
      { name: 'B', lang: 'en_GB', default: true },
    ] as SpeechSynthesisVoice[];
    expect(pickVoice(voices, 'en-US')?.name).toBe('B');
    expect(pickVoice(voices, 'de')).toBeNull();
  });

  it('uses the preferred voice when it speaks the language', () => {
    const voices = [
      { name: 'A', lang: 'en-US', default: true, voiceURI: 'urn:a' },
      { name: 'B', lang: 'en-GB', default: false, voiceURI: 'urn:b' },
      { name: 'C', lang: 'de-DE', default: false, voiceURI: 'urn:c' },
    ] as SpeechSynthesisVoice[];
    expect(pickVoice(voices, 'en-US', 'urn:b')?.name).toBe('B');
    expect(pickVoice(voices, 'en-US', 'urn:c')?.name).toBe('A');
    expect(pickVoice(voices, 'en-US', 'urn:gone')?.name).toBe('A');
    expect(pickVoice(voices, 'en-US', null)?.name).toBe('A');
  });

  it('measures the word at an index without trailing punctuation', () => {
    expect(wordLengthAt('Hello, world.', 0)).toBe(5);
    expect(wordLengthAt('Hello, world.', 7)).toBe(5);
    expect(wordLengthAt('Hello', 9)).toBe(0);
  });
});
