import { describe, expect, it, vi } from 'vitest';
import { SentenceEngine } from '@/shared/player/engine';
import type { FrameToPage } from '@/shared/player/protocol';
import type { SentenceSpeaker, SpeakCallbacks } from '@/shared/player/speakers';
import {
  LOCAL_LANGUAGE_NOTICE,
  NO_KEY_NOTICE,
  NO_LOCAL_MODEL_NOTICE,
  SwitchableSpeaker,
  UNTRUSTED_NOTICE,
  chooseVoice,
  voiceLabel,
} from '@/shared/player/voice-choice';
import { DEFAULT_SETTINGS, type Settings } from '@/shared/settings/settings';

const ELEVENLABS: Settings = {
  ...DEFAULT_SETTINGS,
  provider: 'elevenlabs',
  elevenlabs: { voiceId: 'voice1', modelId: 'eleven_flash_v2_5' },
  webspeech: { voiceURI: 'urn:voice:b' },
};

describe('chooseVoice', () => {
  it('uses ElevenLabs only when the settings pick it and a key is saved', () => {
    expect(chooseVoice(ELEVENLABS, true)).toEqual({ kind: 'elevenlabs', voiceId: 'voice1', modelId: 'eleven_flash_v2_5' });
    expect(chooseVoice(ELEVENLABS, false)).toEqual({ kind: 'webspeech', voiceURI: 'urn:voice:b', notice: NO_KEY_NOTICE });
    expect(chooseVoice({ ...ELEVENLABS, provider: 'webspeech' }, true)).toEqual({ kind: 'webspeech', voiceURI: 'urn:voice:b' });
    // A player that Lectern's content script did not open never uses the key.
    expect(chooseVoice(ELEVENLABS, true, false)).toEqual({ kind: 'webspeech', voiceURI: 'urn:voice:b', notice: UNTRUSTED_NOTICE });
  });

  it('uses the built-in voice when it is chosen, downloaded and reads the page language', () => {
    const local: Settings = { ...ELEVENLABS, provider: 'local', local: { voiceId: 'M2' } };
    const browserVoice = { kind: 'webspeech', voiceURI: 'urn:voice:b' };
    expect(chooseVoice(local, false, true, { installed: true, lang: 'en-GB' })).toEqual({ kind: 'local', voiceId: 'M2' });
    expect(chooseVoice(local, false, true, { installed: true, lang: 'pt-BR' })).toEqual({ kind: 'local', voiceId: 'M2' });
    expect(chooseVoice(local, false, true, { installed: false, lang: 'en' })).toEqual({ ...browserVoice, notice: NO_LOCAL_MODEL_NOTICE });
    expect(chooseVoice(local, false, true, { installed: true, lang: 'ja' })).toEqual({ ...browserVoice, notice: LOCAL_LANGUAGE_NOTICE });
    expect(chooseVoice(local, false, false, { installed: true, lang: 'en' })).toEqual({ ...browserVoice, notice: UNTRUSTED_NOTICE });
    // The ElevenLabs key plays no part.
    expect(chooseVoice(local, true, true, { installed: true, lang: 'en' }).kind).toBe('local');
  });

  it('labels the choice for the player', () => {
    expect(voiceLabel(chooseVoice(ELEVENLABS, true))).toBe('ElevenLabs');
    expect(voiceLabel(chooseVoice(DEFAULT_SETTINGS, false))).toBe('Browser voice');
    expect(voiceLabel({ kind: 'local', voiceId: 'F1' })).toBe('Built-in voice');
  });
});

class ManualSpeaker implements SentenceSpeaker {
  current: SpeakCallbacks | null = null;
  indexes: Array<number | undefined> = [];
  cancel = vi.fn(() => {
    this.current = null;
  });
  dispose = vi.fn();
  speak(_text: string, cb: SpeakCallbacks, index?: number) {
    this.indexes.push(index);
    this.current = cb;
  }
}

describe('SwitchableSpeaker', () => {
  function setup() {
    const first = new ManualSpeaker();
    const onRecoverable = vi.fn();
    const events: FrameToPage[] = [];
    const speaker = new SwitchableSpeaker(first, onRecoverable);
    const engine = new SentenceEngine((m) => events.push(m), () => speaker);
    engine.load({ sentences: ['One.', 'Two.'], driver: 'webspeech', lang: 'en' });
    return { first, onRecoverable, events, speaker, engine };
  }

  it('passes the sentence index through', () => {
    const { first, engine } = setup();
    engine.play();
    first.current!.onStart();
    first.current!.onEnd();
    expect(first.indexes).toEqual([0, 1]);
  });

  it('hands provider errors to the frame and keeps the engine playing', () => {
    const { first, onRecoverable, engine, events } = setup();
    engine.play();
    first.current!.onError('provider-auth', 'ElevenLabs rejected your key.');
    expect(onRecoverable).toHaveBeenCalledWith('provider-auth', 'ElevenLabs rejected your key.');
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(engine.state).toBe('playing');
  });

  it('lets other errors through to the engine', () => {
    const { first, onRecoverable, engine } = setup();
    engine.play();
    first.current!.onError('speech-timeout', 'no start');
    expect(onRecoverable).not.toHaveBeenCalled();
    expect(engine.state).toBe('error');
  });

  it('swaps the voice mid-article and continues from the same sentence', () => {
    const { first, speaker, engine } = setup();
    engine.play();
    first.current!.onStart();
    first.current!.onEnd();
    engine.pause();

    const second = new ManualSpeaker();
    speaker.replace(second);
    expect(first.cancel).toHaveBeenCalled();
    expect(first.dispose).toHaveBeenCalledTimes(1);

    engine.play();
    expect(second.indexes).toEqual([1]);
  });

  it('pauses through the inner pause when there is one', () => {
    const { first, speaker } = setup();
    const pause = vi.fn();
    Object.assign(first, { pause });
    speaker.pause();
    expect(pause).toHaveBeenCalled();
    expect(first.cancel).not.toHaveBeenCalled();
  });
});
