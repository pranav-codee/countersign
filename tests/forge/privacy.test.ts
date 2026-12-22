// The reporting cycle (D71, D72) end to end: the real SQL on the in-memory database, KVS in a
// map, and privacy.reportPersonalData mocked. At most 90 accounts a call, one call at a time; a
// closed account is erased; 429 and 401 stop the run; logs and ledger hold counts only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CYCLE_PERIOD_MS } from '../../src/core/privacy';

const m = vi.hoisted(() => ({
  exec: vi.fn(),
  query: vi.fn(),
  report: vi.fn(),
  kvs: new Map<string, unknown>(),
  writeLedger: vi.fn(),
  isMigrationPending: vi.fn(),
  getAppAccountId: vi.fn(),
}));

vi.mock('@forge/sql', () => ({ sql: {} }));
vi.mock('@forge/api', () => ({ privacy: { reportPersonalData: m.report } }));
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: (k: string) => Promise.resolve(m.kvs.get(k)),
    set: (k: string, v: unknown) => {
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
vi.mock('../../src/forge/jira', () => ({ getAppAccountId: m.getAppAccountId }));

const { runPrivacy } = await import('../../src/forge/privacy');
const { testDb } = await import('./sqlite');

const NOW = Date.UTC(2026, 11, 15, 12, 20);
const never = () => false;
let db: ReturnType<typeof testDb>;

function addPeople(n: number, prefix = 'acc'): string[] {
  const ids = Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(4, '0')}`);
  for (const id of ids) {
    db.run(
      "INSERT INTO directory (account_id, source, created_at_ms, updated_at_ms) VALUES (?, 'csv', 1000, 1000)",
      id,
    );
  }
  return ids;
}

/** A Response-like rejection, as the Forge helper gives. */
function refusal(status: number, retryAfter?: string) {
  return {
    status,
    statusText: status === 429 ? 'Too Many Requests' : 'Forbidden',
    headers: { get: (h: string) => (h === 'retry-after' ? (retryAfter ?? null) : null) },
    text: () => Promise.resolve(''),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
  db = testDb();
  m.exec.mockImplementation(db.exec);
  m.query.mockImplementation(db.query);
  m.kvs.clear();
  m.isMigrationPending.mockResolvedValue(false);
  m.getAppAccountId.mockResolvedValue('app-account');
  m.writeLedger.mockResolvedValue(null);
  m.report.mockResolvedValue([]);
});

describe('a cycle', () => {
  it('reports every stored id once, 90 a call, one call at a time, and finishes', async () => {
    const ids = addPeople(200);
    let inFlight = 0;
    let most = 0;
    m.report.mockImplementation(async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return [];
    });
    const run = await runPrivacy(NOW, never);
    expect(run).toMatchObject({ state: 'finished', calls: 3, reported: 200 });
    expect(most).toBe(1);
    const sent = m.report.mock.calls.map((c) => c[0] as { accountId: string; updatedAt: string }[]);
    expect(sent.map((s) => s.length)).toEqual([90, 90, 20]);
    expect(sent.flat().map((a) => a.accountId)).toEqual(ids);
    expect(sent[0]?.[0]?.updatedAt).toBe(new Date(1000).toISOString());
  });

  it('starts no second cycle within 7 days, and one after (M)', async () => {
    addPeople(3);
    await runPrivacy(NOW, never);
    expect(m.report).toHaveBeenCalledTimes(1);
    expect(await runPrivacy(NOW + CYCLE_PERIOD_MS - 1, never)).toMatchObject({ state: 'not_due' });
    expect(m.report).toHaveBeenCalledTimes(1);
    expect(await runPrivacy(NOW + CYCLE_PERIOD_MS, never)).toMatchObject({ state: 'finished' });
    expect(m.report).toHaveBeenCalledTimes(2);
  });

  it('stops at the budget and carries on from its cursor in the next sweep', async () => {
    const ids = addPeople(200);
    let calls = 0;
    const budget = () => calls >= 1;
    m.report.mockImplementation(() => {
      calls += 1;
      return Promise.resolve([]);
    });
    expect(await runPrivacy(NOW, budget)).toMatchObject({ state: 'reported', calls: 1 });
    expect(await runPrivacy(NOW + 3_600_000, never)).toMatchObject({
      state: 'finished',
      calls: 2,
      reported: 110,
    });
    const sent = m.report.mock.calls.flatMap((c) =>
      (c[0] as { accountId: string }[]).map((a) => a.accountId),
    );
    expect(sent).toEqual(ids);
  });

  it('skips unknown and the app account, and never asks with an empty list', async () => {
    db.run(
      "INSERT INTO directory (account_id, source, created_at_ms) VALUES ('unknown', 'csv', 1)",
    );
    db.run(
      "INSERT INTO directory (account_id, source, created_at_ms) VALUES ('app-account', 'csv', 1)",
    );
    expect(await runPrivacy(NOW, never)).toMatchObject({ state: 'finished', calls: 0 });
    expect(m.report).not.toHaveBeenCalled();
  });

  it('includes the demo people and seat from KVS', async () => {
    m.kvs.set('demo:people', { olivia: 'demo-olivia', max: 'demo-max' });
    m.kvs.set('demo:seat', 'demo-seat');
    await runPrivacy(NOW, never);
    const sent = (m.report.mock.calls[0]?.[0] as { accountId: string; updatedAt: string }[]) ?? [];
    expect(sent.map((a) => a.accountId)).toEqual(['demo-max', 'demo-olivia', 'demo-seat']);
    expect(sent[0]?.updatedAt).toBe('2020-01-01T00:00:00.000Z');
  });
});

describe('answers', () => {
  it('erases a closed account, records an updated one, and logs counts only', async () => {
    addPeople(2, 'p');
    m.kvs.set('demo:people', { olivia: 'p0000' });
    m.report.mockResolvedValue([
      { accountId: 'p0000', status: 'closed' },
      { accountId: 'p0001', status: 'updated' },
    ]);
    const run = await runPrivacy(NOW, never);
    expect(run).toMatchObject({ closed: 1, updated: 1, erased: 1 });
    expect(
      db.row<{ n: number }>("SELECT COUNT(*) AS n FROM directory WHERE account_id = 'p0000'").n,
    ).toBe(0);
    expect(
      db.row<{ n: number }>("SELECT COUNT(*) AS n FROM directory WHERE account_id = 'p0001'").n,
    ).toBe(1);
    expect(
      db.row<{ refreshed_at_ms: number }>(
        "SELECT refreshed_at_ms FROM privacy_refreshed WHERE account_id = 'p0001'",
      ),
    ).toEqual({ refreshed_at_ms: NOW });
    expect(m.kvs.get('demo:people')).toEqual({});
    expect(m.kvs.get('privacy:erasing')).toBeUndefined();
    const types = m.writeLedger.mock.calls.map((c) => (c[0] as { eventType: string }).eventType);
    expect(types).toEqual(['privacy.reported', 'privacy.erased']);
    const text = JSON.stringify([
      m.writeLedger.mock.calls,
      vi.mocked(console.log).mock.calls,
      vi.mocked(console.warn).mock.calls,
    ]);
    expect(text).not.toContain('p0000');
    expect(text).not.toContain('p0001');
  });

  it('an "updated" answer never erases (M)', async () => {
    addPeople(1, 'u');
    m.report.mockResolvedValue([{ accountId: 'u0000', status: 'updated' }]);
    await runPrivacy(NOW, never);
    expect(db.row<{ n: number }>('SELECT COUNT(*) AS n FROM directory').n).toBe(1);
  });

  it('dates the next report from the refresh', async () => {
    addPeople(1, 'u');
    m.report.mockResolvedValueOnce([{ accountId: 'u0000', status: 'updated' }]);
    await runPrivacy(NOW, never);
    await runPrivacy(NOW + CYCLE_PERIOD_MS, never);
    const second = m.report.mock.calls[1]?.[0] as { updatedAt: string }[];
    expect(second[0]?.updatedAt).toBe(new Date(NOW).toISOString());
  });

  it('finishes an erasure a crash left, before reporting anything', async () => {
    addPeople(2, 'c');
    m.kvs.set('privacy:erasing', ['c0000']);
    const run = await runPrivacy(NOW, never);
    expect(run.erased).toBe(1);
    const sent = (m.report.mock.calls[0]?.[0] as { accountId: string }[]).map((a) => a.accountId);
    expect(sent).toEqual(['c0001']);
    expect(m.kvs.get('privacy:erasing')).toBeUndefined();
  });

  it('keeps the erasing list when the ledger write fails, so the next sweep finishes it', async () => {
    addPeople(1, 'c');
    m.report.mockResolvedValue([{ accountId: 'c0000', status: 'closed' }]);
    m.writeLedger.mockImplementation((e: { eventType: string }) =>
      e.eventType === 'privacy.erased'
        ? Promise.reject(new Error('ledger down'))
        : Promise.resolve(null),
    );
    await expect(runPrivacy(NOW, never)).rejects.toThrow('ledger down');
    expect(m.kvs.get('privacy:erasing')).toEqual(['c0000']);
  });
});

describe('refusals', () => {
  it('a 429 waits for Retry-After and resumes the same batch', async () => {
    const ids = addPeople(3);
    m.report.mockRejectedValueOnce(refusal(429, '120'));
    expect(await runPrivacy(NOW, never)).toMatchObject({ state: 'rate_limited', reported: 0 });
    expect(await runPrivacy(NOW + 119_000, never)).toMatchObject({ state: 'waiting' });
    expect(m.report).toHaveBeenCalledTimes(1);
    expect(await runPrivacy(NOW + 120_000, never)).toMatchObject({
      state: 'finished',
      reported: 3,
    });
    expect(
      (m.report.mock.calls[1]?.[0] as { accountId: string }[]).map((a) => a.accountId),
    ).toEqual(ids);
  });

  it('a 401 or 403 marks consent missing and waits a day', async () => {
    addPeople(1);
    m.report.mockRejectedValueOnce(refusal(403));
    expect(await runPrivacy(NOW, never)).toMatchObject({ state: 'consent_missing' });
    expect(m.kvs.get('privacy:cycle')).toMatchObject({
      state: 'consent_missing',
      waitUntilMs: NOW + 86_400_000,
    });
  });

  it('waits for the upgrade (v012) before anything', async () => {
    m.isMigrationPending.mockResolvedValue(true);
    expect(await runPrivacy(NOW, never)).toMatchObject({ state: 'upgrade_pending' });
    expect(m.report).not.toHaveBeenCalled();
  });
});
