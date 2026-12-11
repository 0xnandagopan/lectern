/**
 * Messages between the content script (page side) and the player frame.
 *
 * Handshake:
 * 1. The content script loads `player.html#<nonce>` in an iframe.
 * 2. The frame posts `HelloMessage` to its parent window.
 * 3. The content script accepts a hello only from an extension origin it
 *    expects, and answers that window with a `ConnectMessage` carrying the
 *    nonce and one MessagePort, addressed to the hello's origin.
 * 4. The frame accepts the first connect whose nonce matches its URL hash,
 *    replies `ready` on the port, and talks only over the port afterwards.
 *
 * Both sides check every message against these shapes and drop anything else
 * (architecture.md §7).
 */

export const PROTOCOL_VERSION = 1;
export const HELLO_TYPE = 'lectern:hello';
export const CONNECT_TYPE = 'lectern:connect';

/**
 * Load limits. The page side splits a sentence longer than
 * `MAX_SENTENCE_LENGTH` into pieces and stops at `MAX_SENTENCES`, so a long
 * article never sends a load the frame would drop.
 */
export const MAX_SENTENCES = 50_000;
export const MAX_SENTENCE_LENGTH = 10_000;
const MAX_TEXT_FIELD = 2_000;

/** The player bar, from the design. The iframe is this size at rest. */
export const PLAYER_SIZE = { width: 185, height: 80 } as const;
/**
 * Largest iframe the frame may ask for, to show the speed menu or a message
 * above the bar. A transparent iframe still blocks clicks on the page under
 * it, so the host never grows it past this.
 */
export const MAX_FRAME_SIZE = { width: 220, height: 240 } as const;

export interface HelloMessage {
  type: typeof HELLO_TYPE;
  protocol: typeof PROTOCOL_VERSION;
}

export interface ConnectMessage {
  type: typeof CONNECT_TYPE;
  protocol: typeof PROTOCOL_VERSION;
  nonce: string;
}

/**
 * `webspeech` asks for real speech: the frame uses the provider from the
 * user's settings (ElevenLabs when it is chosen and a key is saved) and
 * falls back to the browser's speech. The name predates provider settings.
 * `timer` is a silent stand-in that paces sentences by length (tests, demos).
 */
export type DriverName = 'webspeech' | 'timer';

/** Spike probes. The frame answers them in e2e builds only. */
export type ProbeName = 'audio' | 'speech' | 'fetch' | 'idb-write' | 'idb-read' | 'layout' | 'playback' | 'rates';

export type PageToFrame =
  | {
      type: 'load';
      sentences: string[];
      lang: string;
      driver: DriverName;
      /** Timer driver pace. Ignored by Web Speech. */
      msPerChar?: number;
    }
  | { type: 'play' }
  /** Jump to sentence `index` and play from there, or wait there when `play` is false. */
  | { type: 'seek'; index: number; play: boolean }
  | { type: 'pause' }
  /**
   * The pointer is on the page, outside the player. Chromium doesn't always
   * tell an extension frame that the pointer left it.
   */
  | { type: 'pointer-away' }
  | { type: 'probe'; name: ProbeName; arg?: string };

export type PlayerState = 'idle' | 'playing' | 'paused' | 'ended' | 'error';

export type PlayerErrorCode =
  | 'not-loaded'
  | 'speech-unsupported'
  | 'speech-error'
  | 'speech-timeout'
  // A provider such as ElevenLabs failed. The frame pauses and offers the browser voice.
  | 'provider-key-missing'
  | 'provider-auth'
  | 'provider-permission'
  | 'provider-quota'
  | 'provider-network'
  | 'provider-error'
  // The browser blocked or failed audio playback in the frame.
  | 'audio-blocked'
  | 'audio-error';

export type FrameToPage =
  | { type: 'ready'; protocol: typeof PROTOCOL_VERSION }
  | { type: 'state'; state: PlayerState }
  | { type: 'sentence-start'; index: number }
  | { type: 'word-boundary'; index: number; charIndex: number; charLength: number }
  | { type: 'ended' }
  | { type: 'error'; code: PlayerErrorCode; message: string }
  /**
   * The size the iframe should have, in CSS px, anchored at the bottom
   * right. `expanded` is true while the bar shows its side controls, so the
   * host can fit its backdrop to what is visible.
   */
  | { type: 'resize'; width: number; height: number; expanded: boolean }
  | { type: 'probe-result'; name: ProbeName; result: string };

const DRIVERS: readonly string[] = ['webspeech', 'timer'] satisfies DriverName[];
const PROBES: readonly string[] = [
  'audio',
  'speech',
  'fetch',
  'idb-write',
  'idb-read',
  'layout',
  'playback',
  'rates',
] satisfies ProbeName[];
const STATES: readonly string[] = [
  'idle',
  'playing',
  'paused',
  'ended',
  'error',
] satisfies PlayerState[];
const ERROR_CODES: readonly string[] = [
  'not-loaded',
  'speech-unsupported',
  'speech-error',
  'speech-timeout',
  'provider-key-missing',
  'provider-auth',
  'provider-permission',
  'provider-quota',
  'provider-network',
  'provider-error',
  'audio-blocked',
  'audio-error',
] satisfies PlayerErrorCode[];

type Fields = Record<string, unknown>;

function asObject(data: unknown): Fields | null {
  return typeof data === 'object' && data !== null && !Array.isArray(data)
    ? (data as Fields)
    : null;
}

function isIndex(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isWithin(value: unknown, min: number, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

function isShortString(value: unknown, max = MAX_TEXT_FIELD): value is string {
  return typeof value === 'string' && value.length <= max;
}

export function isHello(data: unknown): data is HelloMessage {
  const m = asObject(data);
  return m != null && m.type === HELLO_TYPE && m.protocol === PROTOCOL_VERSION;
}

export function parseConnect(data: unknown): ConnectMessage | null {
  const m = asObject(data);
  if (!m || m.type !== CONNECT_TYPE || m.protocol !== PROTOCOL_VERSION) return null;
  if (!isShortString(m.nonce, 128) || m.nonce.length < 16) return null;
  return { type: CONNECT_TYPE, protocol: PROTOCOL_VERSION, nonce: m.nonce };
}

export function parsePageToFrame(data: unknown): PageToFrame | null {
  const m = asObject(data);
  if (!m) return null;
  switch (m.type) {
    case 'play':
    case 'pause':
    case 'pointer-away':
      return { type: m.type };
    case 'seek':
      return isIndex(m.index) && m.index < MAX_SENTENCES && typeof m.play === 'boolean'
        ? { type: 'seek', index: m.index, play: m.play }
        : null;
    case 'load': {
      const { sentences, lang, driver, msPerChar } = m;
      if (!Array.isArray(sentences) || sentences.length > MAX_SENTENCES) return null;
      if (!sentences.every((s) => isShortString(s, MAX_SENTENCE_LENGTH))) return null;
      if (!isShortString(lang, 35) || typeof driver !== 'string' || !DRIVERS.includes(driver)) {
        return null;
      }
      if (msPerChar !== undefined && !(typeof msPerChar === 'number' && msPerChar > 0 && msPerChar <= 1000)) {
        return null;
      }
      return {
        type: 'load',
        sentences: [...(sentences as string[])],
        lang,
        driver: driver as DriverName,
        ...(msPerChar === undefined ? {} : { msPerChar }),
      };
    }
    case 'probe': {
      if (typeof m.name !== 'string' || !PROBES.includes(m.name)) return null;
      if (m.arg !== undefined && !isShortString(m.arg)) return null;
      return {
        type: 'probe',
        name: m.name as ProbeName,
        ...(m.arg === undefined ? {} : { arg: m.arg as string }),
      };
    }
    default:
      return null;
  }
}

export function parseFrameToPage(data: unknown): FrameToPage | null {
  const m = asObject(data);
  if (!m) return null;
  switch (m.type) {
    case 'ready':
      return m.protocol === PROTOCOL_VERSION ? { type: 'ready', protocol: PROTOCOL_VERSION } : null;
    case 'state':
      return typeof m.state === 'string' && STATES.includes(m.state)
        ? { type: 'state', state: m.state as PlayerState }
        : null;
    case 'sentence-start':
      return isIndex(m.index) ? { type: 'sentence-start', index: m.index } : null;
    case 'word-boundary':
      return isIndex(m.index) && isIndex(m.charIndex) && isIndex(m.charLength)
        ? { type: 'word-boundary', index: m.index, charIndex: m.charIndex, charLength: m.charLength }
        : null;
    case 'ended':
      return { type: 'ended' };
    case 'error':
      return typeof m.code === 'string' && ERROR_CODES.includes(m.code) && isShortString(m.message)
        ? { type: 'error', code: m.code as PlayerErrorCode, message: m.message }
        : null;
    case 'resize':
      return isWithin(m.width, PLAYER_SIZE.width, MAX_FRAME_SIZE.width) &&
        isWithin(m.height, PLAYER_SIZE.height, MAX_FRAME_SIZE.height) &&
        typeof m.expanded === 'boolean'
        ? { type: 'resize', width: m.width, height: m.height, expanded: m.expanded }
        : null;
    case 'probe-result':
      return typeof m.name === 'string' && PROBES.includes(m.name) && isShortString(m.result, 20_000)
        ? { type: 'probe-result', name: m.name as ProbeName, result: m.result }
        : null;
    default:
      return null;
  }
}
