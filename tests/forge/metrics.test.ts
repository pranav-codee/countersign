// Phase 3 (D61, D62, D67): the rollup's statements run as written against the in-memory
// database, the sweep step's daily slot, and the dashboard's admin guard. Mutation-checked:
// dropping the demo exclusion from a fact read, or the admin check from a dashboard call, fails
// a test here.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestDb } from './sqlite';

const m = vi.hoisted(() => ({
  db: null as TestDb | null,
  setIfAbsent: vi.fn(),
  getKey: vi.fn(),
  isMigrationPending: vi.fn(),
  isJiraAdmin: vi.fn(),
  getPolicy: vi.fn(),
  currentLockdown: vi.fn(),
  verifyLedgerChain: vi.fn(),
}));

vi.mock('@forge/sql', () => ({ sql: {} }));
vi.mock('@forge/resolver', () => ({
  default: class {
    defs: Record<string, (r: { payload: unknown; context: unknown }) => unknown> = {};
    define(name: string, fn: (r: { payload: unknown; context: unknown }) => unknown) {
      this.defs[name] = fn;
    }
    getDefinitions() {
      return this.defs;
    }
  },
}));
vi.mock('../../src/forge/sql/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/forge/sql/db')>()),
  exec: (sql: string, ...p: (string | number | boolean | null)[]) =>
    (m.db as TestDb).exec(sql, ...p),
  query: <T>(sql: string, ...p: (string | number | boolean | null)[]) =>
    (m.db as TestDb).query<T>(sql, ...p),
}));
vi.mock('../../src/forge/kvs/store', () => ({
  setIfAbsent: m.setIfAbsent,
  getKey: m.getKey,
  getPolicy: m.getPolicy,
}));
vi.mock('../../src/forge/schema', () => ({
  isMigrationPending: m.isMigrationPending,
  isUpgradePending: vi.fn().mockResolvedValue(false),
}));
vi.mock('../../src/forge/jira', () => ({ isJiraAdmin: m.isJiraAdmin }));
vi.mock('../../src/forge/context', () => ({ rethrowIfConsentNeeded: vi.fn() }));
vi.mock('../../src/forge/lockdown', () => ({
  currentLockdown: m.currentLockdown,
  lockdownView: () => null,
}));
vi.mock('../../src/forge/ledgerVerify', () => ({ verifyLedgerChain: m.verifyLedgerChain }));
vi.mock('../../src/forge/sql/migrations', () => ({ PHASE3_MIGRATION: 'v009_test' }));
vi.mock('../../src/forge/sql/records', () => ({ listFactors: vi.fn().mockResolvedValue([]) }));
vi.mock('../../src/forge/sql/ledger', () => ({
  listLedgerForIssue: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../src/forge/resolvers/agent', () => ({ ledgerViews: vi.fn().mockResolvedValue([]) }));

const { readDayFacts, writeDay, readSiteMetrics } = await import('../../src/forge/sql/metrics');
const { runRollup, rollupDays, dailySlotKey, DAILY_SLOT_TTL_DAYS } =
  await import('../../src/forge/metrics');
const { rollupDay, dayBounds, ALL_PROJECTS } = await import('../../src/core/metrics');
const { defaultPolicy } = await import('../../src/core/policy');
const { dashboardHandler, rangeDays } = await import('../../src/forge/resolvers/dashboard');
const { testDb } = await import('./sqlite');

const ZONE = 'UTC';
const DAY = '2026-12-14';
const { startMs } = dayBounds(DAY, ZONE);
const at = (minutes: number) => startMs + minutes * 60_000;

let db: TestDb;

function check(id: string, project: string, createdAt: number, demo = false, tier = 'high') {
  db.run(
    `INSERT INTO checks (id, status, score, tier, updated_at_ms, issue_id, issue_key, created_at_ms, project_id, demo)
     VALUES (?, 'open', 60, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    tier,
    createdAt,
    `i-${id}`,
    `ITH-${id}`,
    createdAt,
    project,
    demo,
  );
}

let seq = 0;
function ledger(checkId: string | null, type: string, createdAt: number, data = '{}') {
  seq += 1;
  db.run(
    'INSERT INTO ledger (event_id, check_id, event_type, data, created_at_ms) VALUES (?, ?, ?, ?, ?)',
    `e${seq}`,
    checkId,
    type,
    data,
    createdAt,
  );
}

function passed(id: string, checkId: string, type: string, finishedAt: number) {
  db.run(
    `INSERT INTO factors (id, check_id, type, status, finished_at_ms) VALUES (?, ?, ?, 'passed', ?)`,
    id,
    checkId,
    type,
    finishedAt,
  );
}

function seed() {
  check('a', '10001', at(10));
  check('b', '10001', at(20), false, 'critical');
  check('d', '10001', at(30), true); // demo
  check('old', '10001', at(-60 * 24)); // the day before
  ledger('a', 'gate.blocked', at(11));
  ledger('d', 'gate.blocked', at(31)); // demo: not counted
  ledger(null, 'gate.would_block', at(40)); // no check: site total only
  ledger('a', 'check.verified', at(15));
  ledger('a', 'check.verified', at(50)); // re-verified after a reopen: not counted again
  ledger('d', 'check.verified', at(35)); // demo
  ledger('b', 'owner.denied', at(25));
  ledger('b', 'check.denied', at(26)); // same check: one denial
  ledger('old', 'owner.denied', at(-60)); // first denial the day before: not today
  ledger('old', 'check.denied', at(5));
  ledger('d', 'impersonation.reported', at(36)); // demo: not a denial
  passed('f1', 'a', 'owner_check', at(14));
  passed('f2', 'd', 'owner_check', at(34)); // demo
}

beforeEach(() => {
  vi.clearAllMocks();
  db = testDb();
  m.db = db;
  seq = 0;
  m.getPolicy.mockResolvedValue({ ...defaultPolicy(), fallbackTimeZone: ZONE });
  m.isMigrationPending.mockResolvedValue(false);
  m.setIfAbsent.mockResolvedValue(false);
  m.getKey.mockResolvedValue(at(0));
  m.isJiraAdmin.mockResolvedValue(true);
  m.currentLockdown.mockResolvedValue(null);
});

describe('readDayFacts (SQLite)', () => {
  it('reads one day, leaving demo checks out of every fact (M)', async () => {
    seed();
    const { startMs: s, endMs: e } = dayBounds(DAY, ZONE);
    const facts = await readDayFacts(s, e);
    expect(facts.created.map((c) => c.tier).sort()).toEqual(['critical', 'high']);
    expect(facts.gate.map((g) => g.eventType).sort()).toEqual(['gate.blocked', 'gate.would_block']);
    expect(facts.gate.find((g) => g.eventType === 'gate.would_block')?.projectId).toBeNull();
    expect(facts.verified).toHaveLength(1);
    expect(facts.verified[0]?.ttvMs).toBe(5 * 60_000);
    expect(facts.passed).toEqual([{ projectId: '10001', type: 'owner_check' }]);
  });

  it('counts used overrides, and never a demo one, even after its check was removed', async () => {
    seed();
    ledger('a', 'override.used', at(60), '{"overrideId":"o1"}');
    ledger('a', 'override.reused', at(61), '{"overrideId":"o1"}');
    ledger('d', 'override.used', at(62), '{"demo":true,"overrideId":"o2"}');
    ledger('gone', 'override.used', at(63), '{"demo":true,"overrideId":"o3"}');
    const { startMs: s, endMs: e } = dayBounds(DAY, ZONE);
    const used = (await readDayFacts(s, e)).gate.filter((g) => g.eventType.startsWith('override'));
    expect(used).toEqual([{ projectId: '10001', eventType: 'override.used' }]);
  });

  it('a denied check counts once, on the day of its first denial entry', async () => {
    seed();
    const { startMs: s, endMs: e } = dayBounds(DAY, ZONE);
    expect((await readDayFacts(s, e)).denied).toHaveLength(1);
  });
});

describe('writeDay and the site read', () => {
  it('is idempotent, and a rerun removes rows it no longer writes', async () => {
    seed();
    const { startMs: s, endMs: e } = dayBounds(DAY, ZONE);
    const rows = rollupDay(DAY, await readDayFacts(s, e));
    await writeDay(DAY, 'live', rows, ZONE, 1000);
    await writeDay(DAY, 'live', rows, ZONE, 2000);
    expect(db.row<{ n: number }>('SELECT COUNT(*) AS n FROM metrics_daily').n).toBe(rows.length);
    // The project's checks go: the next run writes only the site total.
    const fewer = rollupDay(DAY, { created: [], gate: [], denied: [], verified: [], passed: [] });
    await writeDay(DAY, 'live', fewer, ZONE, 3000);
    const left = db.query<{ project_id: string }>('SELECT DISTINCT project_id FROM metrics_daily');
    expect((await left).map((r) => r.project_id)).toEqual([ALL_PROJECTS]);
  });

  it('never touches the other source, and the site read returns one source only', async () => {
    db.run(
      `INSERT INTO metrics_daily (day, project_id, metric, source, value, zone, computed_at_ms)
       VALUES (?, '*', 'blocked', 'demo', 9, 'UTC', 1)`,
      DAY,
    );
    await writeDay(
      DAY,
      'live',
      rollupDay(DAY, { created: [], gate: [], denied: [], verified: [], passed: [] }),
      ZONE,
      5000,
    );
    const live = await readSiteMetrics('live', DAY, DAY);
    const demo = await readSiteMetrics('demo', DAY, DAY);
    expect(live.find((r) => r.metric === 'blocked')?.value).toBe(0);
    expect(demo).toEqual([{ day: DAY, metric: 'blocked', value: 9 }]);
  });
});

describe('runRollup: the sweep step (D67)', () => {
  it('recomputes today and yesterday; the daily slot adds the week', () => {
    expect(rollupDays(DAY, false)).toEqual([DAY, '2026-12-13']);
    expect(rollupDays(DAY, true)).toHaveLength(8);
  });

  it('marks the day done with a 2-day TTL after writing all eight days', async () => {
    seed();
    m.getKey.mockResolvedValue(null);
    m.setIfAbsent.mockResolvedValue(true);
    const r = await runRollup(await m.getPolicy(), at(60), () => false);
    expect(m.setIfAbsent).toHaveBeenCalledWith(dailySlotKey(DAY), at(60), DAILY_SLOT_TTL_DAYS);
    expect(DAILY_SLOT_TTL_DAYS).toBe(2);
    expect(r).toMatchObject({ ran: true, daily: true, dailyDone: true, days: 8 });
    const blocked = await readSiteMetrics('live', DAY, DAY);
    expect(blocked.find((x) => x.metric === 'blocked')?.value).toBe(2);
  });

  it('stops at the budget', async () => {
    let calls = 0;
    const r = await runRollup(await m.getPolicy(), at(60), () => (calls += 1) > 1);
    expect(r.days).toBe(1);
  });

  it('a daily run its budget stops early leaves the slot open; the next sweep finishes the week', async () => {
    const slot = new Map<string, number>();
    m.getKey.mockImplementation((k: string) => Promise.resolve(slot.get(k) ?? null));
    m.setIfAbsent.mockImplementation((k: string, v: number) => {
      if (slot.has(k)) return Promise.resolve(false);
      slot.set(k, v);
      return Promise.resolve(true);
    });
    let calls = 0;
    const first = await runRollup(await m.getPolicy(), at(60), () => (calls += 1) > 3);
    expect(first).toMatchObject({ daily: true, dailyDone: false, days: 3 });
    expect(slot.has(dailySlotKey(DAY))).toBe(false);
    const second = await runRollup(await m.getPolicy(), at(120), () => false);
    expect(second).toMatchObject({ daily: true, dailyDone: true, days: 8 });
    expect(slot.get(dailySlotKey(DAY))).toBe(at(120));
    const third = await runRollup(await m.getPolicy(), at(180), () => false);
    expect(third).toMatchObject({ daily: false, dailyDone: false, days: 2 });
  });

  it('an unreadable slot runs today and yesterday only', async () => {
    m.getKey.mockRejectedValue(new Error('kvs down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const r = await runRollup(await m.getPolicy(), at(60), () => false);
    expect(r).toMatchObject({ daily: false, days: 2 });
    expect(m.setIfAbsent).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('waits for v009', async () => {
    m.isMigrationPending.mockResolvedValue(true);
    expect((await runRollup(await m.getPolicy(), at(60), () => false)).ran).toBe(false);
    expect(m.setIfAbsent).not.toHaveBeenCalled();
  });
});

describe('the dashboard resolver (D66)', () => {
  const defs = dashboardHandler as unknown as Record<
    string,
    (r: { payload: unknown; context: unknown }) => Promise<unknown>
  >;
  const callDef = (name: string, payload: unknown = {}) => {
    const fn = defs[name];
    if (!fn) throw new Error(`no resolver ${name}`);
    return fn({ payload, context: {} });
  };

  it('refuses every call from someone who is not a Jira admin (M)', async () => {
    m.isJiraAdmin.mockResolvedValue(false);
    for (const name of [
      'getOverview',
      'searchLedger',
      'verifyLedger',
      'listCampaigns',
      'exportStart',
      'exportPage',
      'exportSeal',
    ]) {
      expect(await callDef(name, { issueKey: 'ITH-1' })).toEqual({
        error: 'Only Jira admins can see the Countersign dashboard.',
      });
    }
    expect(m.verifyLedgerChain).not.toHaveBeenCalled();
  });

  it('reads at most 90 days', () => {
    expect(rangeDays(90)).toBe(90);
    expect(rangeDays(91)).toBe(30);
    expect(rangeDays(-1)).toBe(30);
    expect(rangeDays('30')).toBe(30);
  });

  it('the Overview reads live by default, and demo only when there is no live data', async () => {
    db.run(
      `INSERT INTO metrics_daily (day, project_id, metric, source, value, zone, computed_at_ms)
       VALUES ('2026-12-14', '*', 'blocked', 'demo', 9, 'UTC', 1)`,
    );
    const r = (await callDef('getOverview', {})) as { source: string; hasDemo: boolean };
    expect(r).toMatchObject({ source: 'demo', hasDemo: true });
    const live = (await callDef('getOverview', { source: 'live' })) as { source: string };
    expect(live.source).toBe('live');
  });

  it('the Ledger search refuses anything but a request key, and finds the check', async () => {
    expect(await callDef('searchLedger', { issueKey: "ITH-1' OR 1=1" })).toEqual({
      error: 'Enter a request key, such as ITH-42.',
    });
    seed();
    expect(await callDef('searchLedger', { issueKey: 'ith-d' })).toEqual({
      error: 'Enter a request key, such as ITH-42.',
    });
    check('77', '10001', at(1), true);
    expect(await callDef('searchLedger', { issueKey: ' ith-77 ' })).toMatchObject({
      issueKey: 'ITH-77',
      found: true,
      demo: true,
    });
    expect(await callDef('searchLedger', { issueKey: 'ITH-999' })).toMatchObject({ found: false });
  });

  it('the Ledger search still finds a purged request by its classification (D73)', async () => {
    db.run(
      `INSERT INTO classifications (issue_id, issue_key, mapped, classified_at_ms, purged_at_ms)
       VALUES ('20001', 'ITH-88', 1, 1, 1700000000000)`,
    );
    db.run(
      `INSERT INTO classifications (issue_id, issue_key, mapped, classified_at_ms)
       VALUES ('20002', 'ITH-89', 1, 1)`,
    );
    expect(await callDef('searchLedger', { issueKey: 'ITH-88' })).toMatchObject({
      issueKey: 'ITH-88',
      found: true,
      status: null,
      purgedAtMs: 1_700_000_000_000,
    });
    // A classification that was never purged is not a record of a check.
    expect(await callDef('searchLedger', { issueKey: 'ITH-89' })).toMatchObject({ found: false });
  });
});
