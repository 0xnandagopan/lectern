import { HELLO_TYPE, PROTOCOL_VERSION, parseConnect, type HelloMessage } from './protocol';

/**
 * Frame side of the handshake (see protocol.ts). Says hello to the parent
 * window, then calls `onPort` once, for the first connect message from the
 * parent whose nonce matches this page's URL hash. Returns a function that
 * stops listening.
 */
export function acceptConnection(win: Window, onPort: (port: MessagePort) => void): () => void {
  const expected = win.location.hash.slice(1);
  const listener = (event: MessageEvent) => {
    if (event.source !== win.parent) return;
    const connect = parseConnect(event.data);
    if (!connect || !expected || connect.nonce !== expected) return;
    const [port] = event.ports;
    if (!port || event.ports.length !== 1) return;
    win.removeEventListener('message', listener);
    // Drop the nonce from the URL now that it has been used.
    win.history.replaceState(null, '', win.location.pathname);
    onPort(port);
  };
  if (win.parent === win) return () => {};
  win.addEventListener('message', listener);
  // The parent page's origin is unknown here and the hello carries nothing
  // secret, so it goes to any origin. The content script checks ours.
  const hello: HelloMessage = { type: HELLO_TYPE, protocol: PROTOCOL_VERSION };
  win.parent.postMessage(hello, '*');
  return () => win.removeEventListener('message', listener);
}
