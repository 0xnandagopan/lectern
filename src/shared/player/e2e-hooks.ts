import { browser } from 'wxt/browser';
import { E2E_ATTR, E2E_COMMAND_EVENT } from './page-attributes';
import type { PageSession } from './page-session';
import { probeSpeech } from './probes';
import { parsePageToFrame, type DriverName } from './protocol';

/**
 * Test-only bridge, bundled into e2e builds only (content.ts checks
 * `import.meta.env.MODE`). Tests run in the page's main world, so they send
 * commands as a `lectern-e2e` CustomEvent whose `detail` is a JSON string and
 * read results from attributes on `<html>`. Production content scripts never
 * listen to the page.
 */
export type E2eCommand =
  | { cmd: 'load'; driver: DriverName; msPerChar?: number }
  | { cmd: 'frame'; message: unknown }
  | { cmd: 'word-highlight'; on: boolean }
  /** Runs what a repeat toolbar click runs: read from the current selection. */
  | { cmd: 'toolbar' }
  | { cmd: 'content-probe'; name: 'speech' | 'storage' };

/**
 * Whether the content script can read `storage.local`, where keys live. It
 * reports only how many entries it saw, never their values.
 */
async function probeStorage(): Promise<{ readable: boolean; entries?: number; error?: string }> {
  try {
    return { readable: true, entries: Object.keys(await browser.storage.local.get(null)).length };
  } catch (error) {
    return { readable: false, error: String(error) };
  }
}

/** The widest line box of each sentence, `[x, y, width, height]`. */
function rectsOf(session: PageSession): number[][] {
  return session.spans.map((_, index) => {
    const range = session.rangeOf(index);
    const rects = [...range.getClientRects()];
    const r = rects.reduce((a, b) => (b.width > a.width ? b : a), rects[0] ?? range.getBoundingClientRect());
    return [r.x, r.y, r.width, r.height].map((n) => Math.round(n));
  });
}

export function installE2eHooks(doc: Document, session: PageSession, onToolbarClick: () => void): void {
  const root = doc.documentElement;
  const reportRects = () => root.setAttribute(E2E_ATTR.sentenceRects, JSON.stringify(rectsOf(session)));
  reportRects();
  root.setAttribute(E2E_ATTR.spans, JSON.stringify(session.spans.map((span) => span.text)));
  const started: number[] = [];
  const startedMs: number[] = [];
  let loadedAt = performance.now();

  session.onEvent = (message) => {
    if (message.type === 'sentence-start') {
      reportRects();
      started.push(message.index);
      startedMs.push(Math.round(performance.now() - loadedAt));
      root.setAttribute(E2E_ATTR.started, JSON.stringify(started));
      root.setAttribute(E2E_ATTR.startedMs, JSON.stringify(startedMs));
    }
    // A pause can follow a scroll, so the rects are measured again.
    if (message.type === 'state') reportRects();
    if (message.type === 'probe-result') {
      root.setAttribute(`${E2E_ATTR.frameProbe}${message.name}`, message.result);
    }
  };

  // `?lectern-autoprobe=audio` runs the audio probe as soon as the frame
  // connects. Test drivers grant the page a user gesture whenever they
  // evaluate script in it, so this is the only way to measure autoplay with
  // no gesture anywhere. The page's activation state is recorded with it.
  const autoprobe = new URLSearchParams(doc.location.search).get('lectern-autoprobe');
  if (autoprobe === 'audio') {
    const activation = (navigator as Navigator & { userActivation?: UserActivation }).userActivation;
    root.setAttribute(E2E_ATTR.pageActivation, String(activation?.hasBeenActive ?? null));
    session.frame.send({ type: 'probe', name: 'audio' });
  }

  doc.addEventListener(E2E_COMMAND_EVENT, (event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    if (typeof detail !== 'string') return;
    let command: E2eCommand;
    try {
      command = JSON.parse(detail) as E2eCommand;
    } catch {
      return;
    }
    switch (command.cmd) {
      case 'load':
        started.length = 0;
        startedMs.length = 0;
        loadedAt = performance.now();
        root.removeAttribute(E2E_ATTR.started);
        root.removeAttribute(E2E_ATTR.startedMs);
        session.load(command.driver, command.msPerChar);
        break;
      case 'frame': {
        const message = parsePageToFrame(command.message);
        if (message) session.frame.send(message);
        break;
      }
      case 'word-highlight':
        session.setWordHighlight(command.on === true);
        break;
      case 'toolbar':
        onToolbarClick();
        break;
      case 'content-probe': {
        const probe = command.name === 'storage' ? probeStorage() : probeSpeech(doc.defaultView ?? window);
        void probe.then((result) =>
          root.setAttribute(`${E2E_ATTR.contentProbe}${command.name}`, JSON.stringify(result)),
        );
        break;
      }
    }
  });
}
