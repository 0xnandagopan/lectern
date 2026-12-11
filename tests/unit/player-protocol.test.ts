import { describe, expect, it } from 'vitest';
import {
  CONNECT_TYPE,
  MAX_FRAME_SIZE,
  MAX_SENTENCES,
  MAX_SENTENCE_LENGTH,
  PLAYER_SIZE,
  PROTOCOL_VERSION,
  isHello,
  parseConnect,
  parseFrameToPage,
  parsePageToFrame,
} from '@/shared/player/protocol';

const NONCE = '0123456789abcdef0123456789abcdef';

describe('handshake messages', () => {
  it('accepts a well-formed hello and connect', () => {
    expect(isHello({ type: 'lectern:hello', protocol: PROTOCOL_VERSION })).toBe(true);
    expect(parseConnect({ type: CONNECT_TYPE, protocol: PROTOCOL_VERSION, nonce: NONCE })).toEqual({
      type: CONNECT_TYPE,
      protocol: PROTOCOL_VERSION,
      nonce: NONCE,
    });
  });

  it('rejects other versions, short nonces and junk', () => {
    expect(isHello({ type: 'lectern:hello', protocol: 2 })).toBe(false);
    expect(parseConnect({ type: CONNECT_TYPE, protocol: 2, nonce: NONCE })).toBeNull();
    expect(parseConnect({ type: CONNECT_TYPE, protocol: PROTOCOL_VERSION, nonce: 'short' })).toBeNull();
    expect(parseConnect('lectern:connect')).toBeNull();
    expect(parseConnect(null)).toBeNull();
  });
});

describe('parsePageToFrame', () => {
  it('accepts commands and a load', () => {
    expect(parsePageToFrame({ type: 'play' })).toEqual({ type: 'play' });
    expect(parsePageToFrame({ type: 'pause', extra: 1 })).toEqual({ type: 'pause' });
    expect(
      parsePageToFrame({ type: 'load', sentences: ['A.', 'B.'], lang: 'en', driver: 'timer', msPerChar: 20 }),
    ).toEqual({ type: 'load', sentences: ['A.', 'B.'], lang: 'en', driver: 'timer', msPerChar: 20 });
    expect(parsePageToFrame({ type: 'probe', name: 'audio' })).toEqual({ type: 'probe', name: 'audio' });
    expect(parsePageToFrame({ type: 'pointer-away', x: 1 })).toEqual({ type: 'pointer-away' });
    expect(parsePageToFrame({ type: 'seek', index: 12, play: true, extra: 1 })).toEqual({
      type: 'seek',
      index: 12,
      play: true,
    });
  });

  it('rejects bad seeks', () => {
    expect(parsePageToFrame({ type: 'seek', index: -1, play: true })).toBeNull();
    expect(parsePageToFrame({ type: 'seek', index: 1.5, play: true })).toBeNull();
    expect(parsePageToFrame({ type: 'seek', index: '3', play: true })).toBeNull();
    expect(parsePageToFrame({ type: 'seek', index: MAX_SENTENCES, play: true })).toBeNull();
    expect(parsePageToFrame({ type: 'seek', index: 3 })).toBeNull();
    expect(parsePageToFrame({ type: 'seek', index: 3, play: 'yes' })).toBeNull();
  });

  it('accepts a load at the limits and rejects one past them', () => {
    const load = { type: 'load', lang: 'en', driver: 'timer' };
    expect(parsePageToFrame({ ...load, sentences: Array(MAX_SENTENCES).fill('A.') })).not.toBeNull();
    expect(parsePageToFrame({ ...load, sentences: Array(MAX_SENTENCES + 1).fill('A.') })).toBeNull();
    expect(parsePageToFrame({ ...load, sentences: ['x'.repeat(MAX_SENTENCE_LENGTH)] })).not.toBeNull();
  });

  it('rejects bad loads and unknown types', () => {
    const load = { type: 'load', sentences: ['A.'], lang: 'en', driver: 'webspeech' };
    expect(parsePageToFrame({ ...load, sentences: 'A.' })).toBeNull();
    expect(parsePageToFrame({ ...load, sentences: [1] })).toBeNull();
    expect(parsePageToFrame({ ...load, driver: 'elevenlabs' })).toBeNull();
    expect(parsePageToFrame({ ...load, msPerChar: -1 })).toBeNull();
    expect(parsePageToFrame({ ...load, sentences: ['x'.repeat(10_001)] })).toBeNull();
    expect(parsePageToFrame({ type: 'probe', name: 'eval' })).toBeNull();
    // There is no Stop: Play resumes, and the page removes the frame to end.
    expect(parsePageToFrame({ type: 'stop' })).toBeNull();
        expect(parsePageToFrame([{ type: 'play' }])).toBeNull();
  });
});

describe('parseFrameToPage', () => {
  it('accepts every event type', () => {
    const events = [
      { type: 'ready', protocol: PROTOCOL_VERSION },
      { type: 'state', state: 'playing' },
      { type: 'sentence-start', index: 2 },
      { type: 'word-boundary', index: 2, charIndex: 5, charLength: 4 },
      { type: 'ended' },
      { type: 'error', code: 'speech-timeout', message: 'no start' },
      { type: 'probe-result', name: 'fetch', result: '{}' },
      { type: 'resize', width: 203, height: 189, expanded: true },
    ];
    for (const event of events) expect(parseFrameToPage(event)).toEqual(event);
  });

  it('rejects bad indexes, states and codes', () => {
    expect(parseFrameToPage({ type: 'sentence-start', index: -1 })).toBeNull();
    expect(parseFrameToPage({ type: 'sentence-start', index: 1.5 })).toBeNull();
    expect(parseFrameToPage({ type: 'word-boundary', index: 0, charIndex: '3', charLength: 1 })).toBeNull();
    expect(parseFrameToPage({ type: 'state', state: 'buffering' })).toBeNull();
    expect(parseFrameToPage({ type: 'error', code: 'oops', message: '' })).toBeNull();
    expect(parseFrameToPage({ type: 'ready', protocol: 0 })).toBeNull();
  });

  it('keeps a resize between the bar and the largest frame', () => {
    const resize = (width: unknown, height: unknown, expanded: unknown = false) =>
      parseFrameToPage({ type: 'resize', width, height, expanded });
    expect(resize(PLAYER_SIZE.width, PLAYER_SIZE.height)).not.toBeNull();
    expect(resize(MAX_FRAME_SIZE.width, MAX_FRAME_SIZE.height)).not.toBeNull();
    expect(resize(PLAYER_SIZE.width - 1, PLAYER_SIZE.height)).toBeNull();
    expect(resize(PLAYER_SIZE.width, PLAYER_SIZE.height - 1)).toBeNull();
    expect(resize(MAX_FRAME_SIZE.width + 1, PLAYER_SIZE.height)).toBeNull();
    expect(resize(PLAYER_SIZE.width, MAX_FRAME_SIZE.height + 1)).toBeNull();
    expect(resize(200.5, 100)).toBeNull();
    expect(resize('200', 100)).toBeNull();
    expect(resize(200, 100, 'yes')).toBeNull();
  });
});
