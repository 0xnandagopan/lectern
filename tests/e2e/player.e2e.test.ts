import { writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ATTR } from '@/shared/player/page-attributes';
import { artifactPath, launchers, type BrowserName, type ExtensionSession, type TestPage } from './support/browsers';
import { startFixtureServer, type FixtureServer } from './support/fixture-server';
import { CHROME_E2E_BUILD, FIREFOX_E2E_BUILD, FIXTURES_DIR } from './support/paths';
import { dominantColor, readPng } from './support/png';
import {
  attr,
  clickInFrame,
  command,
  frameProbe,
  openConnected,
  playerRect,
  sentenceRects,
  type Rect,
  waitForAttr,
} from './support/player';

const BUILDS: Record<BrowserName, string> = {
  chromium: CHROME_E2E_BUILD,
  firefox: FIREFOX_E2E_BUILD,
};

const ARTICLE = 'articles/simple-article.html';
const WHITE = '#ffffff';
/** Timer driver pace: about a second per sentence of the first paragraph. */
const MS_PER_CHAR = 25;

/** rgba(255, 214, 102, 0.35) over white, allowing for colour management. */
function isSentenceYellow(hex: string): boolean {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r >= 245 && g >= 225 && g <= 250 && b >= 190 && b <= 240 && r - b >= 20;
}

/** The sentence rect, shrunk to the band behind the glyphs' x-height. */
function innerBand([x = 0, y = 0, w = 0, h = 0]: number[]): number[] {
  return [x + 2, y + Math.round(h * 0.2), Math.max(1, w - 4), Math.max(1, Math.round(h * 0.6))];
}

/** Inside the viewport and clear of the player, so its pixels are the page's. */
function visible([x = 0, y = 0, w = 0, h = 0]: number[], viewportHeight: number, player: Rect): boolean {
  const [px, py, pw, ph] = player;
  const overlapsPlayer = x < px + pw && x + w > px && y < py + ph && y + h > py;
  return w > 0 && y >= 0 && y + h <= viewportHeight && !overlapsPlayer;
}

describe.each(Object.keys(BUILDS) as BrowserName[])('%s player frame', (browserName) => {
  let server: FixtureServer;
  let session: ExtensionSession;
  const findings: Record<string, unknown> = {};

  beforeAll(async () => {
    server = await startFixtureServer(FIXTURES_DIR);
    session = await launchers[browserName](BUILDS[browserName]);
  });

  afterAll(async () => {
    await writeFile(
      await artifactPath(`${browserName}-player.json`),
      `${JSON.stringify(findings, null, 2)}\n`,
    );
    await session?.close('player');
    await server?.close();
  });

  async function connectedPage(): Promise<TestPage> {
    const page = await session.newPage();
    await openConnected(page, server.url(ARTICLE));
    return page;
  }

  it('mounts the frame, completes the handshake and loads the article', async () => {
    const page = await connectedPage();

    expect(await attr(page, ATTR.highlightCss)).toBe('scripting');
    // Every sentence the text pipeline finds (text-pipeline.e2e.test.ts).
    expect(await attr(page, ATTR.sentenceCount)).toBe('13');
    expect(await attr(page, ATTR.state)).toBe('idle');
    // A round trip over the port: the frame measures its own buttons.
    const layout = await frameProbe(page, 'layout');
    expect(layout.play).toHaveLength(4);
    // The page sees the host element but not the shadow root or the iframe.
    const view = await page.evaluate(() => {
      const host = document.querySelector('lectern-player');
      return JSON.stringify({
        host: host != null,
        shadowRoot: host?.shadowRoot ?? null,
        iframes: document.querySelectorAll('iframe').length,
      });
    }, '');
    expect(JSON.parse(view)).toEqual({ host: true, shadowRoot: null, iframes: 0 });
  });

  it('moves the sentence highlight across the first sentences, then clears it', async () => {
    const page = await connectedPage();
    await command(page, { cmd: 'load', driver: 'timer', msPerChar: MS_PER_CHAR });
    await command(page, { cmd: 'word-highlight', on: true });
    await command(page, { cmd: 'frame', message: { type: 'play' } });

    const seen: Record<string, string[]> = {};
    const registry: Record<string, unknown> = {};
    const readRegistry = () => {
      const read = (name: string) => {
        const highlight = CSS.highlights.get(name);
        return highlight ? [...highlight].map((range) => range.toString().replace(/\s+/g, ' ')) : null;
      };
      return JSON.stringify({ sentence: read('lectern-sentence'), word: read('lectern-word') });
    };
    for (let index = 0; index < 3; index++) {
      await waitForAttr(page, ATTR.sentence, String(index));
      await page.waitForSelector(`html[${ATTR.word}^="${index}:"]`, 5_000);
      await command(page, { cmd: 'frame', message: { type: 'pause' } });
      await waitForAttr(page, ATTR.state, 'paused');

      const shot = await artifactPath(`${browserName}-highlight-sentence-${index}.png`);
      await page.screenshot(shot);
      const image = await readPng(shot);
      const rects = await sentenceRects(page);
      const player = await playerRect(page);
      const colors = rects.map((rect) => dominantColor(image, innerBand(rect)));
      seen[`paused on sentence ${index}`] = colors;
      // What the page's own world sees in the shared highlight registry.
      registry[`sentence ${index}`] = JSON.parse(await page.evaluate(readRegistry, ''));

      expect(await attr(page, ATTR.sentence)).toBe(String(index));
      colors.forEach((color, i) => {
        // Sentences below the fold or behind the player can't be checked.
        if (!visible(rects[i]!, image.height, player)) return;
        if (i === index) expect(isSentenceYellow(color), `sentence ${i} is ${color}`).toBe(true);
        else expect(color, `sentence ${i} should not be highlighted`).toBe(WHITE);
      });

      await command(page, { cmd: 'frame', message: { type: 'play' } });
      await waitForAttr(page, ATTR.state, 'playing');
    }

    // The whole article is about 700 characters, 18 s at this pace.
    await waitForAttr(page, ATTR.state, 'ended', 40_000);
    expect(await attr(page, ATTR.sentence)).toBeNull();
    const shot = await artifactPath(`${browserName}-highlight-cleared.png`);
    await page.screenshot(shot);
    const image = await readPng(shot);
    const player = await playerRect(page);
    for (const rect of await sentenceRects(page)) {
      if (visible(rect, image.height, player)) expect(dominantColor(image, innerBand(rect))).toBe(WHITE);
    }
    findings.highlightColours = seen;
    findings.mainWorldRegistry = registry;
  });

  it('stops playback and clears the highlight', async () => {
    const page = await connectedPage();
    await command(page, { cmd: 'load', driver: 'timer', msPerChar: MS_PER_CHAR });
    await command(page, { cmd: 'frame', message: { type: 'play' } });
    await waitForAttr(page, ATTR.sentence, '0');
    await command(page, { cmd: 'frame', message: { type: 'stop' } });

    await waitForAttr(page, ATTR.state, 'idle');
    expect(await attr(page, ATTR.sentence)).toBeNull();
  });

  it('plays from the frame Play button with the Web Speech driver', async () => {
    const page = await connectedPage();
    await clickInFrame(page, 'play');

    // Headless Linux has no speech voices, so the driver either speaks the
    // first sentence or reports why it couldn't within its start timeout.
    await page.waitForSelector(
      `html[${ATTR.sentence}="0"], html[${ATTR.state}="error"]`,
      15_000,
    );
    const outcome = {
      state: await attr(page, ATTR.state),
      sentence: await attr(page, ATTR.sentence),
      error: await attr(page, ATTR.error),
    };
    const frameStatus = (await frameProbe(page, 'layout')).status;
    findings.webSpeechPlay = { ...outcome, frameStatus };
    await page.screenshot(await artifactPath(`${browserName}-webspeech-play.png`));

    if (outcome.state === 'error') {
      expect(outcome.error).toMatch(/^speech-(timeout|error): /);
      // The frame keeps the error code rather than a bare "Error".
      expect(frameStatus).toMatch(/^Error: speech-(timeout|error)$/);
    } else {
      expect(outcome.sentence).toBe('0');
    }
  });
});
