import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HIGHLIGHTS_ATTRIBUTE, READY_ATTRIBUTE } from '@/shared/page-marker';
import { artifactPath, launchers, type BrowserName, type ExtensionSession } from './support/browsers';
import { startFixtureServer, type FixtureServer } from './support/fixture-server';
import { CHROME_E2E_BUILD, FIREFOX_E2E_BUILD, FIXTURES_DIR } from './support/paths';

const BUILDS: Record<BrowserName, string> = {
  chromium: CHROME_E2E_BUILD,
  firefox: FIREFOX_E2E_BUILD,
};

const MARKER_TIMEOUT_MS = 10_000;

describe.each(Object.keys(BUILDS) as BrowserName[])('%s smoke', (browserName) => {
  let server: FixtureServer;
  let session: ExtensionSession;

  beforeAll(async () => {
    server = await startFixtureServer(FIXTURES_DIR);
    session = await launchers[browserName](BUILDS[browserName]);
  });

  afterAll(async () => {
    try {
      await session?.close('smoke');
    } finally {
      await server?.close();
    }
  });

  it('runs the content script on a fixture article', async () => {
    const page = await session.newPage();
    await page.goto(server.url('articles/simple-article.html'));
    await page.waitForSelector(`html[${READY_ATTRIBUTE}="true"]`, MARKER_TIMEOUT_MS);

    // The content script writes this attribute from its own (isolated) world,
    // so it reports what that world sees, not what the page sees.
    const highlights = await page.evaluate(
      (name) => document.documentElement.getAttribute(name),
      HIGHLIGHTS_ATTRIBUTE,
    );
    await page.screenshot(await artifactPath(`${browserName}-smoke.png`));

    expect(highlights).toBe('true');
  });

  // Firefox: see ExtensionSession.extensionUrl.
  it.runIf(browserName === 'chromium')('serves the player page from the extension origin', async () => {
    const page = await session.newPage();
    const url = session.extensionUrl!('player.html');
    await page.goto(url);
    await page.waitForSelector('#player', MARKER_TIMEOUT_MS);

    expect(await page.evaluate(() => location.href, '')).toBe(url);
  });
});
