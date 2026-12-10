import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEXT_PROBE_ATTRIBUTES } from '@/shared/text/e2e-probe';
import { artifactPath, launchers, type BrowserName, type ExtensionSession } from './support/browsers';
import { startFixtureServer, type FixtureServer } from './support/fixture-server';
import { CHROME_E2E_BUILD, FIREFOX_E2E_BUILD, FIXTURES_DIR } from './support/paths';

const BUILDS: Record<BrowserName, string> = {
  chromium: CHROME_E2E_BUILD,
  firefox: FIREFOX_E2E_BUILD,
};

const PROBE_TIMEOUT_MS = 10_000;

/**
 * What the pipeline should find in each fixture. The unit snapshots in
 * tests/unit/text/__snapshots__ hold the same numbers from happy-dom, so a
 * difference here is a browser difference.
 */
const EXPECTED: Record<string, { sentences: number; firstSentence: string; rangeMismatches: number }> = {
  'simple-article': { sentences: 13, firstSentence: 'The Quiet Craft of Reading Aloud', rangeMismatches: 0 },
  'blog-with-noise': {
    sentences: 29,
    firstSentence: 'What I Learned From a Year of Balcony Tomatoes',
    rangeMismatches: 0,
  },
  'essay-footnotes': { sentences: 29, firstSentence: 'On Walking Slowly', rangeMismatches: 0 },
  'technical-post': {
    sentences: 23,
    firstSentence: 'Debouncing Input Without Losing Keystrokes',
    rangeMismatches: 0,
  },
  // One sentence per <p>, with figures between (the M0 regression).
  'newsletter-one-line-paragraphs': {
    sentences: 21,
    firstSentence: 'Notes From a Small Weather Station',
    rangeMismatches: 0,
  },
  // One sentence holds a ruby annotation, which the range covers but the text skips.
  'news-ja': { sentences: 20, firstSentence: '商店街に小さな図書館が開館　空き店舗を活用', rangeMismatches: 1 },
};

type ProbeResult = Record<keyof typeof TEXT_PROBE_ATTRIBUTES, string | null>;

describe.each(Object.keys(BUILDS) as BrowserName[])('%s text pipeline', (browserName) => {
  let server: FixtureServer;
  let session: ExtensionSession;

  beforeAll(async () => {
    server = await startFixtureServer(FIXTURES_DIR);
    session = await launchers[browserName](BUILDS[browserName]);
  });

  afterAll(async () => {
    try {
      await session?.close('text-pipeline');
    } finally {
      await server?.close();
    }
  });

  it.each(Object.keys(EXPECTED))('extracts and segments %s', async (fixture) => {
    const page = await session.newPage();
    await page.goto(server.url(`articles/${fixture}.html`));
    await page.waitForSelector(`html[${TEXT_PROBE_ATTRIBUTES.status}]`, PROBE_TIMEOUT_MS);

    const result = JSON.parse(
      await page.evaluate((json) => {
        const names = JSON.parse(json) as Record<string, string>;
        const root = document.documentElement;
        return JSON.stringify(
          Object.fromEntries(Object.entries(names).map(([key, name]) => [key, root.getAttribute(name)])),
        );
      }, JSON.stringify(TEXT_PROBE_ATTRIBUTES)),
    ) as ProbeResult;
    await page.screenshot(await artifactPath(`${browserName}-text-${fixture}.png`));
    console.log(`[${browserName}] ${fixture}: ${JSON.stringify(result)}`);

    const expected = EXPECTED[fixture]!;
    expect(result.error).toBeNull();
    expect(result.status).toBe('ok');
    expect(result.source).toBe('readability');
    expect(Number(result.sentenceCount)).toBe(expected.sentences);
    expect(result.firstSentence).toBe(expected.firstSentence);
    expect(result.firstRangeMatches).toBe('true');
    expect(Number(result.rangeMismatches)).toBe(expected.rangeMismatches);
    expect(Number(result.chunkCount)).toBeGreaterThan(1);
  });
});
