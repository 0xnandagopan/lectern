/**
 * Download, check, store and delete the built-in voice's model.
 *
 * - The weights live in IndexedDB in the extension origin, which the options
 *   page and the player frame share (spike-findings.md Q3: not partitioned).
 * - A small install record in `storage.local` says which variant is ready.
 *   Writing it last makes an install all-or-nothing, and its change event
 *   tells open player frames the voice appeared or went away.
 * - Every file must match its pinned size and SHA-256 before it is kept. A
 *   failed or cancelled download deletes what it stored.
 * - Downloads and deletes hold a Web Lock that every page of the extension
 *   shares, so two options tabs can't remove each other's files.
 */
import type { LocalArea } from '../../settings/store';
import { isModelVariantId, type ModelVariant, type ModelVariantId } from './catalog';
import type { ModelFiles } from './engine';
import { LocalVoiceError } from './errors';

export const LOCAL_VOICE_KEY = 'localVoice';

export interface InstallRecord {
  variant: ModelVariantId;
  bytes: number;
  installedAt: number;
  files: string[];
}

export function parseInstallRecord(raw: unknown): InstallRecord | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!isModelVariantId(r.variant) || typeof r.bytes !== 'number' || typeof r.installedAt !== 'number') return null;
  if (!Array.isArray(r.files) || !r.files.every((f) => typeof f === 'string')) return null;
  return { variant: r.variant, bytes: r.bytes, installedAt: r.installedAt, files: r.files as string[] };
}

export async function getInstallRecord(area: LocalArea): Promise<InstallRecord | null> {
  return parseInstallRecord((await area.get(LOCAL_VOICE_KEY))[LOCAL_VOICE_KEY]);
}

/** Model files by key. Keys are `<variant>/<file name>`, so a new download never touches the installed one. */
export interface FileStore {
  put(key: string, bytes: ArrayBuffer): Promise<void>;
  /** Missing keys are left out of the result. */
  getMany(keys: readonly string[]): Promise<Map<string, ArrayBuffer>>;
  deleteWithPrefix(prefix: string): Promise<void>;
  clear(): Promise<void>;
}

export class DownloadError extends Error {
  override readonly name = 'DownloadError';
}

export interface DownloadProgress {
  /** Bytes received so far, over all files. */
  loaded: number;
  total: number;
}

/** The part of `navigator.locks` used here. */
export interface Locks {
  request<T>(name: string, options: { ifAvailable: boolean }, callback: (lock: unknown) => Promise<T>): Promise<T>;
}

const LOCK_NAME = 'lectern-local-voice-model';

/** Runs `fn` while no other page downloads or deletes the model; refuses if one does. */
async function exclusive<T>(given: Locks | undefined, fn: () => Promise<T>): Promise<T> {
  const locks = given ?? (globalThis.navigator as { locks?: Locks } | undefined)?.locks;
  if (!locks) return fn();
  return locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
    if (lock === null) {
      throw new DownloadError('Another Lectern tab is downloading or deleting the voice. Try again when it finishes.');
    }
    return fn();
  });
}

export interface DownloadDeps {
  fetch(url: string, init: { signal: AbortSignal }): Promise<Response>;
  store: FileStore;
  area: LocalArea;
  signal: AbortSignal;
  onProgress?(progress: DownloadProgress): void;
  now?(): number;
  /** Defaults to `navigator.locks`. */
  locks?: Locks;
}

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * Downloads every file of `variant`, checks it and stores it, then writes
 * the install record and removes the other variant's files. Throws a
 * `DownloadError` with a message for the user, or an AbortError.
 */
export function downloadModel(variant: ModelVariant, deps: DownloadDeps): Promise<InstallRecord> {
  return exclusive(deps.locks, () => download(variant, deps));
}

async function download(variant: ModelVariant, deps: DownloadDeps): Promise<InstallRecord> {
  const { store, signal } = deps;
  const total = variant.files.reduce((sum, f) => sum + f.bytes, 0);
  let loaded = 0;
  const prefix = `${variant.id}/`;
  try {
    // Leftovers from a download that was interrupted (page closed).
    const installed = await getInstallRecord(deps.area);
    if (installed?.variant !== variant.id) await store.deleteWithPrefix(prefix);
    for (const file of variant.files) {
      if (signal.aborted) throw abortError();
      let response: Response;
      try {
        response = await deps.fetch(file.url, { signal });
      } catch (error) {
        if (signal.aborted) throw abortError();
        throw new DownloadError(`Could not reach ${hostOf(file.url)}. Check your connection and try again.`, { cause: error });
      }
      if (!response.ok) {
        throw new DownloadError(`${hostOf(file.url)} answered HTTP ${response.status} for ${file.name}.`);
      }
      const bytes = new Uint8Array(file.bytes);
      let received = 0;
      const reader = response.body?.getReader();
      if (!reader) throw new DownloadError(`${file.name} came back empty.`);
      for (;;) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch (error) {
          if (signal.aborted) throw abortError();
          throw new DownloadError(`The download of ${file.name} broke off. Try again.`, { cause: error });
        }
        if (chunk.done) break;
        if (received + chunk.value.length > file.bytes) {
          await reader.cancel().catch(() => {});
          throw new DownloadError(`${file.name} is larger than expected, so Lectern did not keep it.`);
        }
        bytes.set(chunk.value, received);
        received += chunk.value.length;
        loaded += chunk.value.length;
        deps.onProgress?.({ loaded, total });
      }
      if (received !== file.bytes) throw new DownloadError(`${file.name} is smaller than expected, so Lectern did not keep it.`);
      if ((await sha256Hex(bytes.buffer)) !== file.sha256) {
        throw new DownloadError(`${file.name} does not match its checksum, so Lectern did not keep it.`);
      }
      if (signal.aborted) throw abortError();
      try {
        await store.put(prefix + file.name, bytes.buffer);
      } catch (error) {
        throw new DownloadError('There is not enough storage space for the voice.', { cause: error });
      }
    }
    const record: InstallRecord = {
      variant: variant.id,
      bytes: total,
      installedAt: (deps.now ?? Date.now)(),
      files: variant.files.map((f) => f.name),
    };
    await deps.area.set({ [LOCAL_VOICE_KEY]: record });
    for (const other of ['compact', 'full'] as const) if (other !== variant.id) await store.deleteWithPrefix(`${other}/`);
    return record;
  } catch (error) {
    const installed = await getInstallRecord(deps.area).catch(() => null);
    if (installed?.variant !== variant.id) await store.deleteWithPrefix(prefix).catch(() => {});
    throw error;
  }
}

/** Removes the install record first, so no player starts loading files that are about to go. */
export function deleteModel(deps: { store: FileStore; area: LocalArea; locks?: Locks }): Promise<void> {
  return exclusive(deps.locks, async () => {
    await deps.area.remove(LOCAL_VOICE_KEY);
    await deps.store.clear();
  });
}

/** The installed model's files, by file name. Throws `model-missing` when anything is gone. */
export async function loadModelFiles(deps: { store: FileStore; area: LocalArea }): Promise<ModelFiles> {
  const record = await getInstallRecord(deps.area);
  if (!record) throw new LocalVoiceError('model-missing', 'The built-in voice is not downloaded.');
  const prefix = `${record.variant}/`;
  const found = await deps.store.getMany(record.files.map((name) => prefix + name));
  const files = new Map<string, ArrayBuffer>();
  for (const name of record.files) {
    const bytes = found.get(prefix + name);
    if (!bytes) throw new LocalVoiceError('model-missing', `The built-in voice is incomplete (${name} is missing).`);
    files.set(name, bytes);
  }
  return files;
}

const DB_NAME = 'lectern-local-voice';
const STORE = 'files';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new DOMException('Transaction aborted', 'AbortError'));
  });
}

/** IndexedDB in the current (extension) origin. */
export function idbFileStore(factory: IDBFactory = indexedDB): FileStore {
  let db: Promise<IDBDatabase> | null = null;
  const open = () =>
    (db ??= new Promise((resolve, reject) => {
      const req = factory.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        db = null;
        reject(req.error);
      };
    }));
  const tx = async (mode: IDBTransactionMode) => (await open()).transaction(STORE, mode);
  return {
    async put(key, bytes) {
      const t = await tx('readwrite');
      t.objectStore(STORE).put(bytes, key);
      await done(t);
    },
    async getMany(keys) {
      const t = await tx('readonly');
      const store = t.objectStore(STORE);
      const values = await Promise.all(keys.map((key) => request(store.get(key) as IDBRequest<ArrayBuffer | undefined>)));
      const out = new Map<string, ArrayBuffer>();
      keys.forEach((key, i) => {
        const value = values[i];
        if (value instanceof ArrayBuffer) out.set(key, value);
      });
      return out;
    },
    async deleteWithPrefix(prefix) {
      const t = await tx('readwrite');
      // Keys sort as strings: everything from `prefix` up to `prefix` + U+FFFF.
      t.objectStore(STORE).delete(IDBKeyRange.bound(prefix, `${prefix}￿`));
      await done(t);
    },
    async clear() {
      const t = await tx('readwrite');
      t.objectStore(STORE).clear();
      await done(t);
    },
  };
}
