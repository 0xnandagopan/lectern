/**
 * Character budget shared by the live spike scripts. Each call reserves its
 * characters before the request goes out, under a lock file, so the cap
 * holds when a run is interrupted after ElevenLabs accepted a request, or
 * when two runs overlap. A failed request keeps its reservation: it may
 * still have been billed.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const BUDGET_CHARS = 3000;

export interface Ledger {
  chars: number;
  calls: Array<{ id: string; chars: number; at: string }>;
}

export interface LedgerOptions {
  budget?: number;
  /** How long to wait for another run's lock. */
  lockWaitMs?: number;
  /** A lock older than this belongs to a crashed run and is removed. */
  lockStaleMs?: number;
}

export function ledgerAt(dir: string, { budget = BUDGET_CHARS, lockWaitMs = 10_000, lockStaleMs = 60_000 }: LedgerOptions = {}) {
  const file = path.join(dir, 'ledger.json');
  const lock = path.join(dir, 'ledger.lock');

  function read(): Ledger {
    if (!existsSync(file)) return { chars: 0, calls: [] };
    return JSON.parse(readFileSync(file, 'utf8')) as Ledger;
  }

  function acquire(): void {
    mkdirSync(dir, { recursive: true });
    const deadline = Date.now() + lockWaitMs;
    for (;;) {
      try {
        closeSync(openSync(lock, 'wx'));
        return;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        try {
          if (Date.now() - statSync(lock).mtimeMs > lockStaleMs) rmSync(lock, { force: true });
        } catch {
          // The other run released it between our checks.
        }
        if (Date.now() > deadline) throw new Error(`ledger lock held for over ${lockWaitMs} ms: ${lock}`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      }
    }
  }

  /** Adds `chars` if the budget allows. Records nothing when it would go over. */
  function reserve(id: string, chars: number): { ok: boolean; spent: number } {
    acquire();
    try {
      const ledger = read();
      if (ledger.chars + chars > budget) return { ok: false, spent: ledger.chars };
      ledger.chars += chars;
      ledger.calls.push({ id, chars, at: new Date().toISOString() });
      writeFileSync(file, JSON.stringify(ledger, null, 2));
      return { ok: true, spent: ledger.chars };
    } finally {
      rmSync(lock, { force: true });
    }
  }

  return { read, reserve };
}

const shared = ledgerAt(path.resolve(import.meta.dirname, '../../.artifacts/spike/elevenlabs'));
export const readLedger = shared.read;
export const reserve = shared.reserve;
