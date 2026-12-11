import { writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { E2E_ATTR } from '@/shared/player/page-attributes';
import { artifactPath, launchers, type BrowserName, type ExtensionSession } from './support/browsers';
import { startFixtureServer, type FixtureServer } from './support/fixture-server';
import { CHROME_E2E_BUILD, FIREFOX_E2E_BUILD, FIXTURES_DIR } from './support/paths';
import {
  clickInFrame,
  contentSpeechProbe,
  frameProbe,
  openConnected,
  waitForAttr,
  attr,
} from './support/player';

/**
 * M0 spike probes (roadmap.md M0, questions 1, 3 and 5). Each test records
 * what it measured in `.artifacts/e2e/<browser>-spike.json`; the assertions
 * pin the behaviour seen on the headless Linux dev VM.
 */

const BUILDS: Record<BrowserName, string> = {
  chromium: CHROME_E2E_BUILD,
  firefox: FIREFOX_E2E_BUILD,
};

const ARTICLE = 'articles/simple-article.html';
const PROVIDER_URL = 'https://api.elevenlabs.io/v1/models';
/** Audio and speech probes wait several seconds each. */
const PROBE_TIMEOUT_MS = 20_000;
/** Long enough for the frame to connect and the audio probe to finish. */
const UNTOUCHED_WAIT_MS = 6_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The same fixture server reached as a second top-level site. */
function asLocalhost(url: string): string {
  return url.replace('//127.0.0.1:', '//localhost:');
}

async function nodeCanReach(url: string): Promise<number | null> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(10_000) })).status;
  } catch {
    return null;
  }
}

describe.each(Object.keys(BUILDS) as BrowserName[])('%s spike probes', (browserName) => {
  let server: FixtureServer;
  let session: ExtensionSession;
  const findings: Record<string, unknown> = {};

  beforeAll(async () => {
    server = await startFixtureServer(FIXTURES_DIR);
    session = await launchers[browserName](BUILDS[browserName]);
  });

  afterAll(async () => {
    await writeFile(
      await artifactPath(`${browserName}-spike.json`),
      `${JSON.stringify(findings, null, 2)}\n`,
    );
    await session?.close('spike');
    await server?.close();
  });

  it('Q1: plays a generated WAV in the player frame, before and after a click', async () => {
    // No gesture anywhere: the content script starts the probe on connect,
    // and the test only reads the page once the probe has had time to finish
    // (any evaluate would hand the page a gesture, see autoprobe in e2e-hooks).
    const page = await session.newPage();
    await page.goto(`${server.url(ARTICLE)}?lectern-autoprobe=audio`);
    await sleep(UNTOUCHED_WAIT_MS);
    const pageActivation = await attr(page, E2E_ATTR.pageActivation);
    const noGesture = JSON.parse((await attr(page, `${E2E_ATTR.frameProbe}audio`)) ?? 'null');

    await clickInFrame(page, 'blank');
    const afterClick = await frameProbe(page, 'audio', undefined, PROBE_TIMEOUT_MS);
    findings.q1Audio = { noGesture: { pageActivation, ...noGesture }, afterClick };
    console.info(`[${browserName}] Q1 ${JSON.stringify(findings.q1Audio)}`);

    expect(pageActivation).toBe('false');
    expect(noGesture.activation).toMatchObject({ hasBeenActive: false });
    expect(afterClick.activation).toMatchObject({ hasBeenActive: true });
    expect(afterClick).toMatchObject({ play: 'resolved', ended: true, maxCurrentTime: 0.6 });
    if (browserName === 'chromium') {
      expect(noGesture.play).toMatch(/^rejected: NotAllowedError/);
      // Headless Chromium plays through a fake sink at real speed.
      expect(afterClick.mediaError).toBeNull();
      expect(afterClick.elapsedMs).toBeGreaterThanOrEqual(500);
    } else {
      // Firefox exempts the extension frame from autoplay blocking (the web
      // control below is blocked). With no audio device here the sink fails
      // (MediaError 3) and the clock jumps to the end, so speed is unchecked.
      expect(noGesture).toMatchObject({ play: 'resolved', ended: true });
    }
  });

  it('Q1 control: plays the same tone from an ordinary web page', async () => {
    const page = await session.newPage();
    await page.goto(server.url('spike/autoplay-control.html?auto=1'));
    await sleep(UNTOUCHED_WAIT_MS);
    const noGesture = JSON.parse((await attr(page, 'data-result')) ?? 'null');

    await page.click(40, 40);
    const playTone = () => (window as unknown as { playTone(): Promise<string> }).playTone();
    const afterClick = JSON.parse(await page.evaluate(playTone, ''));
    findings.q1WebControl = { noGesture, afterClick };
    console.info(`[${browserName}] Q1 control ${JSON.stringify(findings.q1WebControl)}`);

    // Both browsers block an ordinary page without a gesture.
    expect(noGesture).toMatchObject({ hasBeenActive: false, play: 'rejected: NotAllowedError' });
    expect(afterClick).toMatchObject({ hasBeenActive: true, play: 'resolved' });
  });

  it('Q3: fetches a cross-origin HTTPS API from the player frame', async () => {
    const page = await session.newPage();
    await openConnected(page, server.url(ARTICLE));

    const fromFrame = await frameProbe(page, 'fetch', undefined, PROBE_TIMEOUT_MS);
    const fromNode = await nodeCanReach(PROVIDER_URL);
    findings.q3Fetch = { fromFrame, nodeStatus: fromNode };
    console.info(`[${browserName}] Q3 fetch ${JSON.stringify(findings.q3Fetch)}`);

    // The e2e build grants the ElevenLabs host up front, because a headless
    // browser can't answer the prompt the options page shows. The M0 run
    // without the grant got the same answer (spike-findings.md, Q3).
    // Firefox gives extension frames inside web pages a reduced API set
    // without `permissions`, so the frame can't even check.
    if (browserName === 'chromium') {
      expect(fromFrame.hostPermissionGranted).toBe(true);
    } else {
      expect(fromFrame.hostPermissionGranted).toBe('permissions API unavailable');
      expect(fromFrame.extensionApis).toEqual(expect.arrayContaining(['runtime', 'storage']));
      expect(fromFrame.extensionApis).not.toContain('permissions');
    }
    if (fromNode == null) {
      console.warn('Q3: this machine cannot reach the provider; skipping the status check');
      return;
    }
    expect(fromFrame.status).toBe(fromNode);
  });

  it('Q5: reports Web Speech voices and events in the frame and the content script', async () => {
    const page = await session.newPage();
    await openConnected(page, server.url(ARTICLE));

    await clickInFrame(page, 'blank');
    const frame =await frameProbe(page, 'speech', undefined, PROBE_TIMEOUT_MS);
    // A click on the article gives the page (and the content script) a gesture.
    await page.click(40, 120);
    const content = await contentSpeechProbe(page, PROBE_TIMEOUT_MS);
    findings.q5Speech = { frame, content };
    console.info(`[${browserName}] Q5 ${JSON.stringify(findings.q5Speech)}`);

    for (const result of [frame, content]) {
      expect(result.supported).toBe(true);
      const events = (result.events as string[]).join(' ');
      if (result.voicesAfterWait === 0) {
        // No voice, no speech: Chromium fails at once, Firefox never starts.
        expect(events).not.toMatch(/start@/);
      } else {
        // A desktop with voices: the sample must start and end.
        expect(events).toMatch(/start@.*end@/);
      }
    }
  });
});

describe.each(Object.keys(BUILDS) as BrowserName[])(
  '%s storage partitioning (Q3)',
  (browserName) => {
    let server: FixtureServer;
    let session: ExtensionSession;
    const findings: Record<string, unknown> = {};

    beforeAll(async () => {
      server = await startFixtureServer(FIXTURES_DIR);
      // Partitioning on, as in shipped browsers. See LaunchOptions.
      session = await launchers[browserName](BUILDS[browserName], { storagePartitioning: true });
    });

    afterAll(async () => {
      await writeFile(
        await artifactPath(`${browserName}-spike-partition.json`),
        `${JSON.stringify(findings, null, 2)}\n`,
      );
      await session?.close('spike-partition');
      await server?.close();
    });

    it('control: a web iframe on another site gets partitioned storage', async () => {
      const token = `web-${Date.now()}`;
      const child = `${asLocalhost(server.origin)}/spike/partition-child.html?mode=write&token=${token}`;
      const host = await session.newPage();
      await host.goto(server.url(`spike/partition-host.html?child=${encodeURIComponent(child)}`));
      await waitForAttr(host, 'data-result');
      const framed = JSON.parse((await attr(host, 'data-result'))!);

      const top = await session.newPage();
      await top.goto(`${asLocalhost(server.origin)}/spike/partition-child.html?mode=read`);
      await waitForAttr(top, 'data-result');
      const topLevel = JSON.parse((await attr(top, 'data-result'))!);
      findings.webControl = { token, framed, topLevel };
      console.info(`[${browserName}] partition control ${JSON.stringify(findings.webControl)}`);

      expect(framed.value).toBe(token);
      expect(topLevel.value).not.toBe(token);
    });

    it('IndexedDB in the extension frame on two top-level sites', async () => {
      const token = `ext-${Date.now()}`;
      const pageA = await session.newPage();
      await openConnected(pageA, server.url(ARTICLE));
      const written = await frameProbe(pageA, 'idb-write', token);

      const pageB = await session.newPage();
      await openConnected(pageB, asLocalhost(server.url(ARTICLE)));
      const otherSite = await frameProbe(pageB, 'idb-read');

      const pageC = await session.newPage();
      await openConnected(pageC, server.url(ARTICLE));
      const sameSite = await frameProbe(pageC, 'idb-read');

      findings.extensionFrameIdb = { token, written, otherSite, sameSite };
      console.info(`[${browserName}] Q3 IndexedDB ${JSON.stringify(findings.extensionFrameIdb)}`);

      expect(written.value).toBe(token);
      expect(sameSite.value).toBe(token);
      // Unlike the web control, the extension frame keeps one store across
      // top-level sites in both browsers. (The e2e build has host access to
      // both sites, as activeTab gives in production.)
      expect(otherSite.value).toBe(token);
    });
  },
);
