// Step 6 (D56): the caller_numbers statements and the sweep's impersonation repair list, run as
// written against the in-memory database (tests/forge/sqlite.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ exec: vi.fn(), query: vi.fn() }));

vi.mock('@forge/sql', () => ({ sql: {} }));
vi.mock('../../src/forge/sql/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/forge/sql/db')>()),
  exec: m.exec,
  query: m.query,
}));

const { countCallerNumbers, countDeniedElsewhere, hasCallerNumber, insertCallerNumber } =
  await import('../../src/forge/sql/callerNumbers');
const { listImpersonationRepairs } = await import('../../src/forge/sql/records');
const { testDb } = await import('./sqlite');

type Db = ReturnType<typeof testDb>;

function useDb(): Db {
  const db = testDb();
  m.exec.mockImplementation((sql: string, ...p: (string | number | null)[]) => db.exec(sql, ...p));
  m.query.mockImplementation((sql: string, ...p: (string | number | null)[]) =>
    db.query(sql, ...p),
  );
  return db;
}

const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);

function addCheck(db: Db, id: string, status: string, updatedAtMs = 1): void {
  db.run(
    `INSERT INTO checks (id, status, score, tier, updated_at_ms, issue_id, issue_key)
     VALUES (?, ?, 0, 'low', ?, ?, ?)`,
    id,
    status,
    updatedAtMs,
    `i-${id}`,
    `ITH-${id}`,
  );
}

function addNumber(id: string, checkId: string, hash: string) {
  return insertCallerNumber({
    id,
    checkId,
    numberHash: hash,
    recordedByRef: 'ref:x',
    createdAtMs: 1,
  });
}

function addEntry(db: Db, eventId: string, checkId: string, eventType: string, at = 100): void {
  db.run(
    'INSERT INTO ledger (event_id, check_id, event_type, created_at_ms) VALUES (?, ?, ?, ?)',
    eventId,
    checkId,
    eventType,
    at,
  );
}

beforeEach(() => vi.clearAllMocks());

describe('caller_numbers', () => {
  it('counts and finds numbers per check by hash only', async () => {
    useDb();
    await addNumber('n1', 'c1', H1);
    await addNumber('n2', 'c1', H2);
    await addNumber('n3', 'c2', H1);
    expect(await countCallerNumbers('c1')).toBe(2);
    expect(await countCallerNumbers('c9')).toBe(0);
    expect(await hasCallerNumber('c1', H1)).toBe(true);
    expect(await hasCallerNumber('c2', H2)).toBe(false);
  });

  it("counts other denied checks with the number, never this check's own row", async () => {
    const db = useDb();
    addCheck(db, 'c1', 'denied');
    addCheck(db, 'c2', 'denied');
    addCheck(db, 'c3', 'open');
    addCheck(db, 'c4', 'withdrawn');
    await addNumber('n1', 'c1', H1);
    await addNumber('n2', 'c2', H1);
    await addNumber('n2b', 'c2', H1);
    await addNumber('n3', 'c3', H1);
    await addNumber('n4', 'c4', H1);
    // From c1: only c2 (denied, counted once); c3 is open, c4 withdrawn, c1 is itself.
    expect(await countDeniedElsewhere(H1, 'c1')).toBe(1);
    // From c3, which is open: c1 and c2.
    expect(await countDeniedElsewhere(H1, 'c3')).toBe(2);
    expect(await countDeniedElsewhere(H2, 'c3')).toBe(0);
  });

  it('a hash longer than CHAR(64) fails, as Forge SQL would truncate it (D54)', async () => {
    useDb();
    await expect(addNumber('n1', 'c1', 'x'.repeat(65))).rejects.toThrow(/too long/);
  });
});

describe('listImpersonationRepairs', () => {
  it('lists denied checks since the cutover with no done entry and tries left', async () => {
    const db = useDb();
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) addCheck(db, id, 'denied');
    addCheck(db, 'w', 'withdrawn');
    addCheck(db, 'l', 'locked');
    addEntry(db, 'owner.denied:a', 'a', 'owner.denied');
    addEntry(db, 'manager.rejected:b', 'b', 'manager.rejected');
    addEntry(db, 'callback.denied:c', 'c', 'callback.denied');
    addEntry(db, 'impersonation.reported:d', 'd', 'impersonation.reported');
    // Denied before the cutover: never repaired.
    addEntry(db, 'owner.denied:e', 'e', 'owner.denied', 10);
    // Done.
    addEntry(db, 'check.denied:f', 'f', 'check.denied');
    addEntry(db, 'impersonation.done:f', 'f', 'impersonation.done');
    // Three tries used.
    addEntry(db, 'check.denied:g', 'g', 'check.denied');
    for (const n of [1, 2, 3]) {
      addEntry(db, `impersonation.started:g:${n}`, 'g', 'impersonation.started');
    }
    // Withdrawn and locked checks never get a response.
    addEntry(db, 'owner.denied:w', 'w', 'owner.denied');
    addEntry(db, 'owner.denied:l', 'l', 'owner.denied');
    // Audit C9: a teammate's "this wasn't them" is repaired like the others.
    addCheck(db, 't', 'denied');
    addEntry(db, 'teammate.rejected:t', 't', 'teammate.rejected');
    expect((await listImpersonationRepairs(50, 3, 20)).sort()).toEqual(['a', 'b', 'c', 'd', 't']);
  });

  it('two tries used still leaves one', async () => {
    const db = useDb();
    addCheck(db, 'a', 'denied');
    addEntry(db, 'owner.denied:a', 'a', 'owner.denied');
    addEntry(db, 'impersonation.started:a:1', 'a', 'impersonation.started');
    addEntry(db, 'impersonation.started:a:2', 'a', 'impersonation.started');
    expect(await listImpersonationRepairs(50, 3, 20)).toEqual(['a']);
  });
});
