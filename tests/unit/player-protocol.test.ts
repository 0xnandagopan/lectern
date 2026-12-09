import { describe, expect, it } from 'vitest';
import {
  CONNECT_TYPE,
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
  });

  it('rejects bad loads and unknown types', () => {
    const load = { type: 'load', sentences: ['A.'], lang: 'en', driver: 'webspeech' };
    expect(parsePageToFrame({ ...load, sentences: 'A.' })).toBeNull();
    expect(parsePageToFrame({ ...load, sentences: [1] })).toBeNull();
    expect(parsePageToFrame({ ...load, driver: 'elevenlabs' })).toBeNull();
    expect(parsePageToFrame({ ...load, msPerChar: -1 })).toBeNull();
    expect(parsePageToFrame({ ...load, sentences: ['x'.repeat(10_001)] })).toBeNull();
    expect(parsePageToFrame({ type: 'probe', name: 'eval' })).toBeNull();
    expect(parsePageToFrame({ type: 'seek' })).toBeNull();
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
});
