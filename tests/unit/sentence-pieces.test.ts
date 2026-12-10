import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SentenceEngine } from '@/shared/player/engine';
import { GroupSpeaker } from '@/shared/player/group-speaker';
import type { FrameToPage } from '@/shared/player/protocol';
import { PieceSpeaker, splitSentence, splitSentences } from '@/shared/player/sentence-pieces';
import { FakeAudio, fakeSynthesizer, flush } from './player-fakes';

describe('splitSentence', () => {
  it('leaves short sentences alone', () => {
    expect(splitSentence('One two.', 20)).toEqual([{ offset: 0, text: 'One two.' }]);
  });

  it('cuts after a space near the limit, and the pieces rebuild the sentence', () => {
    const sentence = 'alpha beta gamma delta epsilon zeta eta theta';
    const pieces = splitSentence(sentence, 16);
    expect(pieces.every((p) => p.text.length <= 16)).toBe(true);
    expect(pieces.map((p) => p.text).join('')).toBe(sentence);
    expect(pieces[0]).toEqual({ offset: 0, text: 'alpha beta ' });
    for (const p of pieces) expect(sentence.slice(p.offset, p.offset + p.text.length)).toBe(p.text);
  });

  it('cuts a word with no spaces at the limit without splitting a surrogate pair', () => {
    const pieces = splitSentence(`${'a'.repeat(9)}😀${'b'.repeat(10)}`, 10);
    expect(pieces.map((p) => p.text)).toEqual(['a'.repeat(9), `😀${'b'.repeat(8)}`, 'bb']);
  });
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('PieceSpeaker with GroupSpeaker', () => {
  const LONG = 'aaaa bbbb cccc dddd eeee ffff gggg';
  const SENTENCES = ['Short one.', LONG, 'Last one.'];

  function setup() {
    const synth = fakeSynthesizer();
    const audios: FakeAudio[] = [];
    const pieces = splitSentences(SENTENCES, 15);
    const speaker = new PieceSpeaker(
      pieces,
      new GroupSpeaker({
        sentences: pieces.map((p) => p.text),
        synthesize: synth.synthesize,
        createAudio: () => {
          const audio = new FakeAudio();
          audios.push(audio);
          return audio;
        },
        createObjectURL: () => 'blob:x',
        revokeObjectURL: () => {},
        maxChars: 15,
      }),
    );
    const events: FrameToPage[] = [];
    const engine = new SentenceEngine((m) => events.push(m), () => speaker);
    engine.load({ sentences: SENTENCES, driver: 'webspeech', lang: 'en' });
    events.length = 0;
    return { synth, audios, engine, events, pieces };
  }

  const progress = (events: FrameToPage[]) =>
    events.flatMap((e) => {
      if (e.type === 'sentence-start') return [`s${e.index}`];
      if (e.type === 'word-boundary') return [`w${e.index}:${e.charIndex}`];
      if (e.type === 'ended') return ['ended'];
      return [];
    });

  it('never sends more than maxChars, and reports one sentence with sentence-relative words', async () => {
    const { synth, audios, engine, events, pieces } = setup();
    expect(pieces.map((p) => p.sentence)).toEqual([0, 1, 1, 1, 2]);
    engine.play();

    // Answer every request as it comes and play each audio to its end.
    for (let i = 0; i < 20 && engine.state === 'playing'; i++) {
      for (let c = 0; c < synth.calls.length; c++) {
        if (!synth.calls[c]!.signal.aborted) synth.answer(c);
      }
      await flush();
      const audio = audios.find((a) => !a.paused);
      if (audio) {
        // marksFor gives 0.1 s per char, so this passes every word.
        for (let t = 0.1; t < 2; t += 0.1) audio.advance(t);
        audio.finish();
      }
      await flush();
    }

    expect(synth.calls.every((c) => c.text.length <= 15)).toBe(true);
    const log = progress(events);
    // Sentence 1 starts once, even though three requests carry it.
    expect(log.filter((e) => e === 's1')).toHaveLength(1);
    // Its words keep offsets into the whole sentence.
    expect(log.filter((e) => e.startsWith('w1:'))).toEqual(
      [...LONG.matchAll(/\S+/g)].map((m) => `w1:${m.index}`),
    );
    expect(log.at(-1)).toBe('ended');
    expect(log.filter((e) => e.startsWith('s'))).toEqual(['s0', 's1', 's2']);
  });

  it('resumes a paused long sentence at the piece it stopped in', async () => {
    const { synth, audios, engine, events } = setup();
    engine.play();
    const answerAll = () => {
      for (let c = 0; c < synth.calls.length; c++) if (!synth.calls[c]!.signal.aborted) synth.answer(c);
    };
    // Play sentence 0, then the first piece of sentence 1.
    for (let i = 0; i < 2; i++) {
      answerAll();
      await flush();
      const audio = audios.find((a) => !a.paused)!;
      audio.advance(100);
      audio.finish();
    }
    answerAll();
    await flush();
    const playing = audios.find((a) => !a.paused)!;
    playing.advance(0.2);
    // Now inside the second piece of sentence 1, which starts at char 15.
    expect(progress(events).at(-1)).toBe('w1:15');
    const requests = synth.calls.length;

    engine.pause();
    events.length = 0;
    engine.play();
    await flush();

    // Same audio, no new request, and the sentence resumes in that piece.
    expect(synth.calls.length).toBe(requests);
    expect(playing.paused).toBe(false);
    expect(progress(events)).toEqual(['s1', 'w1:15']);
  });
});
