// The export end to end (D74, D75): the real ledger statements on the in-memory database, the
// browser's file builder, and scripts/verify-ledger.mjs. Bounds, toSeq fixed at the start, the
// 5,000 cap, the seal, a spec the browser tampered with, and no seal for an empty export.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildEntry, type LedgerFields, type LedgerRow } from '../../src/core/ledger';
import { buildJsonExport, type ExportSpec } from '../../src/core/ledgerExport';
import { verifyExport } from '../../scripts/verify-ledger.mjs';
import type { TestDb } from './sqlite';

const m = vi.hoisted(() => ({ db: null as TestDb | null, head: vi.fn() }));

vi.mock('@forge/sql', () => ({ sql: {} }));
vi.mock('../../src/forge/sql/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/forge/sql/db')>()),
  exec: (sql: string, ...p: (string | number | boolean | null)[]) =>
    (m.db as TestDb).exec(sql, ...p),
  query: <T>(sql: string, ...p: (string | number | boolean | null)[]) =>
    (m.db as TestDb).query<T>(sql, ...p),
}));
vi.mock('../../src/forge/kvs/store', () => ({
  getLedgerHead: m.head,
  putLedgerHead: vi.fn(),
}));
vi.mock('../../src/forge/sql/people', () => ({
  refForAccount: (id: string) => Promise.resolve(`3f9a0000-0000-4000-8000-${id.padStart(12, '0')}`),
}));

const { exportPage, sealExport, startExport } = await import('../../src/forge/ledgerExport');
const { exportSealedAt } = await import('../../src/forge/sql/ledger');
const { testDb } = await import('./sqlite');

let db: TestDb;

function insert(row: LedgerRow): void {
  db.run(
    `INSERT INTO ledger (seq, event_id, check_id, issue_id, event_type, actor_account_id, data, created_at_ms, prev_hash, hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.seq,
    row.eventId,
    row.checkId,
    row.issueId,
    row.eventType,
    row.actorAccountId,
    JSON.stringify(row.data),
    row.createdAtMs,
    row.prevHash,
    row.hash,
  );
}

function append(fields: Partial<LedgerFields>): LedgerRow {
  const head = db.row<{ seq: number; hash: string } | undefined>(
    'SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1',
  );
  const row = buildEntry(head ? { seq: head.seq, hash: head.hash } : null, {
    eventId: `e${(head?.seq ?? 0) + 1}`,
    checkId: null,
    issueId: null,
    eventType: 'gate.blocked',
    actorAccountId: null,
    data: { n: head?.seq ?? 0 },
    createdAtMs: 1_700_000_000_000,
    ...fields,
  });
  insert(row);
  return row;
}

/** 30 entries: every third one about request ITH-42 (issue 1001). */
function seed(): void {
  db.run(
    `INSERT INTO checks (id, status, score, tier, updated_at_ms, issue_id, issue_key, created_at_ms)
     VALUES ('c1', 'verified', 0, 'low', 1, '1001', 'ITH-42', 1)`,
  );
  for (let i = 0; i < 30; i += 1) append({ issueId: i % 3 === 0 ? '1001' : '2002' });
}

/** What the dashboard does: start, pages, seal, then the file. */
async function exportAll(payload: Parameters<typeof startExport>[0]) {
  const start = await startExport(payload);
  if ('error' in start || start.empty) return { start, rows: [] as LedgerRow[], seal: null };
  const rows: LedgerRow[] = [];
  let afterSeq = 0;
  for (let i = 0; i < 20; i += 1) {
    const page = await exportPage({ spec: start.spec, afterSeq });
    if ('error' in page) throw new Error(page.error);
    rows.push(...page.rows);
    const last = page.rows[page.rows.length - 1];
    if (page.done || !last) break;
    afterSeq = last.seq;
  }
  const seal = await sealExport({ spec: start.spec, format: 'json' }, 'admin');
  if ('error' in seal) throw new Error(seal.error);
  return { start, rows, seal: seal.seal, spec: start.spec };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  db = testDb();
  m.db = db;
  m.head.mockImplementation(() => {
    const h = db.row<{ seq: number; hash: string } | undefined>(
      'SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1',
    );
    return Promise.resolve(h ? { seq: h.seq, hash: h.hash } : null);
  });
});

describe('starting an export', () => {
  it('a request: its entries up to the head; a range: the newest 5,000 by default', async () => {
    seed();
    const r = await startExport({ kind: 'request', issueKey: 'ith-42', format: 'json' });
    expect(r).toMatchObject({
      empty: false,
      spec: { kind: 'request', request: 'ITH-42', issueIds: ['1001'], fromSeq: 1, toSeq: 30 },
      expectedRows: 10,
      capped: false,
    });
    expect(await startExport({ kind: 'range', format: 'csv' })).toMatchObject({
      spec: { kind: 'range', fromSeq: 1, toSeq: 30 },
      expectedRows: 30,
    });
  });

  it('says so when there is nothing, and refuses bad input', async () => {
    expect(await startExport({ kind: 'range', format: 'json' })).toEqual({
      empty: true,
      message: 'The ledger has no entries yet.',
    });
    seed();
    expect(await startExport({ kind: 'request', issueKey: 'ITH-7', format: 'json' })).toEqual({
      empty: true,
      message: 'Countersign has no record of ITH-7.',
    });
    expect(await startExport({ kind: 'request', issueKey: "x' OR 1", format: 'json' })).toEqual({
      error: 'Enter a request key, such as ITH-42.',
    });
    expect(await startExport({ kind: 'range', format: 'xml' as 'json' })).toEqual({
      error: 'Choose JSON or CSV.',
    });
    // Past the head is clamped to the head (the 5,000 limit is in tests/core/ledgerExport.test.ts).
    expect(
      await startExport({ kind: 'range', fromSeq: '1', toSeq: '5001', format: 'json' }),
    ).toMatchObject({
      spec: { fromSeq: 1, toSeq: 30 },
    });
  });
});

describe('pages and the seal', () => {
  it('a range export verifies, and rows written after the start stay out', async () => {
    seed();
    const start = await startExport({ kind: 'range', fromSeq: '5', toSeq: '', format: 'json' });
    if ('error' in start || start.empty) throw new Error('no export');
    append({}); // seq 31, after the start: never in this export
    const page = await exportPage({ spec: start.spec, afterSeq: 0 });
    if ('error' in page) throw new Error(page.error);
    expect(page.rows.map((r) => r.seq)).toEqual(Array.from({ length: 26 }, (_, i) => i + 5));
    expect(page.done).toBe(true);
    const sealed = await sealExport({ spec: start.spec, format: 'json' }, 'admin');
    if ('error' in sealed) throw new Error(sealed.error);
    expect(sealed.rows).toBe(26);
    expect(sealed.seal).toMatchObject({ seq: 32, eventType: 'export.created' });
    expect(sealed.seal.data).toMatchObject({ kind: 'range', fromSeq: 5, toSeq: 30, rows: 26 });
    const file = JSON.parse(buildJsonExport(start.spec, page.rows, sealed.seal, 0)) as unknown;
    expect(verifyExport(file)).toMatchObject({ ok: true, rows: 26, seal: { seq: 32 } });
  });

  it("a request export verifies, and holds only that request's entries", async () => {
    seed();
    const { rows, seal, spec } = await exportAll({
      kind: 'request',
      issueKey: 'ITH-42',
      format: 'json',
    });
    expect(rows.every((r) => r.issueId === '1001')).toBe(true);
    expect(rows).toHaveLength(10);
    const file = JSON.parse(
      buildJsonExport(spec as ExportSpec, rows, seal as LedgerRow, 0),
    ) as unknown;
    expect(verifyExport(file).ok).toBe(true);
  });

  it('caps a request export at 5,000 entries, ending at a whole row', async () => {
    db.run(
      `INSERT INTO checks (id, status, score, tier, updated_at_ms, issue_id, issue_key, created_at_ms)
       VALUES ('c1', 'verified', 0, 'low', 1, '1001', 'ITH-42', 1)`,
    );
    for (let i = 0; i < 5003; i += 1) append({ issueId: '1001' });
    const start = await startExport({ kind: 'request', issueKey: 'ITH-42', format: 'json' });
    expect(start).toMatchObject({ capped: true, expectedRows: 5000, spec: { toSeq: 5000 } });
    // 5,003 chained rows take several seconds on a slow machine.
  }, 30_000);

  it('refuses a spec the browser changed, and seals nothing for it', async () => {
    seed();
    const start = await startExport({ kind: 'request', issueKey: 'ITH-42', format: 'json' });
    if ('error' in start || start.empty) throw new Error('no export');
    const otherIssue = { ...start.spec, issueIds: ['2002'] };
    expect(await exportPage({ spec: otherIssue, afterSeq: 0 })).toEqual({
      error: 'The export expired. Prepare it again.',
    });
    const pastHead = { ...start.spec, toSeq: 999 };
    expect(await sealExport({ spec: pastHead, format: 'json' }, 'admin')).toEqual({
      error: 'The export expired. Prepare it again.',
    });
    expect(
      db.row<{ n: number }>("SELECT COUNT(*) AS n FROM ledger WHERE event_type = 'export.created'")
        .n,
    ).toBe(0);
  });

  it('writes no seal for an empty export', async () => {
    db.run(
      `INSERT INTO checks (id, status, score, tier, updated_at_ms, issue_id, issue_key, created_at_ms)
       VALUES ('c9', 'verified', 0, 'low', 1, '9009', 'ITH-9', 1)`,
    );
    append({ issueId: '1' });
    expect(await startExport({ kind: 'request', issueKey: 'ITH-9', format: 'json' })).toEqual({
      empty: true,
      message: 'The ledger has no entries for ITH-9.',
    });
    const spec: ExportSpec = {
      kind: 'request',
      request: 'ITH-9',
      issueIds: ['9009'],
      fromSeq: 1,
      toSeq: 1,
    };
    expect(await sealExport({ spec, format: 'json' }, 'admin')).toEqual({
      error: 'There is nothing to export.',
    });
  });

  it('keeps people as opaque refs in the seal', async () => {
    seed();
    const { seal } = await exportAll({ kind: 'range', format: 'json' });
    expect(seal?.actorAccountId).toMatch(/^ref:/);
    expect(JSON.stringify(seal)).not.toContain('"admin"');
  });
});

describe('Check a seal (D85, audit C18)', () => {
  it('finds the seal of a real export and nothing else', async () => {
    seed();
    const { seal, rows } = await exportAll({ kind: 'request', issueKey: 'ITH-42', format: 'json' });
    if (!seal) throw new Error('no seal');
    expect(await exportSealedAt(seal.seq, seal.hash)).toEqual(expect.any(Number));
    expect(await exportSealedAt(seal.seq, 'a'.repeat(64))).toBeNull();
    expect(await exportSealedAt(seal.seq - 1, seal.hash)).toBeNull();
    // An ordinary entry's own number and hash are no seal.
    const row = rows[0];
    if (!row) throw new Error('no rows');
    expect(await exportSealedAt(row.seq, row.hash)).toBeNull();
  });
});
