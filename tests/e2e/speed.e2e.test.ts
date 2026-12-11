import { writeFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ATTR, E2E_ATTR } from '@/shared/player/page-attributes';
import { E2E_ELEVENLABS_BASE_KEY } from '@/shared/providers/elevenlabs/extension-provider';
import { SPEEDS } from '@/shared/settings/settings';
import { artifactPath, launchers, type BrowserName, type ExtensionSession, type TestPage } from './support/browsers';
import { startElevenLabsMock, type ElevenLabsMock } from './support/elevenlabs-mock';
import { startFixtureServer, type FixtureServer } from './support/fixture-server';
import { CHROME_E2E_BUILD, FIREFOX_E2E_BUILD, FIXTURES_DIR } from './support/paths';
import {
  attr,
  chooseSpeed,
  clickInFrame,
  command,
  frameProbe,
  hoverInFrame,
  openConnected,
  playerRect,
  waitForAttr,
  type MenuItemView,
} from './support/player';
import { storageGet, storageSet } from './support/storage';

const BUILDS: Record<BrowserName, string> = {
  chromium: CHROME_E2E_BUILD,
  firefox: FIREFOX_E2E_BUILD,
};

const ARTICLE = 'articles/simple-article.html';
/** Not a real key. Real keys never appear in tests. */
const FAKE_KEY = 'sk_test_fake_e2e_0123456789';
const ELEVENLABS = {
  version: 1,
  provider: 'elevenlabs',
  elevenlabs: { voiceId: 'JBFqnCBsd6RMkjVDRZzb', modelId: 'eleven_v4_turbo' },
  webspeech: { voiceURI: null },
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface AudioView {
  hasSource: boolean;
  paused: boolean;
  playbackRate: number;
  defaultPlaybackRate: number;
  preservesPitch: boolean;
}

interface RateView {
  rate: number;
  playbackRate: number;
  dominantHz: number | null;
  rms: number;
  silentFrames: number;
  frames: number;
  speed: number | null;
  error?: string;
}

describe.each(Object.keys(BUILDS) as BrowserName[])('%s reading speed', (browserName) => {
  let server: FixtureServer;
  let mock: ElevenLabsMock;
  let session: ExtensionSession;
  const findings: Record<string, unknown> = {};
  const pages: TestPage[] = [];

  beforeAll(async () => {
    server = await startFixtureServer(FIXTURES_DIR);
    mock = await startElevenLabsMock();
    session = await launchers[browserName](BUILDS[browserName]);
  });

  afterAll(async () => {
    await writeFile(await artifactPath(`${browserName}-speed.json`), `${JSON.stringify(findings, null, 2)}\n`);
    await session?.close('speed');
    await mock?.close();
    await server?.close();
  });

  beforeEach(() => {
    mock.requests.length = 0;
    mock.failWith = null;
    mock.delayMs = 0;
  });
  afterEach(async () => {
    await Promise.all(pages.splice(0).map((p) => p.close().catch(() => {})));
  });

  /** A page whose player was created after `items` were stored. */
  async function pageWithStorage(items: Record<string, unknown>): Promise<TestPage> {
    const page = await session.newPage();
    pages.push(page);
    await openConnected(page, server.url(ARTICLE));
    await storageSet(page, { [E2E_ELEVENLABS_BASE_KEY]: mock.origin, ...items });
    await page.reload();
    await waitForAttr(page, ATTR.player, 'connected');
    return page;
  }

  const layout = (page: TestPage) => frameProbe(page, 'layout');
  /** Picks a speed the way a user does: pointer over the player, then the menu. */
  async function pickSpeed(page: TestPage, speed: number): Promise<void> {
    await hoverInFrame(page, 'play');
    await chooseSpeed(page, speed);
  }
  const viewport = async (page: TestPage) =>
    JSON.parse(await page.evaluate(() => JSON.stringify([innerWidth, innerHeight]), '')) as [number, number];

  /** Clicks Play in the frame, retrying a click that lands before the frame is ready. */
  async function pressPlay(page: TestPage): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      await clickInFrame(page, 'play');
      try {
        await page.waitForSelector(`html[${ATTR.state}]:not([${ATTR.state}="idle"])`, 3_000);
        return;
      } catch {
        // Missed: click again.
      }
    }
    throw new Error(`Play did not start: state ${await attr(page, ATTR.state)}`);
  }

  it('sits at the design position, expands on hover, and grows the frame for the menu and back', async () => {
    const page = await pageWithStorage({});
    const [vw, vh] = await viewport(page);
    const [x, y, w, h] = await playerRect(page);
    expect([w, h]).toEqual([185, 80]);
    // 32px from the right, 24px from the bottom.
    expect([Math.round(vw - x - w), Math.round(vh - y - h)]).toEqual([32, 24]);

    await page.move(5, 5);
    expect((await layout(page)).expanded).toBe(false);
    await hoverInFrame(page, 'play');
    await expect.poll(async () => (await layout(page)).expanded, { timeout: 3_000 }).toBe(true);

    await clickInFrame(page, 'speed');
    // The menu reaches 18px left of the bar and 108.5px above it.
    await expect.poll(async () => (await playerRect(page)).slice(2), { timeout: 3_000 }).toEqual([203, 189]);
    const open = await layout(page);
    expect(open.menu).not.toBeNull();
    expect((open.menuItems as MenuItemView[]).map((i) => i.speed)).toEqual([2, 1.5, 1.25, 1, 0.5, 0.25]);
    expect((open.menuItems as MenuItemView[]).filter((i) => i.checked).map((i) => i.speed)).toEqual([1]);
    expect(open.frame).toEqual([203, 189]);
    await page.screenshot(await artifactPath(`${browserName}-speed-menu.png`));

    await chooseSpeed(page, 2);
    const chosen = await layout(page);
    findings.menu = { open: open.menuItems, after: { speedLabel: chosen.speedLabel, menu: chosen.menu } };
    expect(chosen.menu).toBeNull();
    expect(chosen.speedLabel).toBe('2x');
    await expect.poll(async () => (await playerRect(page)).slice(2), { timeout: 3_000 }).toEqual([185, 80]);
    await expect.poll(async () => ((await storageGet(page)).settings as { speed?: number })?.speed).toBe(2);

    // Pointer away: the bar collapses again.
    await page.move(5, 5);
    await expect.poll(async () => (await layout(page)).expanded, { timeout: 3_000 }).toBe(false);
  });

  it('paces timer sentences about twice as fast at 2x', async () => {
    const page = await pageWithStorage({});
    /** Time from the start of sentence 1 to the start of sentence 4. */
    const measure = async () => {
      await command(page, { cmd: 'load', driver: 'timer', msPerChar: 12 });
      await command(page, { cmd: 'frame', message: { type: 'play' } });
      await page.waitForSelector(`html[${E2E_ATTR.started}*=",4"]`, 30_000);
      await command(page, { cmd: 'frame', message: { type: 'pause' } });
      const times = JSON.parse((await attr(page, E2E_ATTR.startedMs)) ?? '[]') as number[];
      return times[4]! - times[1]!;
    };
    const normal = await measure();
    await pickSpeed(page, 2);
    const fast = await measure();
    findings.timerPacing = { normalMs: normal, fastMs: fast, ratio: fast / normal };
    expect(fast / normal).toBeGreaterThan(0.35);
    expect(fast / normal).toBeLessThan(0.7);
  });

  it('plays ElevenLabs audio at the chosen rate with pitch preserved, and changes it live', async () => {
    const page = await pageWithStorage({ settings: { ...ELEVENLABS, speed: 2 }, apiKeys: { elevenlabs: FAKE_KEY } });
    expect((await layout(page)).speedLabel).toBe('2x');
    await pressPlay(page);
    await page.waitForSelector(`html[${ATTR.sentence}="0"], html[${ATTR.error}]`, 15_000);
    const playback = async () => (await frameProbe(page, 'playback')) as unknown as AudioView[];
    await expect.poll(async () => (await playback()).filter((a) => a.hasSource).length, { timeout: 10_000 }).toBeGreaterThan(0);
    const atTwo = (await playback()).filter((a) => a.hasSource);
    expect(atTwo.every((a) => a.playbackRate === 2 && a.defaultPlaybackRate === 2 && a.preservesPitch)).toBe(true);

    await pickSpeed(page, 1.25);
    await expect
      .poll(async () => (await playback()).filter((a) => a.hasSource).every((a) => a.playbackRate === 1.25), {
        timeout: 3_000,
      })
      .toBe(true);
    const atOneQuarter = (await playback()).filter((a) => a.hasSource);
    findings.elevenLabsPlayback = { atTwo, atOneQuarter };
    if (browserName === 'chromium') {
      // The highlight keeps following the audio after the change.
      await waitForAttr(page, ATTR.sentence, '1', 20_000);
    }
  });

  it('disables speeds the browser voice cannot play and reads a saved 0.25x at 0.5x', async () => {
    const page = await pageWithStorage({ settings: { speed: 0.25 } });
    const view = await layout(page);
    const items = view.menuItems as MenuItemView[];
    findings.browserVoiceMenu = { speedLabel: view.speedLabel, speedTitle: view.speedTitle, items };
    expect(view.provider).toBe('webspeech');
    expect(view.speedLabel).toBe('0.5x');
    expect(view.speedTitle).toBe("Reading speed. 0.25x isn't available with the browser voice. Reading at 0.5x.");
    expect(items.filter((i) => i.disabled).map((i) => [i.speed, i.title])).toEqual([
      [0.25, "0.25x isn't available with the browser voice."],
    ]);

    // A disabled item does nothing, and the saved choice stays for voices that can play it.
    await pickSpeed(page, 0.25);
    expect((await layout(page)).speedLabel).toBe('0.5x');
    await sleep(300);
    expect(((await storageGet(page)).settings as { speed: number }).speed).toBe(0.25);

    // ElevenLabs plays 0.25x, so the same saved choice applies there as is.
    const eleven = await pageWithStorage({ settings: { ...ELEVENLABS, speed: 0.25 }, apiKeys: { elevenlabs: FAKE_KEY } });
    const elevenView = await layout(eleven);
    expect(elevenView.speedLabel).toBe('0.25x');
    expect((elevenView.menuItems as MenuItemView[]).some((i) => i.disabled)).toBe(false);
  });

  it('measures what the audio element outputs at every speed', async () => {
    const page = await pageWithStorage({});
    // Chrome's AudioContext needs a gesture in the frame.
    await clickInFrame(page, 'blank');
    const kept = await frameProbe(page, 'rates', JSON.stringify({ rates: SPEEDS, preservesPitch: true }), 40_000);
    const shifted = await frameProbe(page, 'rates', JSON.stringify({ rates: [2], preservesPitch: false }), 20_000);
    findings.rates = { preservesPitch: kept, control: shifted };
    const results = kept.results as RateView[];
    expect(kept.error, JSON.stringify(kept)).toBeUndefined();
    expect(results.map((r) => [r.rate, r.playbackRate, r.error ?? null])).toEqual(SPEEDS.map((s) => [s, s, null]));
    for (const r of results) {
      // The media clock runs at the rate.
      expect(Math.abs(r.speed! / r.rate - 1), `rate ${r.rate}: ${r.speed}`).toBeLessThan(0.2);
    }
    // Headless Firefox has no audio sink and hands Web Audio silence even at
    // 1x, so only Chromium can show the level and pitch.
    const audible = results.find((r) => r.rate === 1)!.silentFrames === 0;
    findings.ratesAudible = audible;
    if (browserName === 'chromium') expect(audible).toBe(true);
    if (!audible) return;
    for (const r of results) {
      // Never muted: every frame carries the tone.
      expect(r.silentFrames, `rate ${r.rate}: ${JSON.stringify(r)}`).toBe(0);
      // Pitch preserved: still 440 Hz, within two FFT bins.
      expect(Math.abs(r.dominantHz! - 440), `rate ${r.rate}: ${r.dominantHz} Hz`).toBeLessThan(15);
    }
    // The control proves the measurement: without preservesPitch, 2x doubles the pitch.
    const control = (shifted.results as RateView[])[0]!;
    expect(Math.abs(control.dominantHz! - 880)).toBeLessThan(30);
  });
});
