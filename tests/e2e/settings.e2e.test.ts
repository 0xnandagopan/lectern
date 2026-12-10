import { writeFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ATTR, E2E_ATTR } from '@/shared/player/page-attributes';
import { E2E_ELEVENLABS_BASE_KEY } from '@/shared/providers/elevenlabs/extension-provider';
import { artifactPath, launchers, type BrowserName, type ExtensionSession, type TestPage } from './support/browsers';
import { startElevenLabsMock, type ElevenLabsMock } from './support/elevenlabs-mock';
import { startFixtureServer, type FixtureServer } from './support/fixture-server';
import { CHROME_E2E_BUILD, FIREFOX_E2E_BUILD, FIXTURES_DIR } from './support/paths';
import { attr, clickInFrame, command, contentProbe, frameProbe, openConnected, waitForAttr } from './support/player';

const BUILDS: Record<BrowserName, string> = {
  chromium: CHROME_E2E_BUILD,
  firefox: FIREFOX_E2E_BUILD,
};

const ARTICLE = 'articles/simple-article.html';
const PLAYER = 'player.html';
/** Not a real key. Real keys never appear in tests. */
const FAKE_KEY = 'sk_test_fake_e2e_0123456789';

const ELEVENLABS_SETTINGS = {
  version: 1,
  provider: 'elevenlabs',
  elevenlabs: { voiceId: 'JBFqnCBsd6RMkjVDRZzb', modelId: 'eleven_v4_turbo' },
  webspeech: { voiceURI: null },
};

/** Runs in an extension page or frame: Firefox has `browser`, Chromium `chrome`. */
type ExtensionGlobal = { storage: { local: { set(i: object): Promise<void>; get(k: unknown): Promise<object>; clear(): Promise<void> } } };

async function storageSet(page: TestPage, items: Record<string, unknown>): Promise<void> {
  await page.evaluateInFrame(
    PLAYER,
    async (json) => {
      const api = ((globalThis as { browser?: ExtensionGlobal }).browser ?? (globalThis as unknown as { chrome: ExtensionGlobal }).chrome);
      await api.storage.local.clear();
      await api.storage.local.set(JSON.parse(json) as object);
    },
    JSON.stringify(items),
  );
}

async function storageGet(page: TestPage, frameUrl = PLAYER): Promise<Record<string, unknown>> {
  return JSON.parse(
    await page.evaluateInFrame(
      frameUrl,
      async () => {
        const api = ((globalThis as { browser?: ExtensionGlobal }).browser ?? (globalThis as unknown as { chrome: ExtensionGlobal }).chrome);
        return JSON.stringify(await api.storage.local.get(null));
      },
      '',
    ),
  ) as Record<string, unknown>;
}

describe.each(Object.keys(BUILDS) as BrowserName[])('%s settings and providers', (browserName) => {
  let server: FixtureServer;
  let mock: ElevenLabsMock;
  let session: ExtensionSession;
  const findings: Record<string, unknown> = {};

  beforeAll(async () => {
    server = await startFixtureServer(FIXTURES_DIR);
    mock = await startElevenLabsMock();
    session = await launchers[browserName](BUILDS[browserName]);
  });

  afterAll(async () => {
    // Findings hold no keys: requests are summarised without the key header.
    await writeFile(await artifactPath(`${browserName}-settings.json`), `${JSON.stringify(findings, null, 2)}\n`);
    await session?.close('settings');
    await mock?.close();
    await server?.close();
  });

  // Pages left playing could affect the next test, so each test closes its own.
  const pages: TestPage[] = [];
  beforeEach(() => {
    mock.requests.length = 0;
    mock.failWith = null;
    mock.delayMs = 0;
  });
  afterEach(async () => {
    await Promise.all(pages.splice(0).map((p) => p.close().catch(() => {})));
  });

  async function newPage(): Promise<TestPage> {
    const page = await session.newPage();
    pages.push(page);
    return page;
  }

  async function connectedPage(): Promise<TestPage> {
    const page = await newPage();
    await openConnected(page, server.url(ARTICLE));
    return page;
  }

  /** A page whose player was created after `items` were stored. */
  async function pageWithStorage(items: Record<string, unknown>): Promise<TestPage> {
    const page = await connectedPage();
    await storageSet(page, { [E2E_ELEVENLABS_BASE_KEY]: mock.origin, ...items });
    await page.reload();
    await waitForAttr(page, ATTR.player, 'connected');
    return page;
  }

  /**
   * Clicks Play in the frame. Right after a frame loads, a synthetic click
   * sometimes misses it (state stays idle, no request), so retry a few times.
   */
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

  async function provider(page: TestPage) {
    const layout = await frameProbe(page, 'layout');
    return { provider: layout.provider, label: layout.providerLabel, status: layout.status, fallback: layout.fallback };
  }

  it('keeps storage.local, where keys live, away from content scripts where the browser allows it', async () => {
    const page = await pageWithStorage({ apiKeys: { elevenlabs: FAKE_KEY } });
    const fromContent = await contentProbe(page, 'storage');
    const fromFrame = await storageGet(page);
    findings.contentScriptStorage = fromContent;

    // The player frame is an extension page and can read its settings.
    expect((fromFrame.apiKeys as { elevenlabs: string }).elevenlabs).toBe(FAKE_KEY);
    if (browserName === 'chromium') {
      // storage.local.setAccessLevel('TRUSTED_CONTEXTS') from the background.
      expect(fromContent).toMatchObject({ readable: false });
      expect(String(fromContent.error)).toMatch(/not allowed|Access to storage/i);
    } else {
      // Firefox has no setAccessLevel (bug 1724754); the content script just never reads keys.
      expect(fromContent).toMatchObject({ readable: true });
    }
  });

  it('picks the provider from settings: browser voice by default, ElevenLabs with a key', async () => {
    const defaults = await connectedPage();
    await storageSet(defaults, {});
    await defaults.reload();
    await waitForAttr(defaults, ATTR.player, 'connected');
    expect(await provider(defaults)).toMatchObject({ provider: 'webspeech', label: 'Browser voice' });

    const noKey = await pageWithStorage({ settings: ELEVENLABS_SETTINGS });
    const noKeyView = await provider(noKey);
    expect(noKeyView).toMatchObject({ provider: 'webspeech', label: 'Browser voice (no key)' });
    expect(noKeyView.status).toBe('No ElevenLabs key saved. Using the browser voice.');

    const page = await pageWithStorage({ settings: ELEVENLABS_SETTINGS, apiKeys: { elevenlabs: FAKE_KEY } });
    expect(await provider(page)).toMatchObject({ provider: 'elevenlabs', label: 'ElevenLabs' });
    await page.screenshot(await artifactPath(`${browserName}-provider-elevenlabs.png`));

    await command(page, { cmd: 'word-highlight', on: true });
    await pressPlay(page);
    await page.waitForSelector(`html[${ATTR.sentence}="0"], html[${ATTR.error}]`, 15_000);
    const tts = mock.requests.filter((r) => r.method === 'POST');
    findings.elevenLabsPlay = {
      requests: tts.map((r) => ({ path: r.path, model: r.modelId, chars: r.text?.length, keyIsTheFakeOne: r.key === FAKE_KEY })),
      sentence: await attr(page, ATTR.sentence),
      error: await attr(page, ATTR.error),
    };

    // The first request is the first sentence alone; the next group follows at once.
    expect(tts.length).toBeGreaterThanOrEqual(1);
    expect(tts[0]!.key).toBe(FAKE_KEY);
    expect(tts[0]!.modelId).toBe('eleven_v4_turbo');
    const spans = JSON.parse((await attr(page, E2E_ATTR.spans)) ?? '[]') as string[];
    expect(tts[0]!.text).toBe(spans[0]);
    if (browserName === 'chromium') {
      expect(await attr(page, ATTR.error)).toBeNull();
      // Sentence 1 comes from the second request: events cross the group boundary.
      await waitForAttr(page, ATTR.sentence, '1', 20_000);
      expect(tts[1]!.text!.startsWith(spans[1]!)).toBe(true);
      await page.waitForSelector(`html[${ATTR.word}^="1:"]`, 5_000);
      await page.screenshot(await artifactPath(`${browserName}-elevenlabs-sentence-1.png`));
    } else {
      // Headless Firefox has no audio sink (spike Q1): the audio may fail or end at once.
      const outcome = (await attr(page, ATTR.sentence)) ?? (await attr(page, ATTR.error));
      expect(outcome).toMatch(/^0$|^audio-error: /);
    }
  });

  it('picks up new settings on the next Play', async () => {
    const page = await pageWithStorage({});
    expect((await provider(page)).provider).toBe('webspeech');
    await storageSet(page, {
      [E2E_ELEVENLABS_BASE_KEY]: mock.origin,
      settings: ELEVENLABS_SETTINGS,
      apiKeys: { elevenlabs: FAKE_KEY },
    });
    await pressPlay(page);
    await page.waitForSelector(`html[${ATTR.sentence}="0"], html[${ATTR.error}]`, 15_000);
    expect((await provider(page)).provider).toBe('elevenlabs');
    expect(mock.requests.some((r) => r.method === 'POST' && r.key === FAKE_KEY)).toBe(true);
  });

  it('pauses on a rejected key and offers the browser voice', async () => {
    mock.failWith = { status: 401, code: 'invalid_api_key', message: 'Invalid API key' };
    const page = await pageWithStorage({ settings: ELEVENLABS_SETTINGS, apiKeys: { elevenlabs: FAKE_KEY } });
    await pressPlay(page);
    await waitForAttr(page, ATTR.state, 'paused');

    expect(await attr(page, ATTR.error)).toBe('provider-auth: ElevenLabs rejected your key.');
    const view = await provider(page);
    expect(view.status).toBe('ElevenLabs rejected your key.');
    expect(view.fallback).not.toBeNull();
    await page.screenshot(await artifactPath(`${browserName}-elevenlabs-key-rejected.png`));
    findings.rejectedKey = view;

    await clickInFrame(page, 'fallback');
    // Headless Linux has no speech voices, so Web Speech starts or reports why not.
    await page.waitForSelector(
      `html[${ATTR.sentence}="0"], html[${ATTR.error}^="speech-"]`,
      15_000,
    );
    expect(await provider(page)).toMatchObject({ provider: 'webspeech', label: 'Browser voice' });
    // No more ElevenLabs calls after switching.
    const calls = mock.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(mock.requests.length).toBe(calls);
  });

  it('a seek mid-group aborts in-flight and prefetched requests and starts a group at the target', async () => {
    const page = await pageWithStorage({ settings: ELEVENLABS_SETTINGS, apiKeys: { elevenlabs: FAKE_KEY } });
    const spans = JSON.parse((await attr(page, E2E_ATTR.spans)) ?? '[]') as string[];
    expect(spans.length).toBeGreaterThan(6);
    mock.delayMs = 4_000;
    await pressPlay(page);
    // The head request (span 0) and the prefetch of the next group are both waiting.
    await expect.poll(() => mock.requests.filter((r) => r.method === 'POST').length, { timeout: 5_000 }).toBe(2);
    const before = mock.requests.filter((r) => r.method === 'POST');
    expect(before[0]!.text).toBe(spans[0]);

    mock.delayMs = 0;
    const target = 5;
    await command(page, { cmd: 'frame', message: { type: 'seek', index: target, play: true } });
    await expect.poll(() => before.every((r) => r.aborted === true), { timeout: 5_000 }).toBe(true);
    await expect.poll(() => mock.requests.filter((r) => r.method === 'POST').length, { timeout: 5_000 }).toBeGreaterThanOrEqual(3);
    const after = mock.requests.filter((r) => r.method === 'POST').slice(2);
    // A one-span group at the target, then the rest from there.
    expect(after[0]!.text).toBe(spans[target]);
    expect(after.every((r) => !r.text!.includes(spans[0]!))).toBe(true);
    findings.seekMidGroup = {
      before: before.map((r) => ({ chars: r.text?.length, aborted: r.aborted === true })),
      after: after.map((r) => ({ chars: r.text?.length, startsAtTarget: r.text!.startsWith(spans[target]!) })),
    };
    if (browserName === 'chromium') {
      await waitForAttr(page, ATTR.sentence, String(target), 15_000);
      await page.screenshot(await artifactPath(`${browserName}-elevenlabs-seek.png`));
    }
  });

  it('Stop wins over a Play that is still waiting for new settings', async () => {
    const page = await pageWithStorage({});
    // Saved settings make the next Play read storage before it starts.
    await storageSet(page, {
      [E2E_ELEVENLABS_BASE_KEY]: mock.origin,
      settings: ELEVENLABS_SETTINGS,
      apiKeys: { elevenlabs: FAKE_KEY },
    });
    await page.evaluateInFrame(
      PLAYER,
      () => {
        document.querySelector<HTMLButtonElement>('#play')!.click();
        document.querySelector<HTMLButtonElement>('#stop')!.click();
        return '';
      },
      '',
    );
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    findings.stopDuringPlay = { state: await attr(page, ATTR.state), requests: mock.requests.length };
    expect(await attr(page, ATTR.state)).toBe('idle');
    expect(mock.requests.filter((r) => r.method === 'POST')).toEqual([]);
  });

  it('stops ElevenLabs requests as soon as the settings turn it off', async () => {
    const page = await pageWithStorage({ settings: ELEVENLABS_SETTINGS, apiKeys: { elevenlabs: FAKE_KEY } });
    await pressPlay(page);
    await page.waitForSelector(`html[${ATTR.sentence}="0"], html[${ATTR.error}]`, 15_000);
    expect(mock.requests.some((r) => r.method === 'POST')).toBe(true);

    // What the background writes when the user removes the host permission.
    await storageSet(page, {
      [E2E_ELEVENLABS_BASE_KEY]: mock.origin,
      settings: { ...ELEVENLABS_SETTINGS, provider: 'webspeech' },
      apiKeys: { elevenlabs: FAKE_KEY },
    });
    await expect.poll(async () => (await provider(page)).provider, { timeout: 5_000 }).toBe('webspeech');
    const calls = mock.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(mock.requests.length).toBe(calls);
    if (browserName === 'chromium') {
      expect(await attr(page, ATTR.state)).toBe('paused');
      expect((await provider(page)).status).toBe('ElevenLabs is off now. Press Play to go on with the browser voice.');
    }
  });

  it('never uses the key in a player frame that the page made itself', async () => {
    const page = await pageWithStorage({ settings: ELEVENLABS_SETTINGS, apiKeys: { elevenlabs: FAKE_KEY } });
    const playerUrl = await page.evaluateInFrame(PLAYER, () => location.href.split('#')[0]!, '');
    // A page script loads its own player.html, connects and sends load and play.
    const outcome = JSON.parse(
      await page.evaluate(async (arg) => {
        const { url, nonce } = JSON.parse(arg) as { url: string; nonce: string };
        const origin = new URL(url).origin;
        const events: unknown[] = [];
        const iframe = document.createElement('iframe');
        iframe.allow = 'autoplay';
        const connected = await new Promise<boolean>((resolve) => {
          const channel = new MessageChannel();
          channel.port1.onmessage = (event) => {
            events.push(event.data);
            if ((event.data as { type?: string }).type === 'ready') resolve(true);
          };
          window.addEventListener('message', (event) => {
            if (event.origin !== origin || event.source !== iframe.contentWindow) return;
            iframe.contentWindow!.postMessage({ type: 'lectern:connect', protocol: 1, nonce }, origin, [channel.port2]);
          });
          setTimeout(() => resolve(false), 8_000);
          iframe.src = `${url}#${nonce}`;
          document.body.append(iframe);
          (window as unknown as { roguePort: MessagePort }).roguePort = channel.port1;
        });
        if (connected) {
          const port = (window as unknown as { roguePort: MessagePort }).roguePort;
          port.postMessage({ type: 'load', sentences: ['Spend the credits.', 'And more.'], lang: 'en', driver: 'webspeech' });
          port.postMessage({ type: 'play' });
          await new Promise((resolve) => setTimeout(resolve, 3_000));
        }
        return JSON.stringify({ connected, events });
      }, JSON.stringify({ url: playerUrl, nonce: 'ab'.repeat(16) })),
    ) as { connected: boolean; events: Array<{ type: string }> };
    findings.rogueFrame = { connected: outcome.connected, events: outcome.events.map((e) => e.type) };

    // Firefox lets the page load and connect it; Chrome may refuse the load.
    if (browserName === 'firefox') expect(outcome.connected).toBe(true);
    if (outcome.connected) expect(outcome.events.some((e) => e.type === 'state')).toBe(true);
    expect(mock.requests.filter((r) => r.method === 'POST')).toEqual([]);
  });

  it('opens the options page from the player Settings button', async () => {
    const page = await connectedPage();
    await clickInFrame(page, 'settings');
    if (browserName === 'chromium') {
      await expect
        .poll(async () => (await session.pageUrls()).some((url) => url.endsWith('/options.html')), { timeout: 5_000 })
        .toBe(true);
    } else {
      // Firefox's frame has no runtime.openOptionsPage, so the button asks the
      // background. Test drivers can't see moz-extension:// tabs, so check the
      // background's answer to the same message.
      const answer = await page.evaluateInFrame(
        PLAYER,
        async () => {
          const api = (globalThis as unknown as { browser: { runtime: { openOptionsPage?: unknown; sendMessage(m: unknown): Promise<unknown> } } }).browser;
          return JSON.stringify({
            direct: typeof api.runtime.openOptionsPage,
            background: await api.runtime.sendMessage({ type: 'lectern:open-options' }),
          });
        },
        '',
      );
      expect(JSON.parse(answer)).toEqual({ direct: 'undefined', background: { ok: true } });
      expect((await provider(page)).status).not.toBe('Could not open settings');
    }
  });

  it('loads the options page, saves settings and reads them back', async () => {
    if (browserName === 'chromium') {
      const page = await newPage();
      await page.goto(session.extensionUrl!('options.html'));
      await page.waitForSelector('html[data-ready="true"]', 10_000);
      await page.evaluate(
        (origin) => chrome.storage.local.set({ e2eElevenLabsBase: origin }),
        mock.origin,
      );
      await page.reload();
      await page.waitForSelector('html[data-ready="true"]', 10_000);

      await page.evaluate((key) => {
        (document.getElementById('api-key') as HTMLInputElement).value = key;
        document.querySelector<HTMLInputElement>('input[value="elevenlabs"]')!.checked = true;
        document.getElementById('check-key')!.click();
      }, FAKE_KEY);
      await page.waitForSelector('#key-status[data-tone="ok"]', 10_000);
      await page.waitForSelector('#catalog-status[data-tone="ok"]', 10_000);
      await page.evaluate(() => {
        (document.getElementById('model') as HTMLSelectElement).value = 'eleven_flash_v2_5';
        document.getElementById('save')!.click();
      }, '');
      await page.waitForSelector('#save-status[data-tone="ok"]', 10_000);

      await page.reload();
      await page.waitForSelector('html[data-ready="true"]', 10_000);
      await page.waitForSelector('#catalog-status[data-tone="ok"]', 10_000);
      const view = JSON.parse(
        await page.evaluate(() => {
          const stored = { provider: document.querySelector<HTMLInputElement>('input[name="provider"]:checked')?.value };
          return JSON.stringify({
            ...stored,
            keyState: document.getElementById('key-state')!.textContent,
            keyField: (document.getElementById('api-key') as HTMLInputElement).value,
            model: (document.getElementById('model') as HTMLSelectElement).value,
            voices: (document.getElementById('voice') as HTMLSelectElement).options.length,
          });
        }, ''),
      );
      findings.optionsPage = view;
      expect(view).toEqual({ provider: 'elevenlabs', keyState: 'A key is saved in this browser.', keyField: '', model: 'eleven_flash_v2_5', voices: 21 });
      const stored = JSON.parse(await page.evaluate(() => chrome.storage.local.get(null).then((s) => JSON.stringify(s)), ''));
      expect(stored.settings).toMatchObject({ provider: 'elevenlabs', elevenlabs: { modelId: 'eleven_flash_v2_5' } });
      expect(stored.apiKeys).toEqual({ elevenlabs: FAKE_KEY });
      expect(mock.requests.filter((r) => r.path === '/v2/voices').every((r) => r.key === FAKE_KEY)).toBe(true);
      await page.screenshot(await artifactPath(`${browserName}-options-saved.png`));
      return;
    }

    // Firefox: drivers can't open moz-extension:// pages, so load the options
    // page in an iframe inside the player frame. It gets storage there but
    // no permissions API, which also shows what happens when the permission
    // is missing.
    const page = await pageWithStorage({});
    const result = JSON.parse(
      await page.evaluateInFrame(
        PLAYER,
        async (key) => {
          const frame = document.createElement('iframe');
          frame.src = '/options.html';
          frame.style.cssText = 'position: fixed; inset: 0; width: 100%; height: 100%; border: 0; background: white';
          document.body.append(frame);
          await new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
          const doc = frame.contentDocument!;
          const wait = async (selector: string) => {
            for (let i = 0; i < 100 && !doc.querySelector(selector); i++) await new Promise((r) => setTimeout(r, 50));
            return doc.querySelector(selector)?.textContent ?? null;
          };
          await wait('html[data-ready="true"]');
          const radios = doc.querySelectorAll('input[name="provider"]').length;

          (doc.getElementById('api-key') as HTMLInputElement).value = key;
          doc.querySelector<HTMLInputElement>('input[value="elevenlabs"]')!.checked = true;
          doc.getElementById('save')!.click();
          const refused = await wait('#save-status[data-tone="error"]');

          doc.querySelector<HTMLInputElement>('input[value="webspeech"]')!.checked = true;
          doc.getElementById('save')!.click();
          const saved = await wait('#save-status[data-tone="ok"]');
          const keyState = doc.getElementById('key-state')!.textContent;
          frame.remove();
          return JSON.stringify({ radios, refused, saved, keyState });
        },
        FAKE_KEY,
      ),
    );
    findings.optionsPage = result;
    expect(result.radios).toBe(2);
    expect(result.refused).toMatch(/needs your permission to contact api\.elevenlabs\.io.*Settings were not saved\./);
    expect(result.saved).toMatch(/^Saved\./);
    expect(result.keyState).toBe('A key is saved in this browser.');
    const stored = await storageGet(page);
    expect(stored.settings).toMatchObject({ provider: 'webspeech' });
    expect(stored.apiKeys).toEqual({ elevenlabs: FAKE_KEY });
  });
});

declare const chrome: ExtensionGlobal;
