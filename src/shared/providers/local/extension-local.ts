/**
 * The built-in voice as the options page and player frame use it: the
 * worker bundled with the extension, and model files in the extension's
 * IndexedDB.
 */
import { browser } from 'wxt/browser';
import type { LocalArea } from '../../settings/store';
import { MODEL_VARIANTS, type ModelVariant, type ModelVariantId } from './catalog';
import { LocalVoiceClient, type WorkerLike } from './client';
import { idbFileStore, loadModelFiles, type FileStore } from './model-store';

/**
 * e2e builds only: a `storage.local` entry holding a stand-in model variant
 * (a tiny model on the test's fixture server). Production builds drop the
 * code that reads it (`manifest.e2e.test.ts` checks the bundles).
 */
export const E2E_LOCAL_VARIANT_KEY = 'e2eLocalVoiceVariant';

export function localArea(): LocalArea {
  return browser.storage.local as unknown as LocalArea;
}

let store: FileStore | null = null;
export function localFileStore(): FileStore {
  return (store ??= idbFileStore());
}

/** The variant to download. e2e builds may swap in the stand-in model. */
export async function resolveVariant(id: ModelVariantId): Promise<ModelVariant> {
  if (import.meta.env.MODE === 'e2e') {
    const stored = (await browser.storage.local.get(E2E_LOCAL_VARIANT_KEY))[E2E_LOCAL_VARIANT_KEY];
    if (stored && typeof stored === 'object') return { ...(stored as ModelVariant), id };
  }
  return MODEL_VARIANTS[id];
}

function createWorker(): WorkerLike {
  return new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'lectern-local-voice' }) as WorkerLike;
}

export function createExtensionLocalClient(): LocalVoiceClient {
  return new LocalVoiceClient({
    createWorker,
    loadFiles: () => loadModelFiles({ store: localFileStore(), area: localArea() }),
  });
}
