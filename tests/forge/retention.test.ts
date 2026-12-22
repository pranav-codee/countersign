// The daily purge (D73) end to end: the real SQL on the in-memory database, KVS in a map. Off
// purges nothing; a batch writes its pending record first and one retention.purged entry; a
// pending batch is finished first, even after retention is turned off; the day is marked done.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultPolicy, type Policy } from '../../src/core/policy';
import { DAY_MS } from '../../src/core/retention';

const m = vi.hoisted(() => ({
  exec: vi.fn(),
  query: vi.fn(),
  kvs: new Map<string, unknown>(),
  writeLedger: vi.fn(),
  isMigrationPending: vi.fn(),
  isDevelopment: vi.fn(),
}));

vi.mock('@forge/sql', () => ({ sql: {} }));
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: (k: string) => Promise.resolve(m.kvs.get(k)),
    set: (k: string, v: unknown, opts?: { keyPolicy?: string }) => {
      if (opts?.keyPolicy === 'FAIL_IF_EXISTS' && m.kvs.has(k)) {
        return Promise.reject(new Error('exists'));
      }
      m.kvs.set(k, v);
      return Promise.resolve();
    },
    delete: (k: string) => {
      m.kvs.delete(k);
      return Promise.resolve();
    },
  },
}));
vi.mock('../../src/forge/sql/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/forge/sql/db')>()),
  exec: m.exec,
  query: m.query,
}));
vi.mock('../../src/forge/sql/ledger', () => ({ writeLedger: m.writeLedger }));
vi.mock('../../src/forge/schema', () => ({ isMigrationPending: m.isMigrationPending }));
vi.mock('../../src/forge/sql/migrations', () => ({ OVERRIDES_MIGRATION: 'v012_test' }));
vi.mock('../../src/forge/privacyProbe', () => ({ isDevelopment: m.isDevelopment }));

const { purgeOneForTest, runRetention } = await import('../../src/forge/retention');
const { testDb } = await import('./sqlite');

const NOW = Date.UTC(2026, 11, 15, 12);
const never = () => false;
let db: ReturnType<typeof testDb>;

const policy = (enabled: boolean, days = 90): Policy => ({
  ...defaultPolicy(),
  retention: { enabled, days },
});

function addCheck(id: string, ageDays: number, status = 'verified'): void {
  const at = NOW - ageDays * DAY_MS;
  db.run(
    `INSERT INTO checks (id, status, score, tier, updated_at_ms, issue_id, issue_key, created_at_ms, project_id, demo, category)
     VALUES (?, ?, 0, 'low', ?, ?, ?, ?, '100', 0, 'other')`,
    id,
    status,
    at,
    `i-${id}`,
    `ITH-${id}`,
    at,
  );
  db.run(
    'INSERT INTO classifications (issue_id, issue_key, mapped, classified_at_ms) VALUES (?, ?, 1, ?)',
    `i-${id}`,
    `ITH-${id}`,
    at,
  );
  db.run("INSERT INTO signals (check_id, signal_key, points) VALUES (?, 'a', 1)", id);
}

const count = (table: string) => db.row<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).n;

beforeEach(() => {
  vi.clearAllMocks();
  db = testDb();
  m.exec.mockImplementation(db.exec);
  m.query.mockImplementation(db.query);
  m.kvs.clear();
  m.isMigrationPending.mockResolvedValue(false);
  m.writeLedger.mockResolvedValue(null);
  m.isDevelopment.mockReturnValue(true);
});

describe('runRetention', () => {
  it('purges nothing while it is off (RT-3)', async () => {
    addCheck('old', 400);
    expect(await runRetention(policy(false), NOW, never)).toMatchObject({ state: 'off' });
    expect(count('checks')).toBe(1);
    expect(m.writeLedger).not.toHaveBeenCalled();
  });

  it('purges old finished checks in batches, records each, and marks the day done', async () => {
    for (let i = 0; i < 60; i += 1) addCheck(`old${String(i).padStart(2, '0')}`, 100 + i);
    addCheck('young', 30);
    addCheck('open', 400, 'open');
    const run = await runRetention(policy(true), NOW, never);
    expect(run).toMatchObject({ state: 'done', batches: 2 });
    expect(run.counts).toMatchObject({ checks: 60, signals: 60, skipped: 0 });
    expect(count('checks')).toBe(2);
    expect(count('signals')).toBe(2);
    expect(count('classifications')).toBe(62);
    const entries = m.writeLedger.mock.calls.map(
      (c) => c[0] as { eventType: string; data: Record<string, unknown> },
    );
    expect(entries.map((e) => e.eventType)).toEqual(['retention.purged', 'retention.purged']);
    expect(entries.map((e) => e.data.checks)).toEqual([50, 10]);
    expect(entries[0]?.data).toMatchObject({ days: 90, cutoffMs: NOW - 90 * DAY_MS });
    expect(m.kvs.get('retention:pending')).toBeUndefined();
    expect([...m.kvs.keys()].some((k) => k.startsWith('sweep:retention:'))).toBe(true);
    // Done for the day: the next sweep does nothing.
    addCheck('later', 200);
    expect(await runRetention(policy(true), NOW + 60_000, never)).toMatchObject({
      state: 'done_today',
    });
    expect(count('checks')).toBe(3);
  });

  it('finishes a pending batch first, even after retention was turned off', async () => {
    addCheck('half', 200);
    m.kvs.set('retention:pending', {
      checks: [{ id: 'half', issueId: 'i-half' }],
      cutoffMs: NOW - 90 * DAY_MS,
      days: 90,
    });
    const run = await runRetention(policy(false), NOW, never);
    expect(run).toMatchObject({ state: 'off', batches: 1 });
    expect(count('checks')).toBe(0);
    expect(m.kvs.get('retention:pending')).toBeUndefined();
  });

  it('stops at the sweep budget and leaves the rest for the next sweep', async () => {
    for (let i = 0; i < 60; i += 1) addCheck(`old${String(i).padStart(2, '0')}`, 100 + i);
    let calls = 0;
    const budget = () => (calls += 1) > 1;
    expect(await runRetention(policy(true), NOW, budget)).toMatchObject({
      state: 'more',
      batches: 1,
    });
    expect(count('checks')).toBe(10);
  });

  it('waits for the upgrade (v012)', async () => {
    m.isMigrationPending.mockResolvedValue(true);
    addCheck('old', 400);
    expect(await runRetention(policy(true), NOW, never)).toMatchObject({
      state: 'upgrade_pending',
    });
    expect(count('checks')).toBe(1);
  });
});

describe('P14: purge one check now (development only)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW + 1000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('purges a finished check whatever its age, through the same batch', async () => {
    addCheck('fresh', 0);
    const r = await purgeOneForTest('ITH-fresh', 'admin-1');
    expect(r).toMatchObject({ ok: true });
    expect(count('checks')).toBe(0);
    expect(m.writeLedger.mock.calls[0]?.[0]).toMatchObject({
      eventType: 'retention.purged',
      actorAccountId: 'admin-1',
      data: { checks: 1, days: 0 },
    });
  });

  it('refuses open checks, outside development, and unknown keys', async () => {
    addCheck('open', 0, 'open');
    expect(await purgeOneForTest('ITH-open', null)).toMatchObject({ ok: false });
    expect(await purgeOneForTest('ITH-none', null)).toMatchObject({ ok: false });
    m.isDevelopment.mockReturnValue(false);
    addCheck('done', 0);
    expect(await purgeOneForTest('ITH-done', null)).toMatchObject({ ok: false });
    expect(count('checks')).toBe(2);
  });
});
