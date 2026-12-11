import { createHash } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ATTR, E2E_ATTR } from '@/shared/player/page-attributes';
import { E2E_LOCAL_VARIANT_KEY } from '@/shared/providers/local/extension-local';
import { SPEEDS } from '@/shared/settings/settings';
import { artifactPath, launchers, type BrowserName, type ExtensionSession, type TestPage } from './support/browsers';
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
  waitForAttr,
  type MenuItemView,
} from './support/player';
import { PLAYER, storageGet, storageSet, storageUpdate } from './support/storage';

const BUILDS: Record<BrowserName, string> = {
  chromium: CHROME_E2E_BUILD,
  firefox: FIREFOX_E2E_BUILD,
};

const ARTICLE = 'articles/simple-article.html';
/** A tiny model with Supertonic's inputs and outputs: a 220 Hz tone, 60 ms per character. */
const STANDIN_DIR = path.join(FIXTURES_DIR, 'local-voice/standin');

/**
 * Serves the stand-in model like Hugging Face's CDN does (CORS `*`). With
 * `hold` set, it sends half of each file and waits, so a test can see the
 * progress bar and press Cancel.
 */
async function startModelServer() {
  const files = new Map<string, Buffer>();
  for (const entry of await readdir(STANDIN_DIR, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    files.set(path.relative(STANDIN_DIR, full).split(path.sep).join('/'), await readFile(full));
  }
  const held: ServerResponse[] = [];
  const state = { hold: false, requests: [] as string[] };
  const server = createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname.slice(1));
    state.requests.push(name);
    const body = files.get(name);
    if (!body) {
      res.writeHead(404, { 'access-control-allow-origin': '*' }).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': body.length, 'access-control-allow-origin': '*' });
    if (!state.hold) {
      res.end(body);
      return;
    }
    res.write(body.subarray(0, Math.ceil(body.length / 2)));
    held.push(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // The order and names the engine looks up; URLs point at this server.
  const order = ['duration_predictor.onnx', 'text_encoder.onnx', 'vector_estimator.onnx', 'vocoder.onnx'];
  const variant = {
    name: 'Stand-in',
    description: 'A tiny test model.',
    files: [
      ...order.map((name) => ({ name, path: `onnx/${name}` })),
      { name: 'tts.json', path: 'tts.json' },
      { name: 'unicode_indexer.json', path: 'unicode_indexer.json' },
      ...[...files.keys()].filter((k) => k.startsWith('voice_styles/')).sort().map((k) => ({ name: k, path: k })),
    ].map(({ name, path: p }) => {
      const body = files.get(p)!;
      return { name, url: `${origin}/${p}`, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') };
    }),
  };
  return {
    origin,
    state,
    variant,
    totalBytes: variant.files.reduce((sum, f) => sum + f.bytes, 0),
    close: () => {
      held.splice(0).forEach((res) => res.destroy());
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe.each(Object.keys(BUILDS) as BrowserName[])('%s built-in voice', (browserName) => {
  let server: FixtureServer;
  let models: Awaited<ReturnType<typeof startModelServer>>;
  let session: ExtensionSession;
  const findings: Record<string, unknown> = {};
  const pages: TestPage[] = [];

  beforeAll(async () => {
    server = await startFixtureServer(FIXTURES_DIR);
    models = await startModelServer();
    session = await launchers[browserName](BUILDS[browserName]);
  });

  afterAll(async () => {
    await writeFile(await artifactPath(`${browserName}-local-voice.json`), `${JSON.stringify(findings, null, 2)}\n`);
    await session?.close('local-voice');
    await models?.close();
    await server?.close();
  });

  afterEach(async () => {
    models.state.hold = false;
    await Promise.all(pages.splice(0).map((p) => p.close().catch(() => {})));
  });

  async function connectedPage(): Promise<TestPage> {
    const page = await session.newPage();
    pages.push(page);
    await openConnected(page, server.url(ARTICLE));
    return page;
  }

  /** Keys of the model files in the extension's IndexedDB, as the player frame sees them. */
  async function storedFiles(page: TestPage): Promise<string[]> {
    return JSON.parse(
      await page.evaluateInFrame(
        PLAYER,
        () =>
          new Promise<string>((resolve, reject) => {
            const open = indexedDB.open('lectern-local-voice', 1);
            open.onupgradeneeded = () => open.result.createObjectStore('files');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const keys = open.result.transaction('files').objectStore('files').getAllKeys();
              keys.onsuccess = () => {
                open.result.close();
                resolve(JSON.stringify(keys.result));
              };
            };
          }),
        '',
      ),
    ) as string[];
  }

  /** Runs a step in the options page. `waitMs` bounds how long the step waits for its result. */
  type OptionsStep = (step: string, waitMs?: number) => Promise<Record<string, unknown>>;
  interface OptionsHandle {
    run: OptionsStep;
    page: TestPage;
    close(): Promise<void>;
  }

  /**
   * Opens the options page and returns a function that runs a step in it.
   * Chromium opens it as a tab. Firefox drivers can't open moz-extension://
   * pages, and Chromium won't load options.html in a frame, so on Firefox it
   * runs in an iframe inside the player frame. Drivers don't list frames
   * nested in the player frame, so steps reach in through the player frame.
   * Both share the extension's IndexedDB with the player.
   */
  async function openOptions(page: TestPage): Promise<OptionsHandle> {
    if (browserName === 'chromium') {
      const options = await session.newPage();
      pages.push(options);
      await options.goto(session.extensionUrl!('options.html'));
      await options.waitForSelector('html[data-ready="true"]', 10_000);
      return {
        page: options,
        run: async (step, waitMs) => JSON.parse(await options.evaluate(optionsStep, JSON.stringify({ step, waitMs, nested: false }))),
        close: () => options.close(),
      };
    }
    await page.evaluateInFrame(
      PLAYER,
      async () => {
        const frame = document.createElement('iframe');
        frame.src = '/options.html';
        frame.id = 'e2e-options';
        frame.style.cssText = 'position: fixed; inset: 0; width: 100%; height: 100%; border: 0; background: white';
        document.body.append(frame);
        await new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
        return '';
      },
      '',
    );
    await expect
      .poll(
        () =>
          page.evaluateInFrame(
            PLAYER,
            () => document.querySelector<HTMLIFrameElement>('#e2e-options')?.contentDocument?.documentElement.dataset.ready ?? '',
            '',
          ),
        { timeout: 10_000 },
      )
      .toBe('true');
    return {
      page,
      run: async (step, waitMs) => JSON.parse(await page.evaluateInFrame(PLAYER, optionsStep, JSON.stringify({ step, waitMs, nested: true }))),
      close: async () => {
        await page.evaluateInFrame(PLAYER, () => (document.querySelector('#e2e-options')?.remove(), ''), '');
      },
    };
  }

  /** Runs in the options page (or the frame holding it): one step, then what the page shows. */
  async function optionsStep(arg: string): Promise<string> {
    const { step: s, nested, waitMs = 15_000 } = JSON.parse(arg) as { step: string; nested: boolean; waitMs?: number };
    const doc = nested ? document.querySelector<HTMLIFrameElement>('#e2e-options')!.contentDocument! : document;
    const $ = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T;
    // Keep the section on screen for the screenshots.
    $('local-download').scrollIntoView({ block: 'center' });
    const view = () => ({
      state: $('local-state').textContent,
      status: $('local-status').textContent,
      tone: $('local-status').dataset.tone ?? null,
      download: $<HTMLButtonElement>('local-download').disabled ? 'disabled' : $('local-download').textContent,
      progressShown: !$('local-progress').hidden,
      progress: [$<HTMLProgressElement>('local-progress').value, $<HTMLProgressElement>('local-progress').max],
      cancelShown: !$('local-cancel').hidden,
      testEnabled: !$<HTMLButtonElement>('test-local').disabled,
      deleteEnabled: !$<HTMLButtonElement>('local-delete').disabled,
      recommended: !$('local-recommended').hidden,
      source: $('local-source').textContent,
    });
    const waitFor = async (check: () => boolean, ms = waitMs) => {
      const end = Date.now() + ms;
      while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
      return check();
    };
    if (s === 'view') return JSON.stringify(view());
    if (s === 'accept') {
      $<HTMLInputElement>('local-accept').click();
      return JSON.stringify(view());
    }
    if (s === 'download') {
      $('local-download').click();
      return JSON.stringify({ ok: await waitFor(() => !$('local-progress').hidden), ...view() });
    }
    if (s === 'wait-progress') {
      return JSON.stringify({ ok: await waitFor(() => $<HTMLProgressElement>('local-progress').value > 0), ...view() });
    }
    if (s === 'cancel') {
      $('local-cancel').click();
      return JSON.stringify({ ok: await waitFor(() => $('local-cancel').hidden === true), ...view() });
    }
    if (s === 'wait-done') {
      return JSON.stringify({ ok: await waitFor(() => $('local-status').dataset.tone === 'ok'), ...view() });
    }
    if (s === 'test') {
      const start = performance.now();
      $('test-local').click();
      // The click sets an 'info' status; the sample ends it with 'ok' or 'error'.
      await waitFor(() => $('local-status').dataset.tone !== 'info');
      return JSON.stringify({ ms: Math.round(performance.now() - start), ...view() });
    }
    if (s === 'save-local') {
      doc.querySelector<HTMLInputElement>('input[name="provider"][value="local"]')!.checked = true;
      $('save').click();
      await waitFor(() => Boolean($('save-status').dataset.tone));
      return JSON.stringify({ ...view(), save: $('save-status').textContent, saveTone: $('save-status').dataset.tone });
    }
    if (s === 'delete') {
      $('local-delete').click();
      await waitFor(() => $('local-state').textContent === 'Not downloaded.');
      await waitFor(() => /Deleted/.test($('local-status').textContent ?? ''));
      const provider = doc.querySelector<HTMLInputElement>('input[name="provider"]:checked')?.value;
      return JSON.stringify({ provider, ...view() });
    }
    throw new Error(`unknown step ${s}`);
  }

  /** Downloads the stand-in model, saves the built-in voice, and reloads `page` with it. */
  async function useBuiltInVoice(page: TestPage, extra: Record<string, unknown> = {}): Promise<void> {
    await storageSet(page, { [E2E_LOCAL_VARIANT_KEY]: models.variant });
    const options = await openOptions(page);
    await options.run('accept');
    await options.run('download');
    expect((await options.run('wait-done')).ok).toBe(true);
    expect((await options.run('save-local')).saveTone).toBe('ok');
    await options.close();
    if (Object.keys(extra).length) await storageUpdate(page, extra);
    await page.reload();
    await waitForAttr(page, ATTR.player, 'connected');
  }

  async function pressPlay(page: TestPage): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      await clickInFrame(page, 'play');
      try {
        await page.waitForSelector(`html[${ATTR.state}]:not([${ATTR.state}="idle"])`, 3_000);
        return;
      } catch {
        // A click right after the frame loads sometimes misses; try again.
      }
    }
    throw new Error(`Play did not start: state ${await attr(page, ATTR.state)}`);
  }

  it('downloads only after consent, shows progress, cancels, and deletes', async () => {
    const page = await connectedPage();
    await storageSet(page, { [E2E_LOCAL_VARIANT_KEY]: models.variant });
    const options = await openOptions(page);

    const before = await options.run('view');
    await options.page.screenshot(await artifactPath(`${browserName}-local-options-before.png`));
    expect(before).toMatchObject({ state: 'Not downloaded.', download: 'disabled', testEnabled: false, deleteEnabled: false, recommended: false });
    expect(before.source).toMatch(/huggingface\.co\/2DTi\/supertonic2-int8-onnx.*Hugging Face sees your IP address/);
    expect(models.state.requests).toEqual([]);
    const ticked = await options.run('accept');
    expect(ticked.download).toBe('Download 73 MB');

    // Cancel part-way: the server holds each file at half.
    models.state.hold = true;
    expect((await options.run('download')).ok).toBe(true);
    const midway = await options.run('wait-progress');
    expect(midway).toMatchObject({ ok: true, progressShown: true, cancelShown: true, download: 'disabled' });
    expect(midway.status).toMatch(/^Downloading from huggingface\.co: \d+ kB of 18 kB\.$/);
    expect((midway.progress as number[])[1]).toBe(models.totalBytes);
    await options.page.screenshot(await artifactPath(`${browserName}-local-options-progress.png`));
    const cancelled = await options.run('cancel');
    expect(cancelled).toMatchObject({ ok: true, status: 'Download cancelled. Nothing was kept.', state: 'Not downloaded.', progressShown: false });
    expect(await storedFiles(page)).toEqual([]);
    findings.cancel = { requestsBeforeCancel: models.state.requests.length, status: cancelled.status };

    models.state.hold = false;
    models.state.requests.length = 0;
    await options.run('download');
    const done = await options.run('wait-done');
    expect(done).toMatchObject({ ok: true, testEnabled: true, deleteEnabled: true, recommended: true });
    expect(done.state).toMatch(/^Downloaded: Compact, 18 kB, stored in this browser\.$/);
    expect(models.state.requests).toHaveLength(models.variant.files.length);
    expect((await storedFiles(page)).sort()).toEqual(models.variant.files.map((f) => `compact/${f.name}`).sort());
    await options.page.screenshot(await artifactPath(`${browserName}-local-options-downloaded.png`));

    // Test voice runs the model in the worker and plays the result.
    const tested = await options.run('test');
    findings.testVoice = tested.status;
    expect(tested.status).toBe('Playing the sample.');

    const saved = await options.run('save-local');
    expect(saved).toMatchObject({ saveTone: 'ok' });

    await options.page.screenshot(await artifactPath(`${browserName}-local-options-saved.png`));
    const deleted = await options.run('delete');
    expect(deleted).toMatchObject({
      provider: 'webspeech',
      state: 'Not downloaded.',
      status: 'Deleted the downloaded voice. Lectern uses the browser voice now.',
      testEnabled: false,
    });
    expect(await storedFiles(page)).toEqual([]);
    await options.page.screenshot(await artifactPath(`${browserName}-local-options-deleted.png`));
    findings.optionsFlow = { before, midway, done, deleted };
  });

  it('reads with the built-in voice, sentence by sentence', async () => {
    const page = await connectedPage();
    await useBuiltInVoice(page);
    const layout = await frameProbe(page, 'layout');
    expect(layout).toMatchObject({ provider: 'local', providerLabel: 'Built-in voice' });

    const spans = JSON.parse((await attr(page, E2E_ATTR.spans)) ?? '[]') as string[];
    expect(spans.length).toBeGreaterThan(2);
    const started = Date.now();
    await pressPlay(page);
    await page.waitForSelector(`html[${ATTR.sentence}="0"], html[${ATTR.error}]`, 30_000);
    const firstAudioMs = Date.now() - started;
    if (browserName === 'firefox') {
      // Headless Firefox has no audio sink (spike Q1): the element gets the
      // audio, then fails with MediaError 3, sometimes before sentence 0 is
      // marked. Seeking still makes the worker voice each sentence and moves
      // the highlight, one sentence at a time.
      await waitForAttr(page, ATTR.error, undefined, 30_000);
      expect(await attr(page, ATTR.error)).toBe('audio-error: The audio could not be played.');
      // The error shows in the bubble above the bar, offering the browser voice.
      const bubble = await frameProbe(page, 'layout');
      expect(bubble.message).toBe('The audio could not be played.');
      expect(bubble.fallback).not.toBeNull();
      const reached: string[] = [];
      for (const index of [1, 2]) {
        await command(page, { cmd: 'frame', message: { type: 'seek', index, play: true } });
        await waitForAttr(page, ATTR.sentence, String(index), 30_000);
        reached.push((await attr(page, ATTR.sentence))!);
        await page.screenshot(await artifactPath(`${browserName}-local-sentence-${index}.png`));
      }
      expect(reached).toEqual(['1', '2']);
      findings.player = { firstAudioMs, reachedBySeek: reached, started: await attr(page, E2E_ATTR.started) };
      return;
    }
    expect(await attr(page, ATTR.error)).toBeNull();
    await page.screenshot(await artifactPath(`${browserName}-local-sentence-0.png`));
    // The stand-in speaks 60 ms per character, so sentence 1 starts a few seconds later.
    await waitForAttr(page, ATTR.sentence, '1', 30_000);
    await page.screenshot(await artifactPath(`${browserName}-local-sentence-1.png`));
    await waitForAttr(page, ATTR.sentence, '2', 30_000);
    const order = JSON.parse((await attr(page, E2E_ATTR.started)) ?? '[]') as number[];
    expect(order.slice(0, 3)).toEqual([0, 1, 2]);
    expect(await attr(page, ATTR.error)).toBeNull();
    findings.player = { firstAudioMs, started: order };
  });

  it('offers every speed with the built-in voice and plays at the chosen rate, pitch kept', async () => {
    const page = await connectedPage();
    // A saved 0.25x, which the browser voice can't play, applies as is here.
    await useBuiltInVoice(page, { speed: 0.25 });
    await hoverInFrame(page, 'play');
    await clickInFrame(page, 'speed');
    const view = await frameProbe(page, 'layout');
    const items = view.menuItems as MenuItemView[];
    expect(view.provider).toBe('local');
    expect(view.speedLabel).toBe('0.25x');
    expect(items.map((i) => i.speed)).toEqual([...SPEEDS].reverse());
    expect(items.filter((i) => i.disabled)).toEqual([]);
    expect(items.filter((i) => i.checked).map((i) => i.speed)).toEqual([0.25]);
    await page.screenshot(await artifactPath(`${browserName}-local-speed-menu.png`));
    // Close the menu again without choosing.
    await chooseSpeed(page, 0.25);

    await pressPlay(page);
    await page.waitForSelector(`html[${ATTR.sentence}="0"], html[${ATTR.error}]`, 30_000);
    const playback = async () => (await frameProbe(page, 'playback')) as unknown as Array<{ playbackRate: number; preservesPitch: boolean }>;
    // Headless Firefox can't play the audio (see above), but the element still gets the rate.
    await expect.poll(async () => (await playback()).length, { timeout: 15_000 }).toBeGreaterThan(0);
    const atQuarter = await playback();
    expect(atQuarter.every((a) => a.playbackRate === 0.25 && a.preservesPitch)).toBe(true);

    await hoverInFrame(page, 'play');
    await chooseSpeed(page, 2);
    expect((await frameProbe(page, 'layout')).speedLabel).toBe('2x');
    await expect.poll(async () => (await storageGet(page)).speed).toBe(2);
    if (browserName === 'firefox') {
      // The failed element is gone; a seek makes the worker voice the next sentence at 2x.
      await command(page, { cmd: 'frame', message: { type: 'seek', index: 1, play: true } });
    }
    await expect.poll(async () => (await playback()).at(-1)?.playbackRate, { timeout: 15_000 }).toBe(2);
    const atTwo = await playback();
    expect(atTwo.at(-1)!.preservesPitch).toBe(true);
    findings.speed = { menu: items.map(({ speed, disabled, checked }) => ({ speed, disabled, checked })), atQuarter, atTwo };
  });

  /**
   * The real model from Hugging Face: checks the download works from the
   * extension (CORS, hashes) and measures it. It downloads 73 MB, so it runs
   * only with LECTERN_LOCAL_VOICE_LIVE=1. Results go to
   * `.artifacts/e2e/<browser>-local-voice.json` under `live`.
   */
  it.skipIf(process.env.LECTERN_LOCAL_VOICE_LIVE !== '1')(
    'downloads the real model and reads with it (live)',
    async () => {
      const live: Record<string, unknown> = {};
      findings.live = live;
      const page = await connectedPage();
      await storageSet(page, {});
      const options = await openOptions(page);
      await options.run('accept');
      const downloadStart = Date.now();
      await options.run('download');
      let done: Record<string, unknown> = {};
      for (let i = 0; i < 20 && !done.ok; i++) {
        done = await options.run('wait-done', 30_000);
        if (done.tone === 'error') break;
      }
      live.download = { ms: Date.now() - downloadStart, state: done.state, status: done.status };
      expect(done).toMatchObject({ ok: true, state: 'Downloaded: Compact, 73 MB, stored in this browser.' });

      // Test voice: the first one starts the worker and loads the model.
      const cold = await options.run('test', 120_000);
      const warm = await options.run('test', 120_000);
      live.testVoice = { coldMs: cold.ms, warmMs: warm.ms, status: warm.status };
      expect(warm.status).toBe('Playing the sample.');
      expect((await options.run('save-local')).saveTone).toBe('ok');
      // One model in memory at a time on this small VM.
      await options.close();

      await page.reload();
      await waitForAttr(page, ATTR.player, 'connected');
      const spans = JSON.parse((await attr(page, E2E_ATTR.spans)) ?? '[]') as string[];
      const playStart = Date.now();
      await pressPlay(page);
      await page.waitForSelector(`html[${ATTR.sentence}="0"], html[${ATTR.error}]`, 120_000);
      live.firstAudioColdMs = Date.now() - playStart;
      expect(browserName === 'firefox' || (await attr(page, ATTR.error)) === null).toBe(true);

      if (browserName === 'chromium') {
        // Sentence starts while it reads on its own: a gap longer than the
        // sentence's audio would mean the next sentence wasn't ready.
        const starts: Array<{ index: string | null; at: number }> = [{ index: '0', at: 0 }];
        while (starts.length < 6 && Date.now() - playStart < 120_000) {
          const index = await attr(page, ATTR.sentence);
          if (index !== starts.at(-1)!.index) starts.push({ index, at: Date.now() - playStart - (live.firstAudioColdMs as number) });
          await new Promise((r) => setTimeout(r, 50));
        }
        live.sentenceStarts = starts.map((s) => ({ ...s, chars: spans[Number(s.index)]?.length }));
        live.error = await attr(page, ATTR.error);
        expect(starts.map((s) => s.index)).toEqual(['0', '1', '2', '3', '4', '5']);
        await page.screenshot(await artifactPath(`${browserName}-local-live-reading.png`));
      }

      // Seek latency: from a seek to the new sentence's audio starting.
      const seeks: Array<{ index: number; chars: number; ms: number }> = [];
      for (const index of [8, 3, 10]) {
        const start = Date.now();
        await command(page, { cmd: 'frame', message: { type: 'seek', index, play: true } });
        await waitForAttr(page, ATTR.sentence, String(index), 60_000);
        seeks.push({ index, chars: spans[index]!.length, ms: Date.now() - start });
      }
      live.seeks = seeks;
      await command(page, { cmd: 'frame', message: { type: 'pause' } });
    },
    600_000,
  );
});
