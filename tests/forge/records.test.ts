// The statements whose safety lives in the SQL, run as written against an in-memory database
// (tests/forge/sqlite.ts) where they can be: the risk writes, the windows, the gate's one read,
// the code, slot and close claims, and the sweep lists. A few are still checked as text. This
// proves what each statement does with the rows it finds, not TiDB's locking.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ exec: vi.fn(), query: vi.fn() }));

vi.mock('@forge/sql', () => ({ sql: {} }));
vi.mock('../../src/forge/sql/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/forge/sql/db')>()),
  exec: m.exec,
  query: m.query,
}));

const {
  answerManagerApproval,
  answerTeammateVouch,
  claimConfirmationClose,
  insertFactor,
  claimOwnerCheckSlot,
  denyCheck,
  insertSignal,
  issueFirstCode,
  listActiveConfirmationFactors,
  listChecksToReconcile,
  listMappedWithoutCheck,
  listWatchedChecks,
  raiseSignal,
  readGateRow,
  recordCodeOutcome,
  reissueCode,
  setCheckScore,
  setCheckStatusAtTier,
  TIER_RANK_SQL,
  voidTruncatedApprovals,
} = await import('../../src/forge/sql/records');
type Factor = import('../../src/forge/sql/records').Factor;
const { TIERS } = await import('../../src/core/types');
const { countOtherRowsWithPhoneHash, getPhoneOnFile, phoneFactsFor } =
  await import('../../src/forge/sql/directory');
const { testDb } = await import('./sqlite');

const flat = (sql: unknown) => String(sql).replace(/\s+/g, ' ').trim();

beforeEach(() => {
  vi.clearAllMocks();
});

describe('answerManagerApproval (fix 1)', () => {
  it('writes only while the approver is still the manager on file, in the same statement', async () => {
    m.exec.mockResolvedValue(1);
    expect(await answerManagerApproval('a1', 'passed', 1000)).toBe(true);
    const [statement, ...params] = m.exec.mock.calls[0] as [string, ...unknown[]];
    const sql = flat(statement);
    expect(sql).toMatch(/^UPDATE factors SET status = \?/);
    expect(sql).toContain("type = 'manager_approval'");
    expect(sql).toContain("status = 'awaiting_approver'");
    expect(sql).toContain('approver_account_id IS NOT NULL');
    expect(sql).toContain(
      'approver_account_id = (SELECT d.manager_account_id FROM directory d WHERE d.account_id = factors.subject_account_id)',
    );
    expect(params).toEqual(['passed', 1000, 1000, 'a1', 1000]);
  });

  it('reports no row written as false', async () => {
    m.exec.mockResolvedValue(0);
    expect(await answerManagerApproval('a1', 'denied', 1000)).toBe(false);
    expect(m.exec.mock.calls[0]?.slice(1)).toEqual(['denied', 1000, 1000, 'a1', 1000]);
  });
});

// D60: the teammate's answer is guarded by approver = viewer in the statement itself.
describe('answerTeammateVouch (D60)', () => {
  let db: ReturnType<typeof testDb>;
  const status = () =>
    db.row<{ status: string }>("SELECT status FROM factors WHERE id = 'v1'").status;

  beforeEach(() => {
    db = testDb();
    m.exec.mockImplementation((sql: string, ...p: (string | number | null)[]) =>
      db.exec(sql, ...p),
    );
    db.run(
      `INSERT INTO factors (id, check_id, type, status, subject_account_id, approver_account_id,
         codes_issued, expires_at_ms) VALUES ('v1', 'c1', 'teammate_vouch', 'awaiting_approver',
         'olivia', 'tess', 0, 5000)`,
    );
  });

  it('writes for the teammate it was sent to', async () => {
    expect(await answerTeammateVouch('v1', 'tess', 'denied', 1000)).toBe(true);
    expect(status()).toBe('denied');
  });

  it('writes nothing for anyone else, or for no one (M)', async () => {
    expect(await answerTeammateVouch('v1', 'eve', 'passed', 1000)).toBe(false);
    expect(await answerTeammateVouch('v1', '', 'passed', 1000)).toBe(false);
    expect(status()).toBe('awaiting_approver');
  });

  it('writes nothing after the window, a second time, or on a manager approval', async () => {
    expect(await answerTeammateVouch('v1', 'tess', 'passed', 5001)).toBe(false);
    expect(await answerTeammateVouch('v1', 'tess', 'passed', 1000)).toBe(true);
    expect(await answerTeammateVouch('v1', 'tess', 'denied', 1000)).toBe(false);
    db.run("UPDATE factors SET type = 'manager_approval', status = 'awaiting_approver'");
    expect(await answerTeammateVouch('v1', 'tess', 'passed', 1000)).toBe(false);
  });
});

describe("the gate's read before a migration has run (fix 2)", () => {
  const source = readFileSync(
    new URL('../../src/forge/sql/migrations.ts', import.meta.url),
    'utf8',
  );
  // Every column a migration added to an existing table, and every table created after v002.
  const addedColumns = [...source.matchAll(/ADD COLUMN IF NOT EXISTS (\w+)/g)].map((x) => x[1]);
  const laterTables = ['people_refs', 'directory'];

  it('finds the columns later migrations added', () => {
    expect(addedColumns).toEqual(
      expect.arrayContaining([
        'subject_source',
        'approver_account_id',
        'slot',
        'cant_sign_in_at_ms',
        'demo',
      ]),
    );
  });

  it('names only what v002 created, so it works on a site that has not run a later migration', async () => {
    m.query.mockResolvedValue([]);
    await readGateRow('1001');
    const sql = flat(m.query.mock.calls[0]?.[0]);
    for (const column of addedColumns) {
      expect(sql, column).not.toMatch(new RegExp(`\\b${column}\\b`));
    }
    for (const table of laterTables) {
      expect(sql, table).not.toMatch(new RegExp(`\\b${table}\\b`));
    }
  });
});

describe('setCheckScore only ever raises risk (audit finding 4)', () => {
  type Row = { score: number; tier: string; tier_floor: string | null };
  let db: ReturnType<typeof testDb>;
  const read = (): Row =>
    db.row<Row>('SELECT score, tier, tier_floor FROM checks WHERE id = ?', 'c1');

  beforeEach(() => {
    db = testDb();
    m.exec.mockImplementation((sql: string, ...p: (string | number | null)[]) =>
      db.exec(sql, ...p),
    );
    db.run(
      "INSERT INTO checks (id, status, score, tier, tier_floor, updated_at_ms) VALUES ('c1', 'open', 30, 'elevated', NULL, 0)",
    );
  });

  it('ranks tiers in the same order as TIERS', () => {
    expect(TIER_RANK_SQL('x')).toBe(`FIELD(x, ${TIERS.map((t) => `'${t}'`).join(', ')})`);
  });

  // Two reconciles that read the check at the same time: A saw the lockout (+20, floor elevated),
  // B saw the tampered request (+30). Whichever write lands last, nothing is lowered.
  const writeA = () => setCheckScore('c1', 50, 'elevated', 'elevated', 10);
  const writeB = () => setCheckScore('c1', 60, 'high', null, 11);

  it.each([
    ['A then B', [writeA, writeB]],
    ['B then A', [writeB, writeA]],
  ])(
    'two reconciles in either order keep the highest score, tier and floor: %s',
    async (_, order) => {
      for (const write of order) await write();
      expect(read()).toEqual({ score: 60, tier: 'high', tier_floor: 'elevated' });
    },
  );

  it('a lower write after a higher one changes nothing but the time', async () => {
    await setCheckScore('c1', 85, 'critical', 'critical', 10);
    await setCheckScore('c1', 40, 'elevated', null, 11);
    await setCheckScore('c1', 40, 'elevated', 'high', 12);
    expect(read()).toEqual({ score: 85, tier: 'critical', tier_floor: 'critical' });
  });

  it('denyCheck never lowers the stored score', async () => {
    db.run("UPDATE checks SET score = 90, tier = 'critical' WHERE id = 'c1'");
    await denyCheck('c1', 80, 20);
    expect(read()).toMatchObject({ score: 90, tier: 'critical', tier_floor: 'critical' });
  });
});

describe('the response window is enforced in the statement (D26, audit finding 8)', () => {
  let db: ReturnType<typeof testDb>;
  const status = (): string =>
    db.row<{ status: string }>("SELECT status FROM factors WHERE id = 'f1'").status;

  beforeEach(() => {
    db = testDb();
    m.exec.mockImplementation((sql: string, ...p: (string | number | null)[]) =>
      db.exec(sql, ...p),
    );
  });

  const factor = (type: string, factorStatus: string, expires: number | null, codes = 0) =>
    db.run(
      `INSERT INTO factors (id, check_id, type, status, subject_account_id, approver_account_id,
         codes_issued, expires_at_ms) VALUES ('f1', 'c1', ?, ?, 'olivia', 'mgr', ?, ?)`,
      type,
      factorStatus,
      codes,
      expires,
    );

  it('confirm at expiresAtMs + 1 is refused, and the factor stays awaiting_owner', async () => {
    factor('owner_check', 'awaiting_owner', 1000);
    expect(await issueFirstCode('f1', 'h', 9000, 9000, 1001)).toBe(false);
    expect(status()).toBe('awaiting_owner');
  });

  it('confirm at the deadline itself, or with no deadline, still works', async () => {
    factor('owner_check', 'awaiting_owner', 1000);
    expect(await issueFirstCode('f1', 'h', 9000, 9000, 1000)).toBe(true);
    db.run('DELETE FROM factors');
    factor('owner_check', 'awaiting_owner', null);
    expect(await issueFirstCode('f1', 'h', 9000, 9000, 5000)).toBe(true);
    expect(status()).toBe('code_issued');
  });

  it('a new code after the deadline is refused', async () => {
    factor('owner_check', 'code_issued', 1000, 1);
    expect(await reissueCode('f1', 'h2', 9000, 1, 3, 9000, 1001)).toBe(false);
    expect(await reissueCode('f1', 'h2', 9000, 1, 3, 9000, 999)).toBe(true);
  });

  it('an approval answered after the deadline is refused, even by the manager on file', async () => {
    db.run("INSERT INTO directory (account_id, manager_account_id) VALUES ('olivia', 'mgr')");
    factor('manager_approval', 'awaiting_approver', 1000);
    expect(await answerManagerApproval('f1', 'passed', 1001)).toBe(false);
    expect(status()).toBe('awaiting_approver');
    expect(await answerManagerApproval('f1', 'passed', 1000)).toBe(true);
    expect(status()).toBe('passed');
  });
});

describe('listActiveConfirmationFactors (audit finding 2)', () => {
  it('lists only waiting factors that have a confirmation request', async () => {
    m.query.mockResolvedValue([]);
    await listActiveConfirmationFactors(100);
    const sql = flat(m.query.mock.calls[0]?.[0]);
    expect(sql).toContain("status IN ('awaiting_owner', 'code_issued', 'awaiting_approver')");
    expect(sql).toContain('confirmation_issue_id IS NOT NULL');
    expect(sql).toMatch(/LIMIT 100$/);
  });
});

/** Runs both exec and query against one in-memory database. */
function useDb(): ReturnType<typeof testDb> {
  const db = testDb();
  m.exec.mockImplementation((sql: string, ...p: (string | number | null)[]) => db.exec(sql, ...p));
  m.query.mockImplementation((sql: string, ...p: (string | number | null)[]) =>
    db.query(sql, ...p),
  );
  return db;
}

const addCheck = (
  db: ReturnType<typeof testDb>,
  id: string,
  status: string,
  createdAt: number,
  extra: { tier?: string; floor?: string | null; updatedAt?: number } = {},
) =>
  db.run(
    `INSERT INTO checks (id, status, score, tier, tier_floor, updated_at_ms, issue_id, issue_key, created_at_ms)
     VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)`,
    id,
    status,
    extra.tier ?? 'low',
    extra.floor ?? null,
    extra.updatedAt ?? 0,
    `i-${id}`,
    `ITH-${id}`,
    createdAt,
  );

describe('the watched checks (D43; audit B, F1 and F5)', () => {
  it('lists open, locked, denied and withdrawn checks, oldest first, never a verified one', async () => {
    const db = useDb();
    addCheck(db, 'a', 'open', 1);
    addCheck(db, 'b', 'locked', 3);
    addCheck(db, 'c', 'verified', 4);
    addCheck(db, 'd', 'denied', 5);
    addCheck(db, 'e', 'withdrawn', 6);
    addCheck(db, 'f', 'open', 2);
    const rows = await listWatchedChecks(null, 200);
    expect(rows.map((r) => r.id)).toEqual(['a', 'f', 'b', 'd', 'e']);
    expect(rows[0]).toEqual({
      id: 'a',
      issueId: 'i-a',
      issueKey: 'ITH-a',
      status: 'open',
      createdAtMs: 1,
    });
  });

  it('drops a check once it has a bypass or a monitored entry', async () => {
    const db = useDb();
    addCheck(db, 'a', 'open', 1);
    addCheck(db, 'b', 'locked', 2);
    addCheck(db, 'c', 'open', 3);
    db.run("INSERT INTO ledger (event_id) VALUES ('gate.bypassed:a')");
    db.run("INSERT INTO ledger (event_id) VALUES ('gate.monitored:b')");
    expect((await listWatchedChecks(null, 200)).map((r) => r.id)).toEqual(['c']);
  });

  it('a Cancel pass ends the watch on a denied or withdrawn check, never on an open one', async () => {
    const db = useDb();
    addCheck(db, 'd', 'denied', 1);
    addCheck(db, 'w', 'withdrawn', 2);
    addCheck(db, 'o', 'open', 3);
    addCheck(db, 'x', 'denied', 4);
    for (const id of ['d', 'w', 'o']) {
      db.run('INSERT INTO ledger (event_id) VALUES (?)', `gate.finished_passed:${id}`);
    }
    expect((await listWatchedChecks(null, 200)).map((r) => r.id)).toEqual(['o', 'x']);
  });

  it('pages oldest first after the cursor, ties broken by id (F5)', async () => {
    const db = useDb();
    addCheck(db, 'a', 'open', 1);
    addCheck(db, 'b', 'open', 2);
    addCheck(db, 'c', 'open', 2);
    addCheck(db, 'd', 'open', 3);
    const first = await listWatchedChecks(null, 2);
    expect(first.map((r) => r.id)).toEqual(['a', 'b']);
    const second = await listWatchedChecks({ atMs: 2, id: 'b' }, 2);
    expect(second.map((r) => r.id)).toEqual(['c', 'd']);
    expect(await listWatchedChecks({ atMs: 3, id: 'd' }, 2)).toEqual([]);
  });
});

describe('the reconcile list pages oldest first (audit B, F5)', () => {
  it('lists checks with a waiting factor or a recent change, after the cursor', async () => {
    const db = useDb();
    addCheck(db, 'a', 'open', 1, { updatedAt: 500 });
    addCheck(db, 'b', 'verified', 2, { updatedAt: 10 });
    addCheck(db, 'c', 'withdrawn', 3, { updatedAt: 500 });
    addCheck(db, 'd', 'open', 4, { updatedAt: 10 });
    db.run(
      "INSERT INTO factors (id, check_id, type, status) VALUES ('f1', 'd', 'owner_check', 'awaiting_owner')",
    );
    db.run(
      "INSERT INTO factors (id, check_id, type, status) VALUES ('f2', 'b', 'owner_check', 'passed')",
    );
    // a: recent; b: old with only a passed factor; c: withdrawn; d: old but waiting on a factor.
    expect(await listChecksToReconcile(100, null, 200)).toEqual([
      { id: 'a', createdAtMs: 1 },
      { id: 'd', createdAtMs: 4 },
    ]);
    expect((await listChecksToReconcile(100, { atMs: 1, id: 'a' }, 200)).map((r) => r.id)).toEqual([
      'd',
    ]);
  });
});

describe('mapped requests with no check (audit B, F4)', () => {
  it('lists mapped classifications without a check, oldest first after the cursor', async () => {
    const db = useDb();
    const classify = (id: string, mapped: number, at: number) =>
      db.run(
        'INSERT INTO classifications (issue_id, issue_key, mapped, classified_at_ms) VALUES (?, ?, ?, ?)',
        id,
        `ITH-${id}`,
        mapped,
        at,
      );
    classify('1', 1, 5);
    classify('2', 1, 1);
    classify('3', 0, 2);
    classify('4', 1, 3);
    addCheck(db, 'c4', 'open', 3);
    db.run("UPDATE checks SET issue_id = '4' WHERE id = 'c4'");
    expect(await listMappedWithoutCheck(null, 50)).toEqual([
      { issueId: '2', issueKey: 'ITH-2', classifiedAtMs: 1 },
      { issueId: '1', issueKey: 'ITH-1', classifiedAtMs: 5 },
    ]);
    expect((await listMappedWithoutCheck({ atMs: 1, id: '2' }, 50)).map((r) => r.issueId)).toEqual([
      '1',
    ]);
  });
});

describe("the gate's one read, run as written (audit B, F2, F8 and D48)", () => {
  const factor = (db: ReturnType<typeof testDb>, id: string, type: string, status: string) =>
    db.run(
      'INSERT INTO factors (id, check_id, type, status) VALUES (?, ?, ?, ?)',
      id,
      'c1',
      type,
      status,
    );
  const signal = (db: ReturnType<typeof testDb>, key: string, points: number) =>
    db.run(
      'INSERT INTO signals (check_id, signal_key, points) VALUES (?, ?, ?)',
      'c1',
      key,
      points,
    );

  it('reads neither a classification nor a check as nothing', async () => {
    useDb();
    expect(await readGateRow('i-c1')).toMatchObject({
      mapped: null,
      checkId: null,
      passedTypes: [],
      hasDeniedFactor: false,
      signalPoints: 0,
      freshRoots: [],
    });
  });

  it('counts only passed factors, each type once, and sees a denied one', async () => {
    const db = useDb();
    db.run(
      "INSERT INTO classifications (issue_id, issue_key, mapped) VALUES ('i-c1', 'ITH-c1', 1)",
    );
    addCheck(db, 'c1', 'open', 1, { tier: 'elevated' });
    factor(db, 'f1', 'owner_check', 'passed');
    factor(db, 'f2', 'owner_check', 'passed');
    factor(db, 'f3', 'manager_approval', 'void');
    factor(db, 'f4', 'manager_approval', 'expired');
    factor(db, 'f5', 'owner_check', 'locked');
    factor(db, 'f6', 'manager_approval', 'awaiting_approver');
    let row = await readGateRow('i-c1');
    expect(row).toMatchObject({
      mapped: true,
      checkId: 'c1',
      status: 'open',
      tier: 'elevated',
      tierValid: true,
      passedTypes: ['owner_check'],
      hasDeniedFactor: false,
    });
    factor(db, 'f7', 'manager_approval', 'denied');
    row = await readGateRow('i-c1');
    expect(row.passedTypes).toEqual(['owner_check']);
    expect(row.hasDeniedFactor).toBe(true);
    expect(row.deniedTypes).toEqual(['manager_approval']);
  });

  it('step 5: a confirmed callback is a passed type, and a "didn\'t ask" a denied type', async () => {
    const db = useDb();
    addCheck(db, 'c1', 'open', 1, { tier: 'low' });
    factor(db, 'f1', 'callback', 'not_reached');
    let row = await readGateRow('i-c1');
    expect(row.passedTypes).toEqual([]);
    expect(row.hasDeniedFactor).toBe(false);
    factor(db, 'f2', 'callback', 'passed');
    row = await readGateRow('i-c1');
    expect(row.passedTypes).toEqual(['callback']);
    factor(db, 'f3', 'callback', 'denied');
    row = await readGateRow('i-c1');
    expect(row.deniedTypes).toEqual(['callback']);
  });

  it('sums the stored signal points, and reads the floor (F2)', async () => {
    const db = useDb();
    addCheck(db, 'c1', 'verified', 1, { tier: 'low', floor: 'high' });
    signal(db, 'provenance', 30);
    signal(db, 'confirmation_tampered', 30);
    signal(db, 'channel', 0);
    const row = await readGateRow('i-c1');
    expect(row.signalPoints).toBe(60);
    expect(row.tierFloor).toBe('high');
    expect(row.tierFloorValid).toBe(true);
  });

  it('an unreadable floor is reported as unreadable', async () => {
    const db = useDb();
    addCheck(db, 'c1', 'verified', 1, { floor: 'bogus' });
    const row = await readGateRow('i-c1');
    expect(row.tierFloor).toBeNull();
    expect(row.tierFloorValid).toBe(false);
  });

  it('lists the directory-change signals that scored points, and only those (D48)', async () => {
    const db = useDb();
    addCheck(db, 'c1', 'open', 1);
    signal(db, 'manager_recently_changed', 30);
    signal(db, 'number_recently_set', 0);
    signal(db, 'provenance', 30);
    expect((await readGateRow('i-c1')).freshRoots).toEqual(['manager_recently_changed']);
    db.run("UPDATE signals SET points = 30 WHERE signal_key = 'number_recently_set'");
    expect((await readGateRow('i-c1')).freshRoots).toEqual([
      'manager_recently_changed',
      'number_recently_set',
    ]);
  });
});

describe('a signal added after the check marks it changed, for the sweep (audit B, F2)', () => {
  const updated = (db: ReturnType<typeof testDb>) =>
    db.row<{ updated_at_ms: number }>("SELECT updated_at_ms FROM checks WHERE id = 'c1'")
      .updated_at_ms;
  const sig = (key: string, points: number) => ({ key, points, available: true, reason: 'r' });

  it('a new signal with points touches the check; one with none, or a repeat, does not', async () => {
    const db = useDb();
    addCheck(db, 'c1', 'verified', 1, { updatedAt: 10 });
    expect(await insertSignal('c1', sig('channel', 0), 100)).toBe(true);
    expect(updated(db)).toBe(10);
    expect(await insertSignal('c1', sig('confirmation_tampered', 30), 200)).toBe(true);
    expect(updated(db)).toBe(200);
    expect(await insertSignal('c1', sig('confirmation_tampered', 30), 300)).toBe(false);
    expect(updated(db)).toBe(200);
  });

  it('a raise touches the check; a lower value changes nothing', async () => {
    const db = useDb();
    addCheck(db, 'c1', 'open', 1, { updatedAt: 10 });
    await insertSignal('c1', sig('manager_recently_changed', 0), 20);
    expect(await raiseSignal('c1', sig('manager_recently_changed', 30), 400)).toBe(true);
    expect(updated(db)).toBe(400);
    expect(await raiseSignal('c1', sig('manager_recently_changed', 0), 500)).toBe(false);
    expect(updated(db)).toBe(400);
  });

  it('never moves the time backwards', async () => {
    const db = useDb();
    addCheck(db, 'c1', 'open', 1, { updatedAt: 900 });
    await insertSignal('c1', sig('confirmation_tampered', 30), 800);
    expect(updated(db)).toBe(900);
  });
});

describe('the security statements, run as written (audit B, F8)', () => {
  const factorRow = (db: ReturnType<typeof testDb>, attempts = 0, status = 'code_issued') =>
    db.run(
      `INSERT INTO factors (id, check_id, type, status, code_hash, attempts)
       VALUES ('f1', 'c1', 'owner_check', ?, 'hash-1', ?)`,
      status,
      attempts,
    );
  const read = (db: ReturnType<typeof testDb>) =>
    db.row<{ status: string; attempts: number; code_hash: string | null }>(
      "SELECT status, attempts, code_hash FROM factors WHERE id = 'f1'",
    );
  const seen = (attempts: number, codeHash = 'hash-1') =>
    ({ id: 'f1', attempts, codeHash }) as Factor;

  it('recordCodeOutcome: two submissions that read the same attempt count write once', async () => {
    const db = useDb();
    factorRow(db);
    const wrong = { status: 'code_issued' as const, attempts: 1, clearCode: false };
    expect(await recordCodeOutcome(seen(0), wrong, 1)).toBe(true);
    expect(await recordCodeOutcome(seen(0), wrong, 2)).toBe(false);
    expect(read(db).attempts).toBe(1);
  });

  it('recordCodeOutcome: a code passes once, and a stale or used code never passes', async () => {
    const db = useDb();
    factorRow(db);
    const pass = { status: 'passed' as const, attempts: 0, clearCode: true };
    expect(await recordCodeOutcome(seen(0), pass, 1)).toBe(true);
    expect(read(db)).toEqual({ status: 'passed', attempts: 0, code_hash: null });
    expect(await recordCodeOutcome(seen(0), pass, 2)).toBe(false);
    db.run('DELETE FROM factors');
    factorRow(db);
    expect(await recordCodeOutcome(seen(0, 'old-hash'), pass, 3)).toBe(false);
    expect(read(db).status).toBe('code_issued');
  });

  it('recordCodeOutcome: nothing is written on a factor that is no longer waiting for a code', async () => {
    const db = useDb();
    factorRow(db, 0, 'void');
    const pass = { status: 'passed' as const, attempts: 0, clearCode: true };
    expect(await recordCodeOutcome(seen(0), pass, 1)).toBe(false);
    expect(read(db).status).toBe('void');
  });

  it('setCheckStatusAtTier verifies only from the expected status at the judged tier', async () => {
    const db = useDb();
    addCheck(db, 'c1', 'open', 1, { tier: 'high' });
    expect(await setCheckStatusAtTier('c1', 'open', 'verified', 'elevated', 5)).toBe(false);
    expect(await setCheckStatusAtTier('c1', 'locked', 'verified', 'high', 5)).toBe(false);
    expect(db.row<{ status: string }>("SELECT status FROM checks WHERE id = 'c1'").status).toBe(
      'open',
    );
    expect(await setCheckStatusAtTier('c1', 'open', 'verified', 'high', 5)).toBe(true);
    db.run("UPDATE checks SET status = 'locked'");
    expect(await setCheckStatusAtTier('c1', 'open', 'verified', 'high', 6)).toBe(false);
  });

  it('claimOwnerCheckSlot: two sends that read the same count claim one slot', async () => {
    const db = useDb();
    addCheck(db, 'c1', 'open', 1);
    expect(await claimOwnerCheckSlot('c1', 0, 1)).toBe(true);
    expect(await claimOwnerCheckSlot('c1', 0, 2)).toBe(false);
    expect(await claimOwnerCheckSlot('c1', 1, 3)).toBe(true);
    expect(
      db.row<{ n: number }>("SELECT owner_checks_sent AS n FROM checks WHERE id = 'c1'").n,
    ).toBe(2);
    db.run("UPDATE checks SET status = 'locked'");
    expect(await claimOwnerCheckSlot('c1', 2, 4)).toBe(false);
  });

  it('claimConfirmationClose: one worker claims; a stale claim is taken over', async () => {
    const db = useDb();
    db.run(
      "INSERT INTO factors (id, check_id, type, status) VALUES ('f1', 'c1', 'owner_check', 'passed')",
    );
    expect(await claimConfirmationClose('f1', 1000, 600)).toBe(true);
    expect(await claimConfirmationClose('f1', 1200, 600)).toBe(false);
    expect(await claimConfirmationClose('f1', 1601, 600)).toBe(true);
  });
});

describe('factor status width and the truncation repair (D54)', () => {
  const approvalRow = (over: Partial<Factor> = {}): Factor => ({
    id: 'f1',
    checkId: 'c1',
    type: 'manager_approval',
    status: 'awaiting_approver',
    subjectAccountId: 'olivia',
    confirmationIssueId: null,
    confirmationIssueKey: null,
    codeHash: null,
    codeExpiresAtMs: null,
    codesIssued: 0,
    attempts: 0,
    sentByAccountId: 'agent',
    expiresAtMs: 2000,
    createdAtMs: 1000,
    updatedAtMs: 1000,
    finishedAtMs: null,
    approverAccountId: 'max',
    slot: 1,
    ...over,
  });
  const statuses = (db: ReturnType<typeof testDb>) =>
    db.query<{ id: string; status: string; slot: number | null }>(
      'SELECT id, status, slot FROM factors ORDER BY id',
    );

  it('insertFactor stores a sent approval as awaiting_approver, whole', async () => {
    const db = useDb();
    await insertFactor(approvalRow());
    expect(await statuses(db)).toEqual([{ id: 'f1', status: 'awaiting_approver', slot: 1 }]);
  });

  it('the test database refuses a value longer than its column, as Forge SQL should have', async () => {
    useDb();
    await expect(
      insertFactor(approvalRow({ status: 'x'.repeat(33) as Factor['status'] })),
    ).rejects.toThrow('Data too long for factors.status (32)');
  });

  it('voidTruncatedApprovals voids only truncated rows, keeps their slot, and is idempotent', async () => {
    const db = useDb();
    db.run(
      `INSERT INTO factors (id, check_id, type, status, slot) VALUES
         ('f1', 'c1', 'manager_approval', 'awaiting_approve', 1),
         ('f2', 'c1', 'manager_approval', 'awaiting_approver', 2),
         ('f3', 'c2', 'owner_check', 'awaiting_owner', 1)`,
    );
    expect(await voidTruncatedApprovals()).toBe(1);
    expect(await statuses(db)).toEqual([
      { id: 'f1', status: 'void', slot: 1 },
      { id: 'f2', status: 'awaiting_approver', slot: 2 },
      { id: 'f3', status: 'awaiting_owner', slot: 1 },
    ]);
    expect(await voidTruncatedApprovals()).toBe(0);
  });
});

describe('step 5: the number on file in the directory', () => {
  const row = (db: ReturnType<typeof testDb>, id: string, hash: string | null) =>
    db.run(
      'INSERT INTO directory (account_id, phone_enc, phone_hash) VALUES (?, ?, ?)',
      id,
      hash ? `enc-${id}` : null,
      hash,
    );

  it("counts other rows with the same keyed hash, never the person's own", async () => {
    const db = useDb();
    row(db, 'olivia', 'h1');
    expect(await countOtherRowsWithPhoneHash('h1', 'olivia')).toBe(0);
    row(db, 'agent', 'h1');
    row(db, 'max', 'h2');
    expect(await countOtherRowsWithPhoneHash('h1', 'olivia')).toBe(1);
  });

  it('reads the ciphertext and hash for the reveal; null without a row', async () => {
    const db = useDb();
    row(db, 'olivia', 'h1');
    expect(await getPhoneOnFile('olivia')).toEqual({ phoneEnc: 'enc-olivia', phoneHash: 'h1' });
    expect(await getPhoneOnFile('nobody')).toBeNull();
  });

  it('phoneFactsFor: undefined without a row or times; shared count only with a number', async () => {
    const db = useDb();
    row(db, 'olivia', 'h1');
    row(db, 'agent', 'h1');
    expect(await phoneFactsFor(null, { phoneSetAtMs: null })).toBeUndefined();
    expect(await phoneFactsFor({ accountId: 'olivia', phoneHash: 'h1' }, null)).toBeUndefined();
    expect(
      await phoneFactsFor({ accountId: 'olivia', phoneHash: 'h1' }, { phoneSetAtMs: 5 }),
    ).toEqual({ hasNumber: true, setAtMs: 5, sharedWith: 1 });
    expect(
      await phoneFactsFor({ accountId: 'olivia', phoneHash: null }, { phoneSetAtMs: null }),
    ).toEqual({ hasNumber: false, setAtMs: null, sharedWith: 0 });
  });
});
