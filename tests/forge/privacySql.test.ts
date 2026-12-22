// Reporting's reads and the closed-account erasure (D71, D72), run as written against the
// in-memory database (tests/forge/sqlite.ts). The erasure is mutation-checked: every store is
// cleared for the closed account only, and the ledger is never touched.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildEntry, verifyChain, type LedgerRow } from '../../src/core/ledger';
import { resolveActor } from '../../src/core/peopleRef';

const m = vi.hoisted(() => ({ exec: vi.fn(), query: vi.fn() }));

vi.mock('@forge/sql', () => ({ sql: {} }));
vi.mock('../../src/forge/sql/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/forge/sql/db')>()),
  exec: m.exec,
  query: m.query,
}));

const { eraseAccount, PRIVACY_SOURCES, readRefreshed, readSourcePage, recordRefreshed } =
  await import('../../src/forge/sql/privacy');
const { accountsForRefs } = await import('../../src/forge/sql/people');
const { testDb } = await import('./sqlite');
type Db = ReturnType<typeof testDb>;

const CLOSED = 'closed-1';
const OTHER = 'other-2';
const REF_CLOSED = '3f9a0000-0000-4000-8000-000000000001';
const REF_OTHER = '3f9a0000-0000-4000-8000-000000000002';
const NOW = 1_800_000_000_000;

let db: Db;

/** Two people, each with a directory row, a check, factors, a caller number and a ref. */
const OVERRIDE_PEOPLE = [
  'subject_account_id',
  'asked_by_account_id',
  'decided_by_account_id',
] as const;

function seed(d: Db): LedgerRow[] {
  for (const [who, ref, manager] of [
    [CLOSED, REF_CLOSED, OTHER],
    [OTHER, REF_OTHER, CLOSED],
  ] as const) {
    d.run(
      `INSERT INTO directory (account_id, manager_account_id, phone_enc, phone_hash, source, created_at_ms, updated_at_ms)
       VALUES (?, ?, 'enc', 'hash', 'csv', 10, 10)`,
      who,
      manager,
    );
    d.run('INSERT INTO people_refs (ref, account_id, created_at_ms) VALUES (?, ?, 1)', ref, who);
    d.run(
      `INSERT INTO checks (id, status, score, tier, updated_at_ms, issue_id, issue_key, created_at_ms, subject_account_id)
       VALUES (?, 'open', 0, 'low', 20, ?, ?, 20, ?)`,
      `ck-${who}`,
      `i-${who}`,
      `ITH-${who.length}`,
      who,
    );
    d.run(
      `INSERT INTO factors (id, check_id, type, status, subject_account_id, sent_by_account_id, created_at_ms)
       VALUES (?, ?, 'owner_check', 'awaiting_owner', ?, ?, 30)`,
      `f-${who}`,
      `ck-${who}`,
      who,
      who === CLOSED ? OTHER : CLOSED,
    );
    d.run(
      `INSERT INTO factors (id, check_id, type, status, subject_account_id, approver_account_id, created_at_ms)
       VALUES (?, ?, 'manager_approval', 'awaiting_approver', ?, ?, 31)`,
      `fa-${who}`,
      `ck-${who}`,
      who,
      who === CLOSED ? OTHER : CLOSED,
    );
    d.run(
      `INSERT INTO caller_numbers (id, check_id, number_hash, recorded_by_ref, created_at_ms)
       VALUES (?, ?, 'nh', ?, 40)`,
      `cn-${who}`,
      `ck-${who}`,
      `ref:${ref}`,
    );
    d.run('INSERT INTO privacy_refreshed (account_id, refreshed_at_ms) VALUES (?, 50)', who);
    // D86: an override for them, and one each that they asked for and approved.
    for (const [i, column] of OVERRIDE_PEOPLE.entries()) {
      d.run(
        `INSERT INTO overrides (id, check_id, slot, status, tier, reason_length, asked_at_ms, updated_at_ms, ${column})
         VALUES (?, ?, 1, 'approved', 'low', 20, 45, 45, ?)`,
        `ov-${i}-${who}`,
        `ov-${i}-${who}`,
        who,
      );
    }
  }
  // The ledger: refs only, hash-chained.
  const rows: LedgerRow[] = [];
  for (const ref of [REF_CLOSED, REF_OTHER]) {
    const prev = rows[rows.length - 1];
    rows.push(
      buildEntry(prev ? { seq: prev.seq, hash: prev.hash } : null, {
        eventId: `e-${ref}`,
        checkId: null,
        issueId: null,
        eventType: 'owner_check.sent',
        actorAccountId: `ref:${ref}`,
        data: {},
        createdAtMs: 60,
      }),
    );
  }
  for (const r of rows) {
    d.run(
      `INSERT INTO ledger (event_id, seq, issue_id, check_id, event_type, actor_account_id, data, created_at_ms, prev_hash, hash)
       VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?, ?)`,
      r.eventId,
      r.seq,
      r.issueId,
      r.checkId,
      r.eventType,
      r.actorAccountId,
      r.createdAtMs,
      r.prevHash,
      r.hash,
    );
  }
  return rows;
}

function snapshot(d: Db, who: string) {
  const inOverrides = (column: string) =>
    d.row<{ n: number }>(`SELECT COUNT(*) AS n FROM overrides WHERE ${column} = ?`, who).n;
  return {
    overrides: OVERRIDE_PEOPLE.map(inOverrides),
    directory: d.row<{ n: number }>('SELECT COUNT(*) AS n FROM directory WHERE account_id = ?', who)
      .n,
    managedBy: d.row<{ n: number }>(
      'SELECT COUNT(*) AS n FROM directory WHERE manager_account_id = ?',
      who,
    ).n,
    checks: d.row<{ n: number }>(
      'SELECT COUNT(*) AS n FROM checks WHERE subject_account_id = ?',
      who,
    ).n,
    factorSubjects: d.row<{ n: number }>(
      'SELECT COUNT(*) AS n FROM factors WHERE subject_account_id = ?',
      who,
    ).n,
    approvers: d.row<{ n: number }>(
      'SELECT COUNT(*) AS n FROM factors WHERE approver_account_id = ?',
      who,
    ).n,
    senders: d.row<{ n: number }>(
      'SELECT COUNT(*) AS n FROM factors WHERE sent_by_account_id = ?',
      who,
    ).n,
    callerNumbers: d.row<{ n: number }>(
      'SELECT COUNT(*) AS n FROM caller_numbers WHERE check_id = ?',
      `ck-${who}`,
    ).n,
    refs: d.row<{ n: number }>('SELECT COUNT(*) AS n FROM people_refs WHERE account_id = ?', who).n,
    refreshed: d.row<{ n: number }>(
      'SELECT COUNT(*) AS n FROM privacy_refreshed WHERE account_id = ?',
      who,
    ).n,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db = testDb();
  m.exec.mockImplementation(db.exec);
  m.query.mockImplementation(db.query);
});

describe('eraseAccount (D72, M)', () => {
  it('clears every store for the closed account, and only for it', async () => {
    seed(db);
    const before = snapshot(db, OTHER);
    const counts = await eraseAccount(CLOSED, NOW);
    expect(snapshot(db, CLOSED)).toEqual({
      overrides: [0, 0, 0],
      directory: 0,
      managedBy: 0,
      checks: 0,
      factorSubjects: 0,
      approvers: 0,
      senders: 0,
      callerNumbers: 0,
      refs: 0,
      refreshed: 0,
    });
    // The other person keeps everything; the one row they managed was the closed person's own.
    expect(snapshot(db, OTHER)).toEqual({ ...before, managedBy: 0 });
    expect(before.managedBy).toBe(1);
    expect(counts).toEqual({
      accounts: 1,
      directoryRows: 1,
      managerLinks: 1,
      callerNumbers: 1,
      checkSubjects: 1,
      // Two factor subjects, one approval sent to them, one owner check they sent.
      factorReferences: 4,
      overrideReferences: 3,
      peopleRefs: 1,
    });
    // The ref is kept, unlinked and dated.
    expect(
      db.row<{ account_id: string | null; erased_at_ms: number }>(
        'SELECT account_id, erased_at_ms FROM people_refs WHERE ref = ?',
        REF_CLOSED,
      ),
    ).toEqual({ account_id: null, erased_at_ms: NOW });
    // The closed person's open check stays, with no recorded requester (still blocked).
    expect(
      db.row<{ status: string; subject_account_id: string | null }>(
        'SELECT status, subject_account_id FROM checks WHERE id = ?',
        `ck-${CLOSED}`,
      ),
    ).toEqual({ status: 'open', subject_account_id: null });
  });

  it('never edits the ledger: the chain still verifies and the ref reads "Erased person"', async () => {
    const rows = seed(db);
    const ledgerBefore = await db.query('SELECT * FROM ledger ORDER BY seq');
    await eraseAccount(CLOSED, NOW);
    expect(await db.query('SELECT * FROM ledger ORDER BY seq')).toEqual(ledgerBefore);
    expect(verifyChain(rows).ok).toBe(true);
    const accounts = await accountsForRefs([REF_CLOSED, REF_OTHER]);
    expect(resolveActor(`ref:${REF_CLOSED}`, accounts)).toEqual({ kind: 'erased' });
    expect(resolveActor(`ref:${REF_OTHER}`, accounts)).toEqual({
      kind: 'person',
      accountId: OTHER,
    });
  });

  it('can run again after a crash part way, and finishes the job', async () => {
    seed(db);
    // A crash after the factor statements: run the first three again by hand, then everything.
    await db.exec(
      'UPDATE factors SET approver_account_id = NULL WHERE approver_account_id = ?',
      CLOSED,
    );
    const counts = await eraseAccount(CLOSED, NOW);
    expect(counts.directoryRows).toBe(1);
    expect(snapshot(db, CLOSED).factorSubjects).toBe(0);
    const again = await eraseAccount(CLOSED, NOW + 1);
    expect({ ...again, accounts: 0 }).toEqual({
      accounts: 0,
      directoryRows: 0,
      managerLinks: 0,
      callerNumbers: 0,
      checkSubjects: 0,
      factorReferences: 0,
      overrideReferences: 0,
      peopleRefs: 0,
    });
  });
});

describe('the reporting reads (D71)', () => {
  it('reads every source as a keyset page of distinct ids with the oldest time', async () => {
    seed(db);
    db.run(
      `INSERT INTO checks (id, status, score, tier, updated_at_ms, issue_id, issue_key, created_at_ms, subject_account_id)
       VALUES ('ck-old', 'verified', 0, 'low', 5, 'i-old', 'ITH-7', 5, ?)`,
      CLOSED,
    );
    const subjects = PRIVACY_SOURCES.find((s) => s.name === 'subjects');
    if (!subjects) throw new Error('no subjects source');
    expect(await readSourcePage(subjects, null, 90)).toEqual([
      { accountId: CLOSED, createdAtMs: 5 },
      { accountId: OTHER, createdAtMs: 20 },
    ]);
    expect(await readSourcePage(subjects, CLOSED, 90)).toEqual([
      { accountId: OTHER, createdAtMs: 20 },
    ]);
    expect(await readSourcePage(subjects, null, 1)).toHaveLength(1);
    for (const source of PRIVACY_SOURCES) {
      const page = await readSourcePage(source, null, 90);
      expect(page.map((p) => p.accountId).every((id) => id === CLOSED || id === OTHER)).toBe(true);
    }
  });

  it('orders by bytes, as JavaScript does: upper case before lower case', async () => {
    for (const id of ['b', 'A', 'a', 'B']) {
      db.run(
        'INSERT INTO people_refs (ref, account_id, created_at_ms) VALUES (?, ?, 1)',
        `r-${id}${id === id.toUpperCase() ? 'u' : 'l'}`,
        id,
      );
    }
    const refs = PRIVACY_SOURCES.find((s) => s.name === 'people_refs');
    if (!refs) throw new Error('no people_refs source');
    const page = (await readSourcePage(refs, null, 90)).map((p) => p.accountId);
    expect(page).toEqual(['A', 'B', 'a', 'b']);
    expect(page).toEqual([...page].sort());
  });

  it('records "updated" and reads it back', async () => {
    await recordRefreshed(['x', 'y'], 70);
    await recordRefreshed(['y'], 80);
    expect(await readRefreshed(['x', 'y', 'z'])).toEqual(
      new Map([
        ['x', 70],
        ['y', 80],
      ]),
    );
  });
});
