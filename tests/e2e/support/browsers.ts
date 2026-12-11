import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import puppeteer from 'puppeteer-core';
import { ARTIFACTS_DIR } from './paths';

export type BrowserName = 'chromium' | 'firefox';

/**
 * The page operations tests share across Playwright (Chromium) and Puppeteer
 * (Firefox). `evaluate` runs `fn` in the page's main world, not in the
 * content script's world.
 */
export interface TestPage {
  goto(url: string): Promise<void>;
  waitForSelector(selector: string, timeoutMs: number): Promise<void>;
  evaluate<T>(fn: (arg: string) => T, arg: string): Promise<T>;
  screenshot(file: string): Promise<void>;
  /** A real mouse click at viewport coordinates. It counts as a user gesture. */
  click(x: number, y: number): Promise<void>;
  /** Moves the mouse to viewport coordinates, for hover states. */
  move(x: number, y: number): Promise<void>;
  /**
   * Runs `fn` in the main world of the first frame whose URL contains
   * `urlPart`, such as the player frame. Extension frames see the extension
   * APIs there (`browser` on Firefox, `chrome` on Chromium).
   */
  evaluateInFrame<T>(urlPart: string, fn: (arg: string) => T, arg: string): Promise<T>;
  reload(): Promise<void>;
  close(): Promise<void>;
}

export interface LaunchOptions {
  /**
   * Turn third-party storage partitioning back on. Both drivers switch it off
   * by default: Playwright disables Chromium's ThirdPartyStoragePartitioning
   * feature, and Puppeteer's Firefox profile sets cookieBehavior 0. Shipped
   * browsers partition, so storage probes need this.
   */
  storagePartitioning?: boolean;
}

export interface ExtensionSession {
  browserName: BrowserName;
  /** Chromium extension id, or the gecko id on Firefox. */
  extensionId: string;
  /**
   * URL of a page inside the extension, e.g. `player.html`. Chromium only:
   * Firefox assigns a random moz-extension:// UUID per install, and WebDriver
   * BiDi refuses to navigate to extension pages.
   */
  extensionUrl?: (file: string) => string;
  /**
   * Runs `fn` in the extension's background service worker. Chromium only:
   * WebDriver BiDi gives Puppeteer no handle on Firefox's background page.
   */
  evaluateInBackground?: <T>(fn: (arg: string) => T, arg: string) => Promise<T>;
  newPage(): Promise<TestPage>;
  /** URLs of the open tabs. Firefox leaves out moz-extension:// tabs. */
  pageUrls(): Promise<string[]>;
  /** Console lines from every page opened in this session. */
  logs: string[];
  /** Writes `logs` to `.artifacts/e2e/<browser>-<name>.log`, then closes. */
  close(logName: string): Promise<void>;
}

const LAUNCH_TIMEOUT_MS = 30_000;

function frameWith<F extends { url(): string }>(frames: F[], urlPart: string): F {
  const frame = frames.find((f) => f.url().includes(urlPart));
  if (!frame) throw new Error(`no frame whose URL contains ${urlPart}`);
  return frame;
}

export async function artifactPath(file: string): Promise<string> {
  await mkdir(ARTIFACTS_DIR, { recursive: true });
  return path.join(ARTIFACTS_DIR, file);
}

async function writeLog(name: string, logs: string[]): Promise<void> {
  await writeFile(await artifactPath(name), `${logs.join('\n')}\n`);
}

/** Runs `setup`; if it throws, closes the half-started browser and rethrows. */
async function closeOnError<T>(close: () => Promise<unknown>, setup: () => Promise<T>): Promise<T> {
  try {
    return await setup();
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}

/** Saves the log, then closes the browser even if saving failed. */
async function saveLogAndClose(
  logName: string,
  logs: string[],
  close: () => Promise<unknown>,
): Promise<void> {
  try {
    await writeLog(logName, logs);
  } finally {
    await close();
  }
}

/**
 * Playwright's bundled Chromium with the unpacked extension loaded.
 * Playwright passes --no-sandbox by default (`chromiumSandbox: false`).
 */
export async function launchChromium(
  extensionDir: string,
  options: LaunchOptions = {},
): Promise<ExtensionSession> {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    timeout: LAUNCH_TIMEOUT_MS,
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      // Chromium keeps the last --disable-features, so this replaces
      // Playwright's list, which includes ThirdPartyStoragePartitioning.
      ...(options.storagePartitioning ? ['--disable-features=Translate'] : []),
    ],
  });
  const logs: string[] = [];
  context.on('console', (msg) => logs.push(`[${msg.type()}] ${msg.text()}`));

  const backgroundWorker = async () =>
    context.serviceWorkers()[0] ??
    (await context.waitForEvent('serviceworker', { timeout: LAUNCH_TIMEOUT_MS }));
  const extensionId = await closeOnError(
    () => context.close(),
    async () => new URL((await backgroundWorker()).url()).host,
  );

  return {
    browserName: 'chromium',
    extensionId,
    extensionUrl: (file) => `chrome-extension://${extensionId}/${file}`,
    evaluateInBackground: async (fn, arg) => (await backgroundWorker()).evaluate(fn, arg),
    logs,
    newPage: async () => {
      const page = await context.newPage();
      return {
        goto: async (url) => void (await page.goto(url)),
        waitForSelector: async (selector, timeout) =>
          void (await page.waitForSelector(selector, { timeout })),
        evaluate: (fn, arg) => page.evaluate(fn, arg),
        screenshot: async (file) => void (await page.screenshot({ path: file })),
        click: (x, y) => page.mouse.click(x, y),
        move: (x, y) => page.mouse.move(x, y),
        evaluateInFrame: (urlPart, fn, arg) => frameWith(page.frames(), urlPart).evaluate(fn, arg),
        reload: async () => void (await page.reload()),
        close: () => page.close(),
      };
    },
    pageUrls: async () => context.pages().map((p) => p.url()),
    close: (logName) => saveLogAndClose(`chromium-${logName}.log`, logs, () => context.close()),
  };
}

/** Firefox's shipped Total Cookie Protection (dFPI), which Puppeteer turns off. */
const FIREFOX_PARTITIONING_PREFS = {
  'network.cookie.cookieBehavior': 5,
  'browser.contentblocking.features.standard': '-tp,tpPrivate,cookieBehavior5,cookieBehaviorPBM5,cm,fp,stp,lvl2',
};

/**
 * Mozilla Firefox through Puppeteer and WebDriver BiDi, with the extension
 * installed as a temporary add-on. Playwright's Firefox can't load extensions.
 */
export async function launchFirefox(
  extensionDir: string,
  options: LaunchOptions = {},
): Promise<ExtensionSession> {
  const executablePath = process.env.LECTERN_FIREFOX_BIN;
  if (!executablePath) {
    throw new Error(
      'LECTERN_FIREFOX_BIN is not set. Run `source ~/.config/lectern/headless-env.sh` ' +
        'or point it at a Firefox 140+ binary.',
    );
  }
  const browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath,
    headless: true,
    enableExtensions: true,
    timeout: LAUNCH_TIMEOUT_MS,
    ...(options.storagePartitioning ? { extraPrefsFirefox: FIREFOX_PARTITIONING_PREFS } : {}),
  });
  const extension = await closeOnError(
    () => browser.close(),
    () => browser.installExtension(extensionDir),
  );
  const logs: string[] = [];

  return {
    browserName: 'firefox',
    extensionId: extension.id,
    logs,
    newPage: async () => {
      const page = await browser.newPage();
      page.on('console', (msg) => logs.push(`[${msg.type()}] ${msg.text()}`));
      return {
        goto: async (url) => void (await page.goto(url)),
        waitForSelector: async (selector, timeout) =>
          void (await page.waitForSelector(selector, { timeout })),
        evaluate: (fn, arg) => page.evaluate(fn, arg) as Promise<Awaited<ReturnType<typeof fn>>>,
        screenshot: async (file) => void (await page.screenshot({ path: file })),
        click: (x, y) => page.mouse.click(x, y),
        move: (x, y) => page.mouse.move(x, y),
        evaluateInFrame: (urlPart, fn, arg) =>
          frameWith(page.frames(), urlPart).evaluate(fn, arg) as Promise<Awaited<ReturnType<typeof fn>>>,
        reload: async () => void (await page.reload()),
        close: () => page.close(),
      };
    },
    pageUrls: async () => (await browser.pages()).map((p) => p.url()),
    close: (logName) => saveLogAndClose(`firefox-${logName}.log`, logs, () => browser.close()),
  };
}

export const launchers: Record<
  BrowserName,
  (extensionDir: string, options?: LaunchOptions) => Promise<ExtensionSession>
> = {
  chromium: launchChromium,
  firefox: launchFirefox,
};
