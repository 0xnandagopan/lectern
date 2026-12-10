import { ATTR, E2E_ATTR, E2E_COMMAND_EVENT } from '@/shared/player/page-attributes';
import { PLAYER_HOST_TAG } from '@/shared/player/frame-host';
import type { E2eCommand } from '@/shared/player/e2e-hooks';
import type { ProbeName } from '@/shared/player/protocol';
import type { TestPage } from './browsers';

export const PLAYER_TIMEOUT_MS = 15_000;

export function attr(page: TestPage, name: string): Promise<string | null> {
  return page.evaluate((n) => document.documentElement.getAttribute(n), name);
}

export async function waitForAttr(
  page: TestPage,
  name: string,
  value?: string,
  timeoutMs = PLAYER_TIMEOUT_MS,
): Promise<void> {
  await page.waitForSelector(value === undefined ? `html[${name}]` : `html[${name}="${value}"]`, timeoutMs);
}

/** Sends a command to the e2e build's content script (see e2e-hooks.ts). */
export async function command(page: TestPage, cmd: E2eCommand): Promise<void> {
  await page.evaluate((json) => {
    const [eventName, detail] = JSON.parse(json) as [string, string];
    document.dispatchEvent(new CustomEvent(eventName, { detail }));
  }, JSON.stringify([E2E_COMMAND_EVENT, JSON.stringify(cmd)]));
}

async function runProbe(page: TestPage, attrName: string, send: () => Promise<void>, timeoutMs: number) {
  await page.evaluate((n) => document.documentElement.removeAttribute(n), attrName);
  await send();
  await waitForAttr(page, attrName, undefined, timeoutMs);
  return JSON.parse((await attr(page, attrName))!) as Record<string, unknown>;
}

/** Runs a spike probe inside the player frame and returns its result. */
export function frameProbe(page: TestPage, name: ProbeName, arg?: string, timeoutMs = PLAYER_TIMEOUT_MS) {
  return runProbe(
    page,
    `${E2E_ATTR.frameProbe}${name}`,
    () => command(page, { cmd: 'frame', message: { type: 'probe', name, ...(arg ? { arg } : {}) } }),
    timeoutMs,
  );
}

/** Runs the speech probe in the content script's own world. */
export function contentSpeechProbe(page: TestPage, timeoutMs = PLAYER_TIMEOUT_MS) {
  return contentProbe(page, 'speech', timeoutMs);
}

/** Runs a probe in the content script's own world. */
export function contentProbe(page: TestPage, name: 'speech' | 'storage', timeoutMs = PLAYER_TIMEOUT_MS) {
  return runProbe(
    page,
    `${E2E_ATTR.contentProbe}${name}`,
    () => command(page, { cmd: 'content-probe', name }),
    timeoutMs,
  );
}

export type Rect = [x: number, y: number, width: number, height: number];

/** Viewport rect of the player frame's host element. */
export async function playerRect(page: TestPage): Promise<Rect> {
  return page.evaluate((tag) => {
    const r = document.querySelector(tag)!.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height] as Rect;
  }, PLAYER_HOST_TAG);
}

/**
 * Clicks the middle of an element inside the player frame with a real mouse
 * click, which gives the frame a user gesture. The frame reports where its
 * elements are through the `layout` probe.
 */
export async function clickInFrame(
  page: TestPage,
  element: 'play' | 'stop' | 'label' | 'settings' | 'fallback',
): Promise<void> {
  const layout = await frameProbe(page, 'layout');
  const [x, y, w, h] = layout[element] as Rect;
  const [left, top] = await playerRect(page);
  await page.click(left + x + w / 2, top + y + h / 2);
}

export async function openConnected(page: TestPage, url: string): Promise<void> {
  await page.goto(url);
  await waitForAttr(page, ATTR.player, 'connected');
}

export async function sentenceRects(page: TestPage): Promise<number[][]> {
  return JSON.parse((await attr(page, E2E_ATTR.sentenceRects)) ?? '[]') as number[][];
}
