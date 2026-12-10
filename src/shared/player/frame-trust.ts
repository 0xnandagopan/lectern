/**
 * Lets the player frame tell whether Lectern's content script created it.
 *
 * `player.html` is web-accessible, and on Firefox the frame's hello reveals
 * the extension origin. So a page could load its own copy with a nonce it
 * picked, connect to it and send `load` and `play`. That frame would read
 * the saved ElevenLabs key and spend the user's credits.
 *
 * The content script registers each nonce with the background before the
 * frame loads. The frame asks the background to confirm its nonce, once,
 * and uses a paid provider only when the answer is yes. Page scripts cannot
 * send runtime messages, and our frame code never registers a nonce.
 */
import { browser } from 'wxt/browser';

/** Content script → background. */
export const REGISTER_FRAME = 'lectern:register-frame';
/** Player frame → background. */
export const VERIFY_FRAME = 'lectern:verify-frame';

/** Nonces kept per tab. A page that mounts the player again replaces older ones. */
const KEEP_PER_TAB = 4;
const NONCE = /^[0-9a-f]{16,128}$/;

interface FrameMessage {
  type: typeof REGISTER_FRAME | typeof VERIFY_FRAME;
  nonce: string;
}

function parse(message: unknown): FrameMessage | null {
  if (typeof message !== 'object' || message === null) return null;
  const { type, nonce } = message as { type?: unknown; nonce?: unknown };
  if (type !== REGISTER_FRAME && type !== VERIFY_FRAME) return null;
  if (typeof nonce !== 'string' || !NONCE.test(nonce)) return null;
  return { type, nonce };
}

/**
 * By scheme, not origin: Chrome's `use_dynamic_url` can give the frame a
 * host other than the extension id. `sender.id` already proves the sender
 * is this extension.
 */
function urlOf(url: string | undefined): URL | null {
  try {
    return url ? new URL(url) : null;
  } catch {
    return null;
  }
}

function isExtensionUrl(url: string | undefined): boolean {
  const parsed = urlOf(url);
  return parsed !== null && /^(chrome|moz)-extension:$/.test(parsed.protocol);
}

function isPlayerFrame(url: string | undefined): boolean {
  return isExtensionUrl(url) && urlOf(url)!.pathname === '/player.html';
}

/** Where a tab's nonces live. In memory as well, for the rare background without storage.session. */
const memory = new Map<number, string[]>();
const keyFor = (tabId: number) => `frameNonces:${tabId}`;

async function readNonces(tabId: number): Promise<string[]> {
  const session = browser.storage.session;
  if (!session) return memory.get(tabId) ?? [];
  const stored = (await session.get(keyFor(tabId)))[keyFor(tabId)];
  return Array.isArray(stored) ? stored.filter((n): n is string => typeof n === 'string') : [];
}

async function writeNonces(tabId: number, nonces: string[]): Promise<void> {
  const session = browser.storage.session;
  if (!session) {
    if (nonces.length) memory.set(tabId, nonces);
    else memory.delete(tabId);
    return;
  }
  if (nonces.length) await session.set({ [keyFor(tabId)]: nonces });
  else await session.remove(keyFor(tabId));
}

/** Background side. */
export function registerFrameTrustHandler(): void {
  // One write at a time, so two messages from one tab don't lose a nonce.
  let chain = Promise.resolve();
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = chain.then(task);
    chain = run.then(
      () => {},
      () => {},
    );
    return run;
  };

  browser.runtime.onMessage.addListener((message, sender) => {
    const parsed = parse(message);
    const tabId = sender.tab?.id;
    if (!parsed || sender.id !== browser.runtime.id || tabId === undefined) return undefined;

    if (parsed.type === REGISTER_FRAME) {
      // Only a content script, which runs in the page's URL, registers.
      if (isExtensionUrl(sender.url)) return Promise.resolve({ ok: false });
      return serial(async () => {
        const nonces = [...(await readNonces(tabId)), parsed.nonce].slice(-KEEP_PER_TAB);
        await writeNonces(tabId, nonces);
        return { ok: true };
      });
    }

    if (!isPlayerFrame(sender.url)) return Promise.resolve({ ok: false });
    return serial(async () => {
      const nonces = await readNonces(tabId);
      if (!nonces.includes(parsed.nonce)) return { ok: false };
      // Each nonce vouches for one frame, once.
      await writeNonces(
        tabId,
        nonces.filter((n) => n !== parsed.nonce),
      );
      return { ok: true };
    });
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    void serial(() => writeNonces(tabId, []));
  });
}

async function ask(type: FrameMessage['type'], nonce: string): Promise<boolean> {
  try {
    const answer = (await browser.runtime.sendMessage({ type, nonce })) as { ok?: unknown } | undefined;
    return answer?.ok === true;
  } catch {
    return false;
  }
}

/** Content-script side, before the frame loads. */
export function registerFrameNonce(nonce: string): Promise<boolean> {
  return ask(REGISTER_FRAME, nonce);
}

/** Frame side. True only when Lectern's content script created this frame. */
export function verifyFrame(nonce: string): Promise<boolean> {
  if (!NONCE.test(nonce)) return Promise.resolve(false);
  return ask(VERIFY_FRAME, nonce);
}
