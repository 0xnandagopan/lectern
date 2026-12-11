import type { TestPage } from './browsers';

/** Path of the player page, to run code in the player frame. */
export const PLAYER = 'player.html';

/** Runs in an extension page or frame: Firefox has `browser`, Chromium `chrome`. */
export type ExtensionGlobal = {
  storage: { local: { set(i: object): Promise<void>; get(k: unknown): Promise<object>; clear(): Promise<void> } };
};

/** Replaces everything in `storage.local` with `items`, from inside the player frame. */
export async function storageSet(page: TestPage, items: Record<string, unknown>): Promise<void> {
  await page.evaluateInFrame(
    PLAYER,
    async (json) => {
      const api =
        (globalThis as { browser?: ExtensionGlobal }).browser ??
        (globalThis as unknown as { chrome: ExtensionGlobal }).chrome;
      await api.storage.local.clear();
      await api.storage.local.set(JSON.parse(json) as object);
    },
    JSON.stringify(items),
  );
}

/** Writes `items` into `storage.local` and leaves the other keys alone. */
export async function storageUpdate(page: TestPage, items: Record<string, unknown>): Promise<void> {
  await page.evaluateInFrame(
    PLAYER,
    async (json) => {
      const api =
        (globalThis as { browser?: ExtensionGlobal }).browser ??
        (globalThis as unknown as { chrome: ExtensionGlobal }).chrome;
      await api.storage.local.set(JSON.parse(json) as object);
    },
    JSON.stringify(items),
  );
}

/** Everything in `storage.local`, read inside the frame whose URL contains `frameUrl`. */
export async function storageGet(page: TestPage, frameUrl = PLAYER): Promise<Record<string, unknown>> {
  return JSON.parse(
    await page.evaluateInFrame(
      frameUrl,
      async () => {
        const api =
          (globalThis as { browser?: ExtensionGlobal }).browser ??
          (globalThis as unknown as { chrome: ExtensionGlobal }).chrome;
        return JSON.stringify(await api.storage.local.get(null));
      },
      '',
    ),
  ) as Record<string, unknown>;
}
