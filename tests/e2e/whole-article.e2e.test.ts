import { writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ATTR, E2E_ATTR } from '@/shared/player/page-attributes';
import { artifactPath, launchers, type BrowserName, type ExtensionSession, type TestPage } from './support/browsers';
import { startFixtureServer, type FixtureServer } from './support/fixture-server';
import { CHROME_E2E_BUILD, FIREFOX_E2E_BUILD, FIXTURES_DIR } from './support/paths';
import { dominantColor, readPng } from './support/png';
import { attr, clickInFrame, command, frameProbe, openConnected, waitForAttr, type Rect } from './support/player';

const BUILDS: Record<BrowserName, string> = {
  chromium: CHROME_E2E_BUILD,
  firefox: FIREFOX_E2E_BUILD,
};

/**
 * One sentence per <p>, a hero figure first, and a short paragraph after each
 * figure: the structure of the newsletter post M0 read one sentence of.
 */
const ARTICLE = 'articles/newsletter-one-line-paragraphs.html';
const PARAGRAPHS = '.body.markup > p';
const WHITE = '#ffffff';
/** Slow enough to pause on a chosen sentence. */
const SLOW_MS_PER_CHAR = 30;
/** Fast enough to read the whole fixture in a few seconds. */
const FAST_MS_PER_CHAR = 2;

/** rgba(255, 214, 102, 0.35) over white, allowing for colour management. */
function isSentenceYellow(hex: string): boolean {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r >= 245 && g >= 225 && g <= 250 && b >= 190 && b <= 240 && r - b >= 20;
}

/** The rect shrunk to the band behind the glyphs' x-height. */
function innerBand([x = 0, y = 0, w = 0, h = 0]: readonly number[]): number[] {
  return [x + 2, y + Math.round(h * 0.2), Math.max(1, w - 4), Math.max(1, Math.round(h * 0.6))];
}

async function json<T>(page: TestPage, name: string): Promise<T> {
  return JSON.parse((await attr(page, name)) ?? 'null') as T;
}

/** Text of every body paragraph, whitespace squashed. */
function paragraphs(page: TestPage): Promise<string[]> {
  return page
    .evaluate(
      (selector) =>
        JSON.stringify([...document.querySelectorAll(selector)].map((p) => (p.textContent ?? '').replace(/\s+/g, ' ').trim())),
      PARAGRAPHS,
    )
    .then((s) => JSON.parse(s) as string[]);
}

/** Scrolls the element into the middle of the viewport and returns its first line box. */
async function rectOf(page: TestPage, selector: string): Promise<Rect> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel)!;
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getClientRects()[0] ?? el.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height] as Rect;
  }, selector);
}

/** Selects characters 3 to 9 of the nth paragraph (1-based) in the page. */
async function selectInParagraph(page: TestPage, n: number): Promise<void> {
  await page.evaluate((selector) => {
    const text = document.querySelector(selector)!.firstChild!;
    getSelection()!.setBaseAndExtent(text, 3, text, 9);
  }, `${PARAGRAPHS}:nth-of-type(${n})`);
}

async function sleep(page: TestPage, ms: number): Promise<void> {
  await page.evaluate((t) => new Promise<void>((resolve) => setTimeout(resolve, Number(t))), String(ms));
}

describe.each(Object.keys(BUILDS) as BrowserName[])('%s whole article', (browserName) => {
  let server: FixtureServer;
  let session: ExtensionSession;

  beforeAll(async () => {
    server = await startFixtureServer(FIXTURES_DIR);
    session = await launchers[browserName](BUILDS[browserName]);
  });

  afterAll(async () => {
    try {
      await session?.close('whole-article');
    } finally {
      await server?.close();
    }
  });

  async function connectedPage(query = ''): Promise<TestPage> {
    const page = await session.newPage();
    await openConnected(page, server.url(`${ARTICLE}${query}`));
    return page;
  }

  async function screenshot(page: TestPage, name: string) {
    const file = await artifactPath(`${browserName}-whole-article-${name}.png`);
    await page.screenshot(file);
    return readPng(file);
  }

  it('loads every paragraph, including the short one after each figure', async () => {
    const page = await connectedPage();
    const spans = await json<string[]>(page, E2E_ATTR.spans);
    const texts = await paragraphs(page);
    const afterFigures = JSON.parse(
      await page.evaluate(
        () =>
          JSON.stringify(
            [...document.querySelectorAll('.captioned-image-container')].map((figure) =>
              (figure.nextElementSibling?.textContent ?? '').trim(),
            ),
          ),
        '',
      ),
    ) as string[];

    expect(texts).toHaveLength(18);
    expect(texts.filter((text) => !spans.includes(text))).toEqual([]);
    expect(afterFigures).toEqual([
      'Every station starts with a fence post.',
      'The first month was mostly guesses.',
      'Then came the dry spell.',
    ]);
    for (const text of afterFigures) expect(spans).toContain(text);
    // Issue #6: two spans made block-level by CSS stay two lines.
    expect(spans).toContain('Same spot every day');
    expect(spans).toContain('Same time every morning');
    expect(Number(await attr(page, ATTR.sentenceCount))).toBe(spans.length);
  });

  it('moves the highlight across paragraph boundaries and reads to the end', async () => {
    const page = await connectedPage();
    const spans = await json<string[]>(page, E2E_ATTR.spans);
    const [first, second] = await paragraphs(page);
    const firstIndex = spans.indexOf(first!);
    const secondIndex = spans.indexOf(second!);

    // Pause on the second paragraph and look at the pixels.
    await command(page, { cmd: 'load', driver: 'timer', msPerChar: SLOW_MS_PER_CHAR });
    await command(page, { cmd: 'frame', message: { type: 'play' } });
    await waitForAttr(page, ATTR.sentence, String(secondIndex));
    await command(page, { cmd: 'frame', message: { type: 'pause' } });
    await waitForAttr(page, ATTR.state, 'paused');
    const image = await screenshot(page, 'second-paragraph');
    const rects = await json<number[][]>(page, E2E_ATTR.sentenceRects);
    expect(isSentenceYellow(dominantColor(image, innerBand(rects[secondIndex]!)))).toBe(true);
    expect(dominantColor(image, innerBand(rects[firstIndex]!))).toBe(WHITE);
    expect(await json<number[]>(page, E2E_ATTR.started)).toEqual(
      Array.from({ length: secondIndex + 1 }, (_, i) => i),
    );

    // Then read the whole article, quickly.
    await command(page, { cmd: 'load', driver: 'timer', msPerChar: FAST_MS_PER_CHAR });
    await command(page, { cmd: 'frame', message: { type: 'play' } });
    await waitForAttr(page, ATTR.state, 'ended', 30_000);
    expect(await json<number[]>(page, E2E_ATTR.started)).toEqual(spans.map((_, i) => i));
    expect(await attr(page, ATTR.sentence)).toBeNull();
    await screenshot(page, 'ended');
  });

  it('jumps to a clicked sentence and plays on from there', async () => {
    const page = await connectedPage();
    const spans = await json<string[]>(page, E2E_ATTR.spans);
    await command(page, { cmd: 'load', driver: 'timer', msPerChar: SLOW_MS_PER_CHAR });

    // A caption is not read, a link keeps its meaning, and the subscribe box
    // is outside the article: none of these seek.
    for (const selector of ['figcaption', '.embedded-post-title', '.subscribe-text']) {
      const [x, y, , h] = await rectOf(page, selector);
      await page.click(x + 6, y + h / 2);
    }
    await sleep(page, 300);
    expect(await attr(page, E2E_ATTR.started)).toBeNull();
    expect(await attr(page, ATTR.sentence)).toBeNull();

    const target = (await paragraphs(page))[11]!; // "Cold mornings came after clear nights."
    const index = spans.indexOf(target);
    const [x, y, , h] = await rectOf(page, `${PARAGRAPHS}:nth-of-type(12)`);
    await page.click(x + 6, y + h / 2);
    await waitForAttr(page, ATTR.sentence, String(index));
    await waitForAttr(page, ATTR.state, 'playing');
    await command(page, { cmd: 'frame', message: { type: 'pause' } });
    await waitForAttr(page, ATTR.state, 'paused');
    const image = await screenshot(page, 'clicked');
    const rects = await json<number[][]>(page, E2E_ATTR.sentenceRects);
    expect(isSentenceYellow(dominantColor(image, innerBand(rects[index]!)))).toBe(true);
    expect(dominantColor(image, innerBand(rects[index - 1]!))).toBe(WHITE);

    await command(page, { cmd: 'frame', message: { type: 'play' } });
    await waitForAttr(page, ATTR.sentence, String(index + 1));
    expect((await json<number[]>(page, E2E_ATTR.started))[0]).toBe(index);
  });

  it('starts from the selection the page had when the session started', async () => {
    // The fixture selects text in paragraph 8 before the content script runs.
    const page = await connectedPage('?select=8');
    const spans = await json<string[]>(page, E2E_ATTR.spans);
    const index = spans.indexOf((await paragraphs(page))[7]!);

    await waitForAttr(page, ATTR.sentence, String(index));
    await waitForAttr(page, ATTR.state, 'paused');
    expect((await frameProbe(page, 'layout')).status).toBe(`Ready at sentence ${index + 1}`);
    await sleep(page, 800); // let the smooth scroll to the sentence finish
    await screenshot(page, 'selection-start');
  });

  it('jumps to the selection on another toolbar click', async () => {
    const page = await connectedPage();
    const spans = await json<string[]>(page, E2E_ATTR.spans);
    const index = spans.indexOf((await paragraphs(page))[14]!);
    await command(page, { cmd: 'load', driver: 'timer', msPerChar: SLOW_MS_PER_CHAR });

    await selectInParagraph(page, 15);
    await command(page, { cmd: 'toolbar' });

    await waitForAttr(page, ATTR.sentence, String(index));
    await waitForAttr(page, ATTR.state, 'playing');
    expect((await json<number[]>(page, E2E_ATTR.started))[0]).toBe(index);
  });

  // Firefox: see ExtensionSession.evaluateInBackground.
  it.runIf(browserName === 'chromium')('routes a real toolbar click to the running session', async () => {
    // Earlier tests left tabs open on the same page; a unique URL finds this one.
    const page = await connectedPage('?tab=toolbar');
    const spans = await json<string[]>(page, E2E_ATTR.spans);
    const index = spans.indexOf((await paragraphs(page))[16]!);
    await command(page, { cmd: 'load', driver: 'timer', msPerChar: SLOW_MS_PER_CHAR });
    await selectInParagraph(page, 17);

    const url = await page.evaluate(() => location.href, '');
    // Runs in the service worker, where `chrome` and the e2e handler exist.
    const tabId = await session.evaluateInBackground!(async (pageUrl) => {
      type Tab = { id?: number };
      const worker = globalThis as unknown as {
        chrome: { tabs: { query(q: { url: string }): Promise<Tab[]> } };
        lecternE2eToolbarClick(tab: Tab): Promise<void>;
      };
      const [tab] = await worker.chrome.tabs.query({ url: pageUrl });
      if (!tab) return null;
      await worker.lecternE2eToolbarClick(tab);
      return tab.id ?? null;
    }, url);

    expect(tabId).not.toBeNull();
    await waitForAttr(page, ATTR.sentence, String(index));
    await waitForAttr(page, ATTR.state, 'playing');
  });

  it('keeps the clicked position when speech cannot start before the first Play', async () => {
    // Web Speech, the default driver. Headless browsers have no voices, and
    // Chrome refuses speech until the frame itself has had a click.
    const page = await connectedPage();
    const spans = await json<string[]>(page, E2E_ATTR.spans);
    const index = spans.indexOf((await paragraphs(page))[4]!); // "It sounded easy."
    const [x, y, , h] = await rectOf(page, `${PARAGRAPHS}:nth-of-type(5)`);
    await page.click(x + 6, y + h / 2);

    // The highlight moves at once, whatever the speech engine does.
    await waitForAttr(page, ATTR.sentence, String(index));
    await page.waitForSelector(`html[${ATTR.state}="error"], html[${E2E_ATTR.started}]`, 15_000);
    expect(await attr(page, ATTR.sentence)).toBe(String(index));
    const afterSeek = { state: await attr(page, ATTR.state), error: await attr(page, ATTR.error) };

    if (afterSeek.state === 'error') {
      // Play, clicked inside the frame, starts from the clicked sentence.
      // Chromium's headless speech fails again within a few ms, too fast to
      // catch `playing`, so clear the state and wait for the frame to set it.
      await page.evaluate((name) => document.documentElement.removeAttribute(name), ATTR.state);
      await clickInFrame(page, 'play');
      await page.waitForSelector(`html[${ATTR.state}="error"], html[${E2E_ATTR.started}]`, 15_000);
    }
    await screenshot(page, 'seek-before-play');
    const started = await json<number[] | null>(page, E2E_ATTR.started);
    await writeFile(
      await artifactPath(`${browserName}-seek-before-play.json`),
      `${JSON.stringify({ afterSeek, afterPlay: { state: await attr(page, ATTR.state), started } }, null, 2)}\n`,
    );
    if (started) expect(started[0]).toBe(index);
    expect(await attr(page, ATTR.sentence)).toBe(String(index));
  });
});
