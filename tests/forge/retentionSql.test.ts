// Retention's statements (D73) against the in-memory database: the boundary, what is never
// purged, a check reopened under the purge, the classification kept and marked, and the sweep's
// mapped-without-check list skipping it. Mutation-checked.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DAY_MS, isPurgeable, retentionCutoff } from '../../src/core/retention';

const m = vi.hoisted(() => ({ exec: vi.fn(), query: vi.fn() }));

vi.mock('@forge/sql', () => ({ sql: {} }));
vi.mock('../../src/forge/sql/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/forge/sql/db')>()),
  exec: m.exec,
  query: m.query,
}));

const {
  checksWithImpersonation,
  countPurgeable,
  deleteCheckChildren,
  deletePurgeable,
  listPurgeCandidates,
  markPurged,
} = await import('../../src/forge/sql/retention');
const { listMappedWithoutCheck, purgedAtOrNull } = await import('../../src/forge/sql/records');
const { testDb } = await import('./sqlite');
type Db = ReturnType<typeof testDb>;

const NOW = Date.UTC(2026, 11, 15, 12);
const CUTOFF = retentionCutoff(NOW, 90);
let db: Db;

function addCheck(
  id: string,
  over: { status?: string; demo?: boolean; createdAtMs?: number; updatedAtMs?: number } = {},
  classified = true,
): void {
  const c = {
    status: 'verified',
    demo: false,
    createdAtMs: CUTOFF - 30 * DAY_MS,
    updatedAtMs: CUTOFF - DAY_MS,
    ...over,
  };
  db.run(
    `INSERT INTO checks (id, status, score, tier, updated_at_ms, issue_id, issue_key, created_at_ms, project_id, subject_account_id, demo, request_type_id, category)
     VALUES (?, ?, 0, 'low', ?, ?, ?, ?, '100', 'olivia', ?, '10', 'authentication_reset')`,
    id,
    c.status,
    c.updatedAtMs,
    `i-${id}`,
    `ITH-${id}`,
    c.createdAtMs,
    c.demo,
  );
  if (classified) {
    db.run(
      `INSERT INTO classifications (issue_id, issue_key, mapped, classified_at_ms, project_id, source, updated_at_ms)
       VALUES (?, ?, 1, ?, '100', 'event', ?)`,
      `i-${id}`,
      `ITH-${id}`,
      c.createdAtMs,
      c.createdAtMs,
    );
  }
  for (const key of ['a', 'b']) {
    db.run(
      "INSERT INTO signals (check_id, signal_key, points, reason) VALUES (?, ?, 1, 'r')",
      id,
      key,
    );
  }
  db.run(
    "INSERT INTO factors (id, check_id, type, status, subject_account_id) VALUES (?, ?, 'owner_check', 'passed', 'olivia')",
    `f-${id}`,
    id,
  );
  db.run(
    "INSERT INTO caller_numbers (id, check_id, number_hash, created_at_ms) VALUES (?, ?, 'h', 1)",
    `cn-${id}`,
    id,
  );
  db.run(
    "INSERT INTO check_cues (check_id, phrase_id, created_at_ms) VALUES (?, 'urgency:0', 1)",
    id,
  );
  db.run(
    `INSERT INTO overrides (id, check_id, slot, status, tier, reason_length, asked_at_ms, updated_at_ms)
     VALUES (?, ?, 1, 'used', 'low', 20, 1, 1)`,
    `ov-${id}`,
    id,
  );
}

const exists = (id: string) =>
  db.row<{ n: number }>('SELECT COUNT(*) AS n FROM checks WHERE id = ?', id).n === 1;

beforeEach(() => {
  vi.clearAllMocks();
  db = testDb();
  m.exec.mockImplementation(db.exec);
  m.query.mockImplementation(db.query);
});

describe('the candidates (M)', () => {
  it('lists a check changed a millisecond before the cutoff, never one changed exactly at it', async () => {
    addCheck('before', { updatedAtMs: CUTOFF - 1 });
    addCheck('at', { updatedAtMs: CUTOFF });
    addCheck('created-at', { createdAtMs: CUTOFF, updatedAtMs: CUTOFF - 1 });
    const ids = (await listPurgeCandidates(CUTOFF, 50)).map((c) => c.id);
    expect(ids).toEqual(['before']);
  });

  it('never lists open, locked or demo checks, and agrees with isPurgeable', async () => {
    const cases = [
      { id: 'v', status: 'verified' },
      { id: 'd', status: 'denied' },
      { id: 'w', status: 'withdrawn' },
      { id: 'o', status: 'open' },
      { id: 'l', status: 'locked' },
      { id: 'demo', status: 'verified', demo: true },
    ];
    for (const c of cases) addCheck(c.id, c);
    const listed = new Set((await listPurgeCandidates(CUTOFF, 50)).map((c) => c.id));
    for (const c of cases) {
      const expected = isPurgeable(
        {
          status: c.status,
          demo: c.demo ?? false,
          createdAtMs: CUTOFF - 30 * DAY_MS,
          updatedAtMs: CUTOFF - DAY_MS,
        },
        CUTOFF,
      );
      expect([c.id, listed.has(c.id)]).toEqual([c.id, expected]);
    }
    expect(await countPurgeable(CUTOFF, 100)).toBe(3);
    expect(await countPurgeable(CUTOFF, 2)).toBe(2);
  });

  it('stops at the limit, oldest first', async () => {
    addCheck('newer', { createdAtMs: CUTOFF - 2 * DAY_MS });
    addCheck('older', { createdAtMs: CUTOFF - 40 * DAY_MS });
    addCheck('denied', { status: 'denied', createdAtMs: CUTOFF - 50 * DAY_MS });
    expect((await listPurgeCandidates(CUTOFF, 2)).map((c) => c.id)).toEqual(['older', 'newer']);
  });
});

describe('a batch (M)', () => {
  it('marks the classification, deletes the check and everything under it, and keeps the rest', async () => {
    addCheck('gone');
    addCheck('stays', { status: 'open' });
    const batch = await listPurgeCandidates(CUTOFF, 50);
    await markPurged(batch, NOW);
    const { deleted, kept } = await deletePurgeable(batch, CUTOFF);
    expect([deleted, kept]).toEqual([1, []]);
    const children = await deleteCheckChildren(['gone']);
    expect(children).toEqual({
      signals: 2,
      factors: 1,
      callerNumbers: 1,
      cues: 1,
      overrides: 1,
    });
    expect(exists('gone')).toBe(false);
    expect(exists('stays')).toBe(true);
    for (const table of ['signals', 'factors', 'caller_numbers', 'check_cues', 'overrides']) {
      expect(
        db.row<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE check_id = 'stays'`).n,
      ).toBeGreaterThan(0);
    }
    expect(await purgedAtOrNull('i-gone')).toBe(NOW);
    expect(await purgedAtOrNull('i-stays')).toBeNull();
  });

  it('leaves a check reopened after it was listed, and takes the mark back off', async () => {
    addCheck('reopened');
    const batch = await listPurgeCandidates(CUTOFF, 50);
    await markPurged(batch, NOW);
    db.run("UPDATE checks SET status = 'open', updated_at_ms = ? WHERE id = 'reopened'", NOW);
    const { deleted, kept } = await deletePurgeable(batch, CUTOFF);
    expect(deleted).toBe(0);
    expect(kept.map((k) => k.id)).toEqual(['reopened']);
    expect(exists('reopened')).toBe(true);
    expect(await purgedAtOrNull('i-reopened')).toBeNull();
  });

  it('a resumed batch repeats every step harmlessly', async () => {
    addCheck('gone');
    const batch = await listPurgeCandidates(CUTOFF, 50);
    await markPurged(batch, NOW);
    await deletePurgeable(batch, CUTOFF);
    // Crash, then the next sweep runs the same pending batch again.
    await markPurged(batch, NOW + 5);
    const again = await deletePurgeable(batch, CUTOFF);
    expect(again).toEqual({ deleted: 0, kept: [] });
    expect(await purgedAtOrNull('i-gone')).toBe(NOW);
    expect((await deleteCheckChildren(['gone'])).signals).toBe(2);
    expect((await deleteCheckChildren(['gone'])).signals).toBe(0);
  });

  it('copies a missing classification from the check before purging it', async () => {
    addCheck('bare', {}, false);
    const batch = await listPurgeCandidates(CUTOFF, 50);
    await markPurged(batch, NOW);
    expect(
      db.row<{ issue_key: string; mapped: number; purged_at_ms: number; category: string }>(
        "SELECT issue_key, mapped, purged_at_ms, category FROM classifications WHERE issue_id = 'i-bare'",
      ),
    ).toEqual({
      issue_key: 'ITH-bare',
      mapped: 1,
      purged_at_ms: NOW,
      category: 'authentication_reset',
    });
  });

  it('never touches the ledger or people refs', async () => {
    addCheck('gone');
    db.run(
      "INSERT INTO ledger (event_id, check_id, event_type, data) VALUES ('e1', 'gone', 'impersonation.started', '{}')",
    );
    db.run("INSERT INTO people_refs (ref, account_id, created_at_ms) VALUES ('r1', 'olivia', 1)");
    const batch = await listPurgeCandidates(CUTOFF, 50);
    await markPurged(batch, NOW);
    await deletePurgeable(batch, CUTOFF);
    await deleteCheckChildren(['gone']);
    expect(await checksWithImpersonation(['gone', 'other'])).toEqual(['gone']);
    expect(db.row<{ n: number }>('SELECT COUNT(*) AS n FROM ledger').n).toBe(1);
    expect(
      db.row<{ account_id: string }>("SELECT account_id FROM people_refs WHERE ref = 'r1'"),
    ).toEqual({ account_id: 'olivia' });
  });
});

describe('nothing makes a new check for a purged request (M)', () => {
  it("the sweep's mapped-without-check list skips it", async () => {
    addCheck('gone');
    addCheck('waiting', {}, true);
    db.run("DELETE FROM checks WHERE id = 'waiting'");
    const batch = (await listPurgeCandidates(CUTOFF, 50)).filter((c) => c.id === 'gone');
    await markPurged(batch, NOW);
    await deletePurgeable(batch, CUTOFF);
    const listed = (await listMappedWithoutCheck(null, 50)).map((r) => r.issueId);
    expect(listed).toEqual(['i-waiting']);
  });

  it('before v010 (no purge column), the list still runs without the mark', async () => {
    const real = db.query;
    m.query.mockImplementation((sql: string, ...params: (string | number | null)[]) =>
      sql.includes('purged_at_ms')
        ? Promise.reject(new Error("Unknown column 'cl.purged_at_ms' in 'where clause'"))
        : real(sql, ...params),
    );
    addCheck('x', {}, true);
    db.run("DELETE FROM checks WHERE id = 'x'");
    expect((await listMappedWithoutCheck(null, 50)).map((r) => r.issueId)).toEqual(['i-x']);
    expect(await purgedAtOrNull('i-x')).toBeNull();
  });
});
