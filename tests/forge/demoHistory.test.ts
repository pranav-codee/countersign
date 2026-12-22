// D65: loading and removing the demo history against the in-memory database. Mutation-checked:
// a removal that deletes live rows or live campaigns, or a load that writes live rows, fails here.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestDb } from './sqlite';

const m = vi.hoisted(() => ({
  db: null as TestDb | null,
  ledger: [] as {
    eventType: string;
    data: Record<string, unknown>;
    actorAccountId: string | null;
  }[],
  isMigrationPending: vi.fn(),
}));

vi.mock('@forge/sql', () => ({ sql: {} }));
vi.mock('../../src/forge/sql/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/forge/sql/db')>()),
  exec: (sql: string, ...p: (string | number | boolean | null)[]) =>
    (m.db as TestDb).exec(sql, ...p),
  query: <T>(sql: string, ...p: (string | number | boolean | null)[]) =>
    (m.db as TestDb).query<T>(sql, ...p),
}));
vi.mock('../../src/forge/sql/ledger', () => ({
  writeLedger: (e: (typeof m.ledger)[number]) => {
    m.ledger.push(e);
    return Promise.resolve();
  },
}));
vi.mock('../../src/forge/schema', () => ({ isMigrationPending: m.isMigrationPending }));
vi.mock('../../src/forge/sql/migrations', () => ({ PHASE3_MIGRATION: 'v009_test' }));

const { loadDemoHistory, removeDemoHistory } = await import('../../src/forge/demoHistory');
const { insertDemoCampaign } = await import('../../src/forge/sql/campaigns');
const { readSiteMetrics } = await import('../../src/forge/sql/metrics');
const { defaultPolicy } = await import('../../src/core/policy');
const { DEMO_DAYS } = await import('../../src/core/demoHistory');
const { METRICS } = await import('../../src/core/metrics');
const { testDb } = await import('./sqlite');

const NOW = Date.UTC(2026, 11, 14, 12);
const policy = { ...defaultPolicy(), fallbackTimeZone: 'UTC' };
let db: TestDb;

const count = (sql: string) => db.row<{ n: number }>(sql).n;

beforeEach(() => {
  db = testDb();
  m.db = db;
  m.ledger = [];
  m.isMigrationPending.mockResolvedValue(false);
  // Live data that must survive everything below.
  db.run(
    `INSERT INTO metrics_daily (day, project_id, metric, source, value, zone, computed_at_ms)
     VALUES ('2026-12-14', '*', 'blocked', 'live', 3, 'UTC', 1)`,
  );
  db.run(
    `INSERT INTO campaigns (id, rule, window_start_ms, window_end_ms, evidence, created_at_ms)
     VALUES ('R4:1', 'R4', 0, 1, '{}', 1)`,
  );
});

describe('loadDemoHistory', () => {
  it('writes only demo rows and demo campaigns; the live ones are untouched (M)', async () => {
    const r = await loadDemoHistory(policy, 'admin-1', NOW);
    expect(r).toMatchObject({ ok: true, tone: 'success' });
    expect(count("SELECT COUNT(*) AS n FROM metrics_daily WHERE source = 'demo'")).toBe(
      DEMO_DAYS * METRICS.length,
    );
    expect(count("SELECT COUNT(*) AS n FROM metrics_daily WHERE source = 'live'")).toBe(1);
    const live = await readSiteMetrics('live', '2026-12-14', '2026-12-14');
    expect(live).toEqual([{ day: '2026-12-14', metric: 'blocked', value: 3 }]);
    expect(count('SELECT COUNT(*) AS n FROM campaigns WHERE demo = 1')).toBe(2);
    expect(count("SELECT COUNT(*) AS n FROM campaigns WHERE id = 'R4:1' AND demo = 0")).toBe(1);
  });

  it('is idempotent: a second load replaces the first', async () => {
    await loadDemoHistory(policy, 'admin-1', NOW);
    await loadDemoHistory(policy, 'admin-1', NOW + 60_000);
    expect(count("SELECT COUNT(*) AS n FROM metrics_daily WHERE source = 'demo'")).toBe(
      DEMO_DAYS * METRICS.length,
    );
    expect(count('SELECT COUNT(*) AS n FROM campaigns WHERE demo = 1')).toBe(2);
  });

  it('one ledger entry with counts only, by the admin who clicked', async () => {
    await loadDemoHistory(policy, 'admin-1', NOW);
    expect(m.ledger).toHaveLength(1);
    expect(m.ledger[0]).toMatchObject({
      eventType: 'demo.history_loaded',
      actorAccountId: 'admin-1',
      data: { days: DEMO_DAYS, rows: DEMO_DAYS * METRICS.length, campaigns: 2 },
    });
  });

  it('waits for v009', async () => {
    m.isMigrationPending.mockResolvedValue(true);
    expect(await loadDemoHistory(policy, 'admin-1', NOW)).toMatchObject({ ok: false });
    expect(count("SELECT COUNT(*) AS n FROM metrics_daily WHERE source = 'demo'")).toBe(0);
  });
});

describe('removeDemoHistory', () => {
  it('removes every demo row and campaign, and nothing live (M)', async () => {
    await loadDemoHistory(policy, 'admin-1', NOW);
    const r = await removeDemoHistory('admin-1', NOW + 1);
    expect(r).toMatchObject({ ok: true });
    expect(count("SELECT COUNT(*) AS n FROM metrics_daily WHERE source = 'demo'")).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM campaigns WHERE demo = 1')).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM metrics_daily WHERE source = 'live'")).toBe(1);
    expect(count("SELECT COUNT(*) AS n FROM campaigns WHERE id = 'R4:1'")).toBe(1);
    expect(m.ledger.at(-1)).toMatchObject({
      eventType: 'demo.history_removed',
      data: { rows: DEMO_DAYS * METRICS.length, campaigns: 2 },
    });
  });
});

describe('insertDemoCampaign', () => {
  it('refuses an id that could be a live campaign', async () => {
    await expect(
      insertDemoCampaign({
        id: 'R1:5',
        rule: 'R1',
        evidence: '{}',
        createdAtMs: 1,
        windowStartMs: 0,
        windowEndMs: 1,
        lockdownUntilMs: null,
        endedAtMs: null,
      }),
    ).rejects.toThrow();
  });
});
