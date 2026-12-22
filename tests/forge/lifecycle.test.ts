// D54: the truncated-status repair runs after the migration runner, as ordinary SQL. Its failure
// is logged and never throws, never re-runs the migrations and never blocks what follows.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  run: vi.fn(),
  list: vi.fn(),
  voidTruncatedApprovals: vi.fn(),
  queueBaselineIfNeeded: vi.fn(),
  getPolicy: vi.fn(),
  readLedgerHead: vi.fn(),
  writeLedger: vi.fn(),
}));

vi.mock('../../src/forge/sql/migrations', () => ({
  migrations: { run: m.run, list: m.list },
}));
vi.mock('../../src/forge/sql/records', () => ({
  voidTruncatedApprovals: m.voidTruncatedApprovals,
}));
vi.mock('../../src/forge/directory', () => ({ queueBaselineIfNeeded: m.queueBaselineIfNeeded }));
vi.mock('../../src/forge/events', () => ({
  resumeStaleBackfill: vi.fn(),
  startBackfill: vi.fn(),
}));
vi.mock('../../src/forge/sql/ledger', () => ({
  readLedgerHead: m.readLedgerHead,
  writeLedger: m.writeLedger,
}));
vi.mock('../../src/forge/kvs/store', () => ({
  getBackfillState: vi.fn(),
  getPolicy: m.getPolicy,
}));
vi.mock('../../src/forge/queues', () => ({ migrationsQueue: { push: vi.fn() } }));
vi.mock('../../src/forge/sql/db', () => ({ describeError: (e: unknown) => String(e) }));

const { runMigrations } = await import('../../src/forge/lifecycle');

const EVENT = { jobId: 'job-1' } as Parameters<typeof runMigrations>[0];
let logs: string[];

beforeEach(() => {
  vi.clearAllMocks();
  logs = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
  m.run.mockResolvedValue(['v007_factors_status_width']);
  m.list.mockResolvedValue([{ name: 'v007_factors_status_width' }]);
  m.queueBaselineIfNeeded.mockResolvedValue(undefined);
  m.getPolicy.mockResolvedValue({ mappings: {} });
  m.readLedgerHead.mockResolvedValue({ seq: 9, hash: 'h' });
});

describe('the factor status repair after the migrations (D54)', () => {
  it('runs after the runner and logs how many rows it voided', async () => {
    m.voidTruncatedApprovals.mockResolvedValue(1);
    await runMigrations(EVENT);
    expect(m.voidTruncatedApprovals).toHaveBeenCalledTimes(1);
    expect(logs).toContain('Factor status repair rows=1');
    expect(m.run.mock.invocationCallOrder[0]).toBeLessThan(
      m.voidTruncatedApprovals.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("a failed repair only logs: it doesn't throw, re-run the migrations or stop the baseline", async () => {
    m.voidTruncatedApprovals.mockRejectedValue(new Error('SQL_EXECUTION_ERROR'));
    await expect(runMigrations(EVENT)).resolves.toBeUndefined();
    expect(m.run).toHaveBeenCalledTimes(1);
    expect(m.queueBaselineIfNeeded).toHaveBeenCalledTimes(1);
    expect(logs).toContain('Factor status repair failed: Error: SQL_EXECUTION_ERROR');
    expect(logs.some((l) => l.startsWith('Migration attempt failed'))).toBe(false);
  });

  it('is not run when the migrations themselves fail', async () => {
    vi.useFakeTimers();
    m.run.mockRejectedValue(new Error('DDL rate limit'));
    const done = runMigrations(EVENT).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(181_000);
    expect(await done).toBeInstanceOf(Error);
    expect(m.voidTruncatedApprovals).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('a fresh install and the schema request limit (audit C38)', () => {
  it('keeps trying into the third minute, and finishes in the same run', async () => {
    vi.useFakeTimers();
    const start = Date.now();
    m.run.mockImplementation(() =>
      Date.now() - start < 125_000
        ? Promise.reject(new Error('DDL rate limit'))
        : Promise.resolve(['v010']),
    );
    const done = runMigrations(EVENT);
    await vi.advanceTimersByTimeAsync(140_000);
    await expect(done).resolves.toBeUndefined();
    expect(m.queueBaselineIfNeeded).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe('where a ledger begins (D85, audit C34)', () => {
  it('a new ledger starts with ledger.started, before anything else is written', async () => {
    m.readLedgerHead.mockResolvedValue(null);
    const order: string[] = [];
    m.writeLedger.mockImplementation((e: { eventType: string }) => {
      order.push(e.eventType);
      return Promise.resolve(null);
    });
    m.queueBaselineIfNeeded.mockImplementation(() => {
      order.push('baseline');
      return Promise.resolve();
    });
    await runMigrations(EVENT);
    expect(order).toEqual(['ledger.started', 'baseline']);
    expect(m.writeLedger.mock.calls[0]?.[0]).toMatchObject({ eventId: 'ledger.started' });
  });

  it('a ledger that has entries is left alone', async () => {
    await runMigrations(EVENT);
    expect(m.writeLedger).not.toHaveBeenCalled();
  });

  it('a failure is logged and the rest still runs', async () => {
    m.readLedgerHead.mockRejectedValue(new Error('sql down'));
    await runMigrations(EVENT);
    expect(m.queueBaselineIfNeeded).toHaveBeenCalledOnce();
    expect(logs.join(' | ')).toContain('sql down');
  });
});
