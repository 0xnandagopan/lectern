import { registerFrameNonce } from './frame-trust';
import {
  CONNECT_TYPE,
  PROTOCOL_VERSION,
  isHello,
  parseFrameToPage,
  type ConnectMessage,
  type FrameToPage,
  type PageToFrame,
} from './protocol';

/** Tag of the element that hosts the player iframe in a closed shadow root. */
export const PLAYER_HOST_TAG = 'lectern-player';

const CONNECT_TIMEOUT_MS = 10_000;
const FRAME_WIDTH_PX = 360;
const FRAME_HEIGHT_PX = 64;

export interface PlayerFrame {
  /** Origin the frame said hello from, e.g. `chrome-extension://<id>`. */
  origin: string;
  send(message: PageToFrame): void;
  remove(): void;
}

export interface MountOptions {
  /** `browser.runtime.getURL('/player.html')`. */
  playerUrl: string;
  /**
   * Origins the frame may answer from. Chrome's `use_dynamic_url` hands out a
   * per-session URL, but the page that loads has the extension id's origin,
   * so callers pass both.
   */
  frameOrigins: string[];
  onEvent(message: FrameToPage): void;
  timeoutMs?: number;
  /**
   * Tells the background this nonce belongs to a frame Lectern created, so
   * the frame may use the saved provider key (frame-trust.ts). Resolves
   * before the frame loads.
   */
  registerNonce?: (nonce: string) => Promise<unknown>;
}

function randomNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Content side of the handshake (see protocol.ts). Adds the player iframe at
 * the bottom right of the page inside a closed shadow root, waits for the
 * frame's hello from an expected extension origin, hands that window one end
 * of a MessageChannel and resolves once the frame answers `ready`.
 *
 * The nonce travels in the iframe URL hash, which the page can't read (closed
 * shadow root, cross-origin frame). The origin check means a page that
 * navigates the iframe elsewhere never receives the port.
 */
export function mountPlayerFrame(doc: Document, options: MountOptions): Promise<PlayerFrame> {
  const win = doc.defaultView ?? window;
  const nonce = randomNonce();
  const allowedOrigins = new Set(options.frameOrigins);

  const host = doc.createElement(PLAYER_HOST_TAG);
  host.setAttribute(
    'style',
    [
      'all: initial',
      'position: fixed',
      'right: 16px',
      'bottom: 16px',
      `width: ${FRAME_WIDTH_PX}px`,
      `height: ${FRAME_HEIGHT_PX}px`,
      'z-index: 2147483647',
      'display: block',
    ].join(';'),
  );
  const shadow = host.attachShadow({ mode: 'closed' });
  const iframe = doc.createElement('iframe');
  iframe.title = 'Lectern player';
  // Lets the frame use the page's autoplay permission when the user has
  // already interacted with the page.
  iframe.allow = 'autoplay';
  iframe.setAttribute(
    'style',
    'border: 0; width: 100%; height: 100%; border-radius: 12px; color-scheme: normal; ' +
      'box-shadow: 0 2px 12px rgba(0, 0, 0, 0.25); background: transparent;',
  );
  // The frame asks about its nonce once it connects, so register first.
  // If that fails, the frame still works, with the browser voice only.
  void (options.registerNonce ?? registerFrameNonce)(nonce)
    .catch(() => {})
    .then(() => {
      iframe.src = `${options.playerUrl}#${nonce}`;
      shadow.append(iframe);
    });

  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const port = channel.port1;
    let origin = '';
    let connected = false;

    const onHello = (event: MessageEvent) => {
      if (!allowedOrigins.has(event.origin) || !isHello(event.data) || !event.source) return;
      win.removeEventListener('message', onHello);
      origin = event.origin;
      const connect: ConnectMessage = { type: CONNECT_TYPE, protocol: PROTOCOL_VERSION, nonce };
      (event.source as Window).postMessage(connect, event.origin, [channel.port2]);
    };

    const timer = setTimeout(() => {
      if (connected) return;
      win.removeEventListener('message', onHello);
      port.close();
      host.remove();
      reject(new Error('player frame did not answer'));
    }, options.timeoutMs ?? CONNECT_TIMEOUT_MS);

    port.onmessage = (event: MessageEvent) => {
      const message = parseFrameToPage(event.data);
      if (!message) return;
      if (!connected) {
        if (message.type !== 'ready') return;
        connected = true;
        clearTimeout(timer);
        resolve({
          origin,
          send: (m) => port.postMessage(m),
          remove: () => {
            port.close();
            host.remove();
          },
        });
        return;
      }
      options.onEvent(message);
    };

    win.addEventListener('message', onHello);
    doc.documentElement.append(host);
  });
}
