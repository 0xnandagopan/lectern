// @vitest-environment node
import { existsSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ledgerAt } from '../../scripts/spike/ledger';

function tmp(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'lectern-ledger-'));
}

describe('spike ledger', () => {
  it('reserves before the call and refuses what would go over budget', () => {
    const dir = tmp();
    const l = ledgerAt(dir, { budget: 100 });
    expect(l.reserve('a', 60)).toEqual({ ok: true, spent: 60 });
    expect(l.reserve('b', 41)).toEqual({ ok: false, spent: 60 });
    expect(l.reserve('c', 40)).toEqual({ ok: true, spent: 100 });
    expect(l.read().calls.map((c) => c.id)).toEqual(['a', 'c']);
    expect(existsSync(path.join(dir, 'ledger.lock'))).toBe(false);
  });

  it('shares one total between two ledgers on the same directory', () => {
    const dir = tmp();
    const one = ledgerAt(dir, { budget: 100 });
    const two = ledgerAt(dir, { budget: 100 });
    one.reserve('a', 70);
    expect(two.reserve('b', 40).ok).toBe(false);
    expect(two.read().chars).toBe(70);
  });

  it('waits for a held lock, then gives up without recording', () => {
    const dir = tmp();
    const l = ledgerAt(dir, { lockWaitMs: 100, lockStaleMs: 60_000 });
    l.reserve('a', 1);
    writeFileSync(path.join(dir, 'ledger.lock'), '');
    expect(() => l.reserve('b', 1)).toThrow(/lock held/);
    expect(l.read().chars).toBe(1);
  });

  it('breaks a stale lock left by a crashed run', () => {
    const dir = tmp();
    const l = ledgerAt(dir, { lockWaitMs: 1000, lockStaleMs: 1000 });
    const lock = path.join(dir, 'ledger.lock');
    writeFileSync(lock, '');
    const old = new Date(Date.now() - 5000);
    utimesSync(lock, old, old);
    expect(l.reserve('a', 5)).toEqual({ ok: true, spent: 5 });
  });
});
