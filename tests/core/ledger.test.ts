import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  appendEntry,
  backoffMs,
  checkAnchor,
  buildEntry,
  canonicalJson,
  chainHash,
  GENESIS_HASH,
  hashedBody,
  verifyChain,
  type ChainHead,
  type LedgerFields,
  type LedgerRow,
  type LedgerStore,
} from '../../src/core/ledger';

const fields = (n: number, overrides: Partial<LedgerFields> = {}): LedgerFields => ({
  eventId: `event-${n}`,
  checkId: 'check-1',
  issueId: '10001',
  eventType: 'check.created',
  actorAccountId: null,
  data: { score: n, tier: 'low', reasons: ['a', 'b'] },
  createdAtMs: 1_700_000_000_000 + n,
  ...overrides,
});

function chain(length: number): LedgerRow[] {
  const rows: LedgerRow[] = [];
  let head: ChainHead | null = null;
  for (let i = 1; i <= length; i += 1) {
    const row = buildEntry(head, fields(i));
    rows.push(row);
    head = { seq: row.seq, hash: row.hash };
  }
  return rows;
}

describe('canonicalJson', () => {
  it('sorts keys at every level and drops whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: 'x' } })).toBe(
      '{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}',
    );
  });

  it('gives the same text for the same data in any key order', () => {
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it('rejects undefined, NaN, Infinity and non-integer numbers', () => {
    expect(() => canonicalJson({ a: undefined })).toThrow();
    expect(() => canonicalJson(Number.NaN)).toThrow();
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => canonicalJson(1.5)).toThrow();
  });

  it('keeps null and escapes strings', () => {
    expect(canonicalJson({ a: null, b: 'say "hi"' })).toBe('{"a":null,"b":"say \\"hi\\""}');
  });
});

describe('buildEntry', () => {
  it('starts the chain at seq 1 with the genesis prev_hash', () => {
    const row = buildEntry(null, fields(1));
    expect(row.seq).toBe(1);
    expect(row.prevHash).toBe(GENESIS_HASH);
  });

  it('computes hash = SHA-256(prev_hash + canonical JSON of the row without its hash)', () => {
    const row = buildEntry(null, fields(1));
    const expected = createHash('sha256')
      .update(GENESIS_HASH + canonicalJson(hashedBody(row)))
      .digest('hex');
    expect(row.hash).toBe(expected);
    expect(chainHash(row.prevHash, hashedBody(row))).toBe(expected);
  });

  it('links each row to the previous one', () => {
    const [a, b] = chain(2);
    expect(b?.seq).toBe(2);
    expect(b?.prevHash).toBe(a?.hash);
  });
});

describe('verifyChain', () => {
  it('accepts a valid chain', () => {
    expect(verifyChain(chain(5))).toMatchObject({ ok: true, checked: 5 });
  });

  it('accepts an empty chain', () => {
    expect(verifyChain([])).toEqual({ ok: true, checked: 0, last: null });
  });

  it('detects a tampered data field', () => {
    const rows = chain(4);
    const target = rows[2];
    if (!target) throw new Error('setup');
    rows[2] = { ...target, data: { ...target.data, tier: 'critical' } };
    const r = verifyChain(rows);
    expect(r.ok).toBe(false);
    expect(r.firstBadSeq).toBe(3);
    expect(r.reason).toContain('hash does not match');
  });

  it('detects a tampered actor', () => {
    const rows = chain(3);
    const target = rows[0];
    if (!target) throw new Error('setup');
    rows[0] = { ...target, actorAccountId: 'someone-else' };
    expect(verifyChain(rows)).toMatchObject({ ok: false, firstBadSeq: 1 });
  });

  it('detects a row whose hash was recomputed but the next row still points at the old one', () => {
    const rows = chain(3);
    const target = rows[1];
    if (!target) throw new Error('setup');
    const edited = { ...target, data: { score: 99 } };
    rows[1] = { ...edited, hash: chainHash(edited.prevHash, hashedBody(edited)) };
    const r = verifyChain(rows);
    expect(r.ok).toBe(false);
    expect(r.firstBadSeq).toBe(3);
    expect(r.reason).toContain('prev_hash');
  });

  it('detects a tampered hash', () => {
    const rows = chain(3);
    const target = rows[1];
    if (!target) throw new Error('setup');
    rows[1] = { ...target, hash: 'f'.repeat(64) };
    expect(verifyChain(rows)).toMatchObject({ ok: false, firstBadSeq: 2 });
  });

  it('detects a deleted row', () => {
    const rows = chain(4);
    rows.splice(1, 1);
    const r = verifyChain(rows);
    expect(r.ok).toBe(false);
    expect(r.firstBadSeq).toBe(3);
    expect(r.reason).toContain('expected seq 2');
  });

  it('detects swapped rows', () => {
    const rows = chain(4);
    const [a, b] = [rows[1], rows[2]];
    if (!a || !b) throw new Error('setup');
    rows[1] = b;
    rows[2] = a;
    expect(verifyChain(rows)).toMatchObject({ ok: false, firstBadSeq: 3 });
  });

  it('detects the wrong first prev_hash', () => {
    const rows = chain(2);
    const first = rows[0];
    if (!first) throw new Error('setup');
    const forged = { ...first, prevHash: 'a'.repeat(64) };
    rows[0] = { ...forged, hash: chainHash(forged.prevHash, hashedBody(forged)) };
    expect(verifyChain(rows)).toMatchObject({ ok: false, firstBadSeq: 1 });
  });

  it('verifies page by page, continuing from the previous page', () => {
    const rows = chain(6);
    const first = verifyChain(rows.slice(0, 3));
    expect(first.ok).toBe(true);
    expect(verifyChain(rows.slice(3), first.last)).toMatchObject({ ok: true, checked: 3 });
    expect(verifyChain(rows.slice(4), first.last).ok).toBe(false);
  });
});

describe('appendEntry', () => {
  const noSleep = async () => undefined;
  function memoryStore(initial: LedgerRow[] = []) {
    const rows = [...initial];
    const store: LedgerStore = {
      readHead: vi.fn(async () => {
        const last = rows[rows.length - 1];
        return last ? { seq: last.seq, hash: last.hash } : null;
      }),
      insert: vi.fn(async (row: LedgerRow) => {
        if (rows.some((r) => r.seq === row.seq || r.eventId === row.eventId)) return 'duplicate';
        rows.push(row);
        return 'inserted';
      }),
      eventExists: vi.fn(async (id: string) => rows.some((r) => r.eventId === id)),
    };
    return { rows, store };
  }

  it('appends after the current head', async () => {
    const { rows, store } = memoryStore(chain(2));
    const r = await appendEntry(store, fields(3));
    expect(r.status).toBe('appended');
    expect(rows).toHaveLength(3);
    expect(verifyChain(rows).ok).toBe(true);
  });

  it('treats a repeated event id as already recorded', async () => {
    const { rows, store } = memoryStore(chain(2));
    const r = await appendEntry(store, fields(2));
    expect(r.status).toBe('already_recorded');
    expect(rows).toHaveLength(2);
  });

  it('on a duplicate seq, re-reads the head and rebuilds from the fresh head', async () => {
    const existing = chain(2);
    const { rows, store } = memoryStore(existing);
    // Another writer appends seq 3 between our head read and our insert.
    const staleHead = { seq: 2, hash: existing[1]?.hash ?? '' };
    let raced = false;
    vi.mocked(store.readHead).mockImplementationOnce(async () => staleHead);
    vi.mocked(store.insert).mockImplementationOnce(async () => {
      if (!raced) {
        raced = true;
        const other = buildEntry(staleHead, fields(3, { eventId: 'other-writer' }));
        rows.push(other);
      }
      return 'duplicate';
    });
    const build = vi.fn(buildEntry);

    const r = await appendEntry(store, fields(4), { build, sleep: noSleep });

    expect(r.status).toBe('appended');
    expect(build).toHaveBeenCalledTimes(2);
    const [firstHead] = build.mock.calls[0] ?? [];
    const [secondHead] = build.mock.calls[1] ?? [];
    expect(firstHead).toEqual(staleHead);
    expect(secondHead).toEqual({ seq: 3, hash: rows[2]?.hash });
    const firstAttempt = build.mock.results[0]?.value as LedgerRow;
    expect(r.row?.seq).toBe(4);
    expect(r.row?.prevHash).not.toBe(firstAttempt.prevHash);
    expect(r.row?.hash).not.toBe(firstAttempt.hash);
    expect(verifyChain(rows).ok).toBe(true);
  });

  it('gives up after five contended tries, waiting a random 20 to 200 ms between them', async () => {
    const { store } = memoryStore(chain(1));
    vi.mocked(store.insert).mockImplementation(async () => 'duplicate');
    vi.mocked(store.eventExists).mockImplementation(async () => false);
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
    };
    const failed = appendEntry(store, fields(9), { sleep, random: () => 0.5 });
    await expect(failed).rejects.toThrow('after 5 tries');
    await expect(failed).rejects.toMatchObject({
      name: 'LedgerContentionError',
      eventId: fields(9).eventId,
      tries: 5,
    });
    expect(store.readHead).toHaveBeenCalledTimes(5);
    expect(waits).toHaveLength(4);
    expect(waits.every((w) => w === 110)).toBe(true);
  });

  it('keeps the backoff between 20 and 200 ms', () => {
    expect(backoffMs(() => 0)).toBe(20);
    expect(backoffMs(() => 0.999999)).toBeLessThan(200);
    expect(backoffMs(() => 0.999999)).toBeGreaterThanOrEqual(199);
  });
});

describe('checkAnchor (D28)', () => {
  const rows = chain(5);
  const at = (seq: number) => rows[seq - 1]?.hash ?? null;
  const head = (seq: number) => ({ seq, hash: at(seq) ?? '' });

  it('passes with no anchor yet', () => {
    expect(checkAnchor(null, head(5), null).ok).toBe(true);
  });

  it('passes when the chain reaches the anchor and the row matches', () => {
    expect(checkAnchor(head(5), head(5), at(5)).ok).toBe(true);
    // The anchor can lag the real end of the chain.
    expect(checkAnchor(head(3), head(5), at(3)).ok).toBe(true);
  });

  it('detects rows deleted from the end', () => {
    const r = checkAnchor(head(5), head(3), null);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('rows at the end are missing');
  });

  it('detects a rewritten row at the anchor', () => {
    expect(checkAnchor(head(4), head(5), at(3)).ok).toBe(false);
  });
});
