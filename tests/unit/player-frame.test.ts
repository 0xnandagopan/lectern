// @vitest-environment-options {"settings":{"enableIframePageLoading":true}}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acceptConnection } from '@/shared/player/frame-client';
import { PLAYER_HOST_TAG, mountPlayerFrame } from '@/shared/player/frame-host';
import { makeToneWav } from '@/shared/player/probes';
import { CONNECT_TYPE, HELLO_TYPE, PROTOCOL_VERSION } from '@/shared/player/protocol';

const NONCE = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const EXT_ORIGIN = 'chrome-extension://abcdefghijklmnop';

/** A window-like object for the frame side of the handshake. */
function fakeFrameWindow(hash = `#${NONCE}`) {
  const target = new EventTarget();
  const parent = { postMessage: vi.fn() };
  const win = Object.assign(target, {
    location: { hash, pathname: '/player.html' },
    history: { replaceState: vi.fn() },
    parent,
  });
  const deliver = (data: unknown, ports: MessagePort[] = [], source: unknown = parent) =>
    win.dispatchEvent(Object.assign(new Event('message'), { data, ports, source }));
  return { win: win as unknown as Window, parent, deliver, history: win.history };
}

describe('acceptConnection (frame side)', () => {
  it('says hello, then takes the port from a connect with the right nonce', () => {
    const { win, parent, deliver, history } = fakeFrameWindow();
    const onPort = vi.fn();
    acceptConnection(win, onPort);
    expect(parent.postMessage).toHaveBeenCalledWith({ type: HELLO_TYPE, protocol: PROTOCOL_VERSION }, '*');

    const { port1 } = new MessageChannel();
    deliver({ type: CONNECT_TYPE, protocol: PROTOCOL_VERSION, nonce: NONCE }, [port1]);
    expect(onPort).toHaveBeenCalledWith(port1);
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/player.html');
    port1.close();
  });

  it('ignores a wrong nonce, a foreign source and a second connect', () => {
    const { win, deliver } = fakeFrameWindow();
    const onPort = vi.fn();
    acceptConnection(win, onPort);
    const { port1, port2 } = new MessageChannel();
    const connect = { type: CONNECT_TYPE, protocol: PROTOCOL_VERSION, nonce: NONCE };

    deliver({ ...connect, nonce: 'b'.repeat(32) }, [port1]);
    deliver(connect, [port1], { postMessage() {} });
    deliver(connect, []);
    expect(onPort).not.toHaveBeenCalled();

    deliver(connect, [port1]);
    deliver(connect, [port2]);
    expect(onPort).toHaveBeenCalledTimes(1);
    port1.close();
    port2.close();
  });
});

describe('mountPlayerFrame (content side)', () => {
  // happy-dom can't load extension pages, and the tests play the frame.
  beforeEach(() => {
    vi.spyOn(HTMLIFrameElement.prototype, 'src', 'set').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.querySelector(PLAYER_HOST_TAG)?.remove();
  });

  /** Plays the frame: answers the connect with `ready` and echoes events. */
  function fakeFrame() {
    let framePort: MessagePort | null = null;
    const frameWindow = {
      postMessage: vi.fn((data: { nonce: string }, _origin: string, [port]: MessagePort[]) => {
        framePort = port!;
        framePort.postMessage({ type: 'ready', protocol: PROTOCOL_VERSION });
      }),
    };
    const hello = (origin: string) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: HELLO_TYPE, protocol: PROTOCOL_VERSION },
          origin,
          source: frameWindow as unknown as Window,
        }),
      );
    return { frameWindow, hello, port: () => framePort };
  }

  it('hands the port to an expected origin and resolves on ready', async () => {
    const frame = fakeFrame();
    const events: unknown[] = [];
    const mounted = mountPlayerFrame(document, {
      playerUrl: 'chrome-extension://dynamic-uuid/player.html',
      frameOrigins: ['chrome-extension://dynamic-uuid', EXT_ORIGIN],
      onEvent: (m) => events.push(m),
    });
    frame.hello('https://evil.example');
    expect(frame.frameWindow.postMessage).not.toHaveBeenCalled();
    frame.hello(EXT_ORIGIN);

    const player = await mounted;
    expect(player.origin).toBe(EXT_ORIGIN);
    const [connect, targetOrigin] = frame.frameWindow.postMessage.mock.calls[0]!;
    expect(connect).toMatchObject({ type: CONNECT_TYPE, protocol: PROTOCOL_VERSION });
    expect(connect.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(targetOrigin).toBe(EXT_ORIGIN);

    // The iframe URL carries the same nonce; the host is in the page.
    expect(document.querySelector(PLAYER_HOST_TAG)).not.toBeNull();

    frame.port()!.postMessage({ type: 'sentence-start', index: 1 });
    frame.port()!.postMessage({ type: 'sentence-start', index: -4 });
    await vi.waitFor(() => expect(events).toEqual([{ type: 'sentence-start', index: 1 }]));
    player.remove();
    expect(document.querySelector(PLAYER_HOST_TAG)).toBeNull();
  });

  it('gives up and removes the frame when no hello arrives', async () => {
    await expect(
      mountPlayerFrame(document, {
        playerUrl: `${EXT_ORIGIN}/player.html`,
        frameOrigins: [EXT_ORIGIN],
        onEvent: () => {},
        timeoutMs: 20,
      }),
    ).rejects.toThrow('player frame did not answer');
    expect(document.querySelector(PLAYER_HOST_TAG)).toBeNull();
  });
});

describe('makeToneWav', () => {
  it('writes a valid mono 16-bit PCM header', () => {
    const wav = makeToneWav(0.5, 440, 8000);
    const view = new DataView(wav.buffer);
    const text = (o: number, n: number) => String.fromCharCode(...wav.slice(o, o + n));

    expect(text(0, 4)).toBe('RIFF');
    expect(text(8, 8)).toBe('WAVEfmt ');
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(8000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(8000);
    expect(wav.length).toBe(44 + 8000);
  });
});
