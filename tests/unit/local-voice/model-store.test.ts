// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { ModelVariant } from '@/shared/providers/local/catalog';
import {
  DownloadError,
  LOCAL_VOICE_KEY,
  deleteModel,
  downloadModel,
  getInstallRecord,
  loadModelFiles,
  type FileStore,
} from '@/shared/providers/local/model-store';
import type { LocalArea } from '@/shared/settings/store';

function memoryArea(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = structuredClone(initial);
  const area: LocalArea = {
    get: async (keys) => Object.fromEntries([keys].flat().filter((k) => k in data).map((k) => [k, data[k]])),
    set: async (items) => void Object.assign(data, structuredClone(items)),
    remove: async (keys) => [keys].flat().forEach((k) => delete data[k]),
  };
  return { area, data };
}

function memoryStore(): FileStore & { files: Map<string, ArrayBuffer> } {
  const files = new Map<string, ArrayBuffer>();
  return {
    files,
    put: async (key, bytes) => void files.set(key, bytes),
    getMany: async (keys) => new Map(keys.filter((k) => files.has(k)).map((k) => [k, files.get(k)!])),
    deleteWithPrefix: async (prefix) => [...files.keys()].filter((k) => k.startsWith(prefix)).forEach((k) => files.delete(k)),
    clear: async () => files.clear(),
  };
}

const bytesOf = (text: string) => new TextEncoder().encode(text);
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

const CONTENT: Record<string, Uint8Array> = { 'a.onnx': bytesOf('first model file'), 'b.json': bytesOf('{"second":true}') };

function variant(id: 'compact' | 'full' = 'compact', override: Partial<Record<string, { bytes?: number; sha256?: string }>> = {}): ModelVariant {
  return {
    id,
    name: id,
    description: '',
    files: Object.entries(CONTENT).map(([name, data]) => ({
      name,
      url: `https://huggingface.co/x/y/resolve/0/${name}`,
      bytes: override[name]?.bytes ?? data.length,
      sha256: override[name]?.sha256 ?? sha(data),
    })),
  };
}

/** Serves CONTENT in two chunks per file. `serve` can replace a file's response. */
function server(serve: (name: string, signal: AbortSignal) => Response | Promise<Response | undefined> | undefined = () => undefined) {
  return vi.fn(async (url: string, init: { signal: AbortSignal }) => {
    const name = url.split('/').at(-1)!;
    const custom = await serve(name, init.signal);
    if (custom) return custom;
    const data = CONTENT[name]!;
    const half = Math.ceil(data.length / 2);
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(data.slice(0, half));
          controller.enqueue(data.slice(half));
          controller.close();
        },
      }),
    );
  });
}

function setup(serve?: Parameters<typeof server>[0], area = memoryArea()) {
  const store = memoryStore();
  const controller = new AbortController();
  const progress: Array<[number, number]> = [];
  const deps = {
    fetch: server(serve),
    store,
    area: area.area,
    signal: controller.signal,
    onProgress: ({ loaded, total }: { loaded: number; total: number }) => progress.push([loaded, total]),
    now: () => 1234,
  };
  return { deps, store, data: area.data, controller, progress };
}

describe('downloadModel', () => {
  it('stores checked files, reports progress, then writes the record and drops the other variant', async () => {
    const area = memoryArea();
    const { deps, store, data, progress } = setup(undefined, area);
    store.files.set('full/old.onnx', new ArrayBuffer(4));

    const record = await downloadModel(variant(), deps);

    const total = CONTENT['a.onnx']!.length + CONTENT['b.json']!.length;
    expect(record).toEqual({ variant: 'compact', bytes: total, installedAt: 1234, files: ['a.onnx', 'b.json'] });
    expect(data[LOCAL_VOICE_KEY]).toEqual(record);
    expect([...store.files.keys()].sort()).toEqual(['compact/a.onnx', 'compact/b.json']);
    expect(progress).toHaveLength(4);
    expect(progress.at(-1)).toEqual([total, total]);
    expect(progress.map(([loaded]) => loaded)).toEqual([...progress.map(([loaded]) => loaded)].sort((a, b) => a - b));

    const files = await loadModelFiles({ store, area: area.area });
    expect(new TextDecoder().decode(files.get('b.json'))).toBe('{"second":true}');
  });

  it('keeps nothing when a file does not match its checksum', async () => {
    const { deps, store, data } = setup();
    await expect(downloadModel(variant('compact', { 'b.json': { sha256: '0'.repeat(64) } }), deps)).rejects.toThrow(
      new DownloadError('b.json does not match its checksum, so Lectern did not keep it.'),
    );
    expect(store.files.size).toBe(0);
    expect(data[LOCAL_VOICE_KEY]).toBeUndefined();
  });

  it('stops reading a file that is larger than pinned, and refuses one that is smaller', async () => {
    const big = setup();
    await expect(downloadModel(variant('compact', { 'a.onnx': { bytes: 4 } }), big.deps)).rejects.toThrow(/a\.onnx is larger than expected/);
    expect(big.store.files.size).toBe(0);

    const small = setup();
    await expect(downloadModel(variant('compact', { 'b.json': { bytes: 400 } }), small.deps)).rejects.toThrow(/b\.json is smaller than expected/);
    expect(small.store.files.size).toBe(0);
  });

  it('says what went wrong with the server or the network', async () => {
    const http = setup((name) => (name === 'b.json' ? new Response('gone', { status: 404 }) : undefined));
    await expect(downloadModel(variant(), http.deps)).rejects.toThrow('huggingface.co answered HTTP 404 for b.json.');
    expect(http.store.files.size).toBe(0);

    const offline = setup(() => {
      throw new TypeError('Failed to fetch');
    });
    await expect(downloadModel(variant(), offline.deps)).rejects.toThrow('Could not reach huggingface.co. Check your connection and try again.');
  });

  it('stops on cancel and deletes what it stored', async () => {
    let release!: () => void;
    const { deps, store, controller } = setup((name, signal) => {
      if (name !== 'b.json') return undefined;
      return new Promise<Response>((_resolve, reject) => {
        release = () => reject(new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', () => release());
      });
    });
    const pending = downloadModel(variant(), deps);
    await vi.waitFor(() => expect(store.files.has('compact/a.onnx')).toBe(true));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(store.files.size).toBe(0);
  });

  it('leaves the installed voice alone when downloading it again fails', async () => {
    const area = memoryArea();
    const first = setup(undefined, area);
    await downloadModel(variant(), first.deps);
    const again = { ...first.deps, fetch: server(() => new Response('no', { status: 500 })) };
    await expect(downloadModel(variant(), again)).rejects.toBeInstanceOf(DownloadError);
    expect(first.store.files.size).toBe(2);
    expect(await getInstallRecord(area.area)).not.toBeNull();
  });
});

describe('the cross-tab lock', () => {
  /** A Web Locks stand-in: one holder at a time, `ifAvailable` gets null when held. */
  function fakeLocks() {
    let held = false;
    return {
      request: async <T>(_name: string, options: { ifAvailable: boolean }, callback: (lock: unknown) => Promise<T>) => {
        if (held && options.ifAvailable) return callback(null);
        held = true;
        try {
          return await callback({});
        } finally {
          held = false;
        }
      },
    };
  }

  it('refuses a second download or a delete while one download runs, and keeps its files', async () => {
    const locks = fakeLocks();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const area = memoryArea();
    const first = setup(async (name) => {
      if (name === 'b.json') await gate;
      return undefined;
    }, area);
    const running = downloadModel(variant('compact'), { ...first.deps, locks });
    await vi.waitFor(() => expect(first.store.files.has('compact/a.onnx')).toBe(true));

    const second = setup(undefined, area);
    await expect(downloadModel(variant('full'), { ...second.deps, store: first.store, locks })).rejects.toThrow(
      'Another Lectern tab is downloading or deleting the voice. Try again when it finishes.',
    );
    await expect(deleteModel({ store: first.store, area: area.area, locks })).rejects.toBeInstanceOf(DownloadError);

    release();
    await expect(running).resolves.toMatchObject({ variant: 'compact' });
    expect([...first.store.files.keys()].sort()).toEqual(['compact/a.onnx', 'compact/b.json']);
    // Free again once it finishes.
    await deleteModel({ store: first.store, area: area.area, locks });
    expect(first.store.files.size).toBe(0);
  });
});

describe('loadModelFiles and deleteModel', () => {
  it('reports a missing or incomplete voice as model-missing', async () => {
    const { area } = memoryArea();
    const store = memoryStore();
    await expect(loadModelFiles({ store, area })).rejects.toMatchObject({ code: 'model-missing' });

    await area.set({ [LOCAL_VOICE_KEY]: { variant: 'compact', bytes: 10, installedAt: 1, files: ['a.onnx'] } });
    await expect(loadModelFiles({ store, area })).rejects.toMatchObject({
      code: 'model-missing',
      message: 'The built-in voice is incomplete (a.onnx is missing).',
    });
  });

  it('ignores a damaged record', async () => {
    const { area } = memoryArea({ [LOCAL_VOICE_KEY]: { variant: 'huge', bytes: 1, installedAt: 1, files: [] } });
    expect(await getInstallRecord(area)).toBeNull();
  });

  it('removes the record and every file', async () => {
    const { area, data } = memoryArea({ [LOCAL_VOICE_KEY]: { variant: 'compact', bytes: 1, installedAt: 1, files: [] } });
    const store = memoryStore();
    store.files.set('compact/a.onnx', new ArrayBuffer(1));
    await deleteModel({ store, area });
    expect(data[LOCAL_VOICE_KEY]).toBeUndefined();
    expect(store.files.size).toBe(0);
  });
});
