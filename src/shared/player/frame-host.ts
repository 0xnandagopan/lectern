import { registerFrameNonce } from './frame-trust';
import {
  CONNECT_TYPE,
  PLAYER_SIZE,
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
/** From the design: the player sits 32px from the right and 24px from the bottom. */
const RIGHT_PX = 32;
const BOTTOM_PX = 24;

/**
 * The design is white controls on nothing, over a dark page. On a light page
 * they would vanish, so a dark, blurred backdrop sits behind them. It is
 * drawn here, in the page, because a backdrop-filter inside the
 * cross-origin frame can't see the page's pixels. On a dark page it blends
 * in. It hugs the play control while the bar is collapsed and grows to the
 * whole bar when the frame reports it expanded, with the design's GENTLE
 * timing. The play control is 64px square, 60px from the bar's right edge
 * and 8px from its bottom.
 */
const SHADOW_CSS = `
  .backdrop {
    position: absolute;
    right: 60px;
    bottom: 8px;
    width: 64px;
    height: 64px;
    border-radius: 32px;
    background: rgba(17, 17, 17, 0.62);
    backdrop-filter: blur(12px);
    pointer-events: none;
    transition-property: right, bottom, width, height, border-radius;
    transition-duration: 1.02s;
    transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1);
  }
  .backdrop[data-expanded] {
    right: 0;
    bottom: 0;
    width: ${PLAYER_SIZE.width}px;
    height: ${PLAYER_SIZE.height}px;
    border-radius: 8px;
  }
  iframe {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border: 0;
    color-scheme: normal;
    background: transparent;
  }
  @media (prefers-reduced-motion: reduce) {
    .backdrop { transition: none; }
  }
`;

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
  const place = (width: number, height: number) =>
    host.setAttribute(
      'style',
      [
        'all: initial',
        'position: fixed',
        `right: ${RIGHT_PX}px`,
        `bottom: ${BOTTOM_PX}px`,
        `width: ${width}px`,
        `height: ${height}px`,
        'z-index: 2147483647',
        'display: block',
      ].join(';'),
    );
  place(PLAYER_SIZE.width, PLAYER_SIZE.height);
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = doc.createElement('style');
  style.textContent = SHADOW_CSS;
  const backdrop = doc.createElement('div');
  backdrop.className = 'backdrop';
  shadow.append(style, backdrop);
  const iframe = doc.createElement('iframe');
  iframe.title = 'Lectern player';
  // Lets the frame use the page's autoplay permission when the user has
  // already interacted with the page.
  iframe.allow = 'autoplay';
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

    // Chromium doesn't always tell the frame that the pointer left it, but
    // the page sees the pointer move over its own elements. Only an expanded
    // player needs to know. Pages can't forge trusted events.
    const onPageMouseMove = (event: MouseEvent) => {
      if (!event.isTrusted || event.target === host || !backdrop.hasAttribute('data-expanded')) return;
      port.postMessage({ type: 'pointer-away' } satisfies PageToFrame);
    };

    port.onmessage = (event: MessageEvent) => {
      const message = parseFrameToPage(event.data);
      if (!message) return;
      if (!connected) {
        if (message.type !== 'ready') return;
        connected = true;
        clearTimeout(timer);
        doc.addEventListener('mousemove', onPageMouseMove, true);
        resolve({
          origin,
          send: (m) => port.postMessage(m),
          remove: () => {
            doc.removeEventListener('mousemove', onPageMouseMove, true);
            port.close();
            host.remove();
          },
        });
        return;
      }
      if (message.type === 'resize') {
        // The frame grows upward and leftward for its menu or a message,
        // within the bounds protocol.ts enforces, and shrinks back after.
        place(message.width, message.height);
        backdrop.toggleAttribute('data-expanded', message.expanded);
        return;
      }
      options.onEvent(message);
    };

    win.addEventListener('message', onHello);
    doc.documentElement.append(host);
  });
}
