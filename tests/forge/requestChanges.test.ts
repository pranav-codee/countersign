// D81, D82 (audit C1, C2, C32), end to end: the real job consumer, change handlers, assessment,
// SQL and gate over one in-memory database. Jira, KVS and the queues are the only fakes.
// Mutation-checked.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AsyncEvent } from '@forge/events';
import { defaultPolicy, type Policy } from '../../src/core/policy';
import type { GateEvent, RequestJob } from '../../src/forge/queues';

const m = vi.hoisted(() => ({
  exec: vi.fn(),
  query: vi.fn(),
  getPolicy: vi.fn(),
  getRequestInfo: vi.fn(),
  searchOpenRequests: vi.fn(),
  gatePush: vi.fn(),
  onConfirmationReporterChanged: vi.fn(),
  reconcileQuietly: vi.fn(),
  putGateSeen: vi.fn(),
  putSweepPart: vi.fn(),
}));

vi.mock('@forge/sql', () => {
  const migrationRunner = { enqueue: () => migrationRunner };
  return { sql: {}, migrationRunner };
});
vi.mock('../../src/forge/sql/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/forge/sql/db')>()),
  exec: m.exec,
  query: m.query,
}));
vi.mock('../../src/forge/jira', () => ({
  DONE_SEARCH_BATCH: 50,
  getRequestInfo: m.getRequestInfo,
  searchOpenRequests: m.searchOpenRequests,
  searchDoneIssues: () => Promise.resolve([]),
  getRequestTypeFieldId: () => Promise.resolve('customfield_10010'),
  getStatusName: () => Promise.resolve(null),
  getIssueFacts: () =>
    Promise.resolve({
      projectId: '100',
      reporterId: 'olivia',
      creatorId: 'olivia',
      createdAtMs: 1,
      summary: '',
      description: '',
    }),
  isNotFound: () => false,
}));
vi.mock('../../src/forge/kvs/store', () => ({
  getPolicy: m.getPolicy,
  putLedgerHead: vi.fn(),
  getSweepCursor: () => Promise.resolve(null),
  putSweepCursor: vi.fn(),
  getBackfillState: () => Promise.resolve(null),
  setIfAbsent: () => Promise.resolve(true),
  getKey: () => Promise.resolve(null),
  putGateSeen: m.putGateSeen,
  putSweepPart: m.putSweepPart,
}));
vi.mock('../../src/forge/queues', () => ({
  gateEventsQueue: { push: m.gatePush },
  requestsQueue: { push: vi.fn() },
  backfillQueue: { push: vi.fn() },
  sweepQueue: { push: vi.fn() },
}));
vi.mock('../../src/forge/ownerCheck', () => ({
  onConfirmationReporterChanged: m.onConfirmationReporterChanged,
}));
vi.mock('../../src/forge/reconcile', () => ({ reconcileQuietly: m.reconcileQuietly }));
vi.mock('../../src/forge/directory', () => ({
  resumeStalledImport: vi.fn(),
  completePendingRemoval: vi.fn(),
}));
vi.mock('../../src/forge/lockdown', () => ({ lockdownOn: () => Promise.resolve(false) }));
vi.mock('../../src/forge/radar', () => ({
  endExpiredLockdown: vi.fn(),
  raiseOpenChecks: vi.fn(),
  enqueueRadar: vi.fn(),
}));
vi.mock('../../src/forge/metrics', () => ({ runRollup: () => Promise.resolve({ ran: false }) }));
vi.mock('../../src/forge/privacy', () => ({
  runPrivacy: () => Promise.resolve({ state: 'not_due', reported: 0, erased: 0 }),
}));
vi.mock('../../src/forge/retention', () => ({
  runRetention: () => Promise.resolve({ state: 'off', batches: 0, counts: { checks: 0 } }),
}));

const { runGateEvent, runRequestJob, runSweep } = await import('../../src/forge/events');
const { finishedGate, verifiedGate } = await import('../../src/forge/validators');
const records = await import('../../src/forge/sql/records');
const { testDb } = await import('./sqlite');

const HOUR = 3_600_000;
const RESET = '10';
const BANK = '11';
const MFA = '12';
const HARMLESS = '20';
let db: ReturnType<typeof testDb>;
/** What Jira says about the request right now. */
let jira: { requestTypeId: string; reporterId: string | null; serviceDeskId: string };
let mode: Policy['mode'];

const policy = (): Policy => {
  const type = (requestTypeId: string, category: Policy['mappings'][string]['category']) => ({
    requestTypeId,
    serviceDeskId: '1',
    projectId: '100',
    category,
  });
  return {
    ...defaultPolicy(),
    mode,
    mappings: {
      [RESET]: type(RESET, 'authentication_reset'),
      [MFA]: type(MFA, 'authentication_reset'),
      [BANK]: type(BANK, 'money_movement'),
    },
  };
};

/** SQLite's words for a missing column or a duplicate key, in MySQL's. */
const mysql = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    const words = text
      .replace(/no such column: (\S+)/, "Unknown column '$1'")
      .replace(/no such table: (\S+)/, "Table '$1' doesn't exist")
      .replace('UNIQUE constraint failed', 'Duplicate entry');
    throw new Error(words, { cause: error });
  }
};

function addRequest(status: 'open' | 'verified', factorStatus: string, passedAtMs = Date.now()) {
  db.run(
    `INSERT INTO classifications (issue_id, issue_key, mapped, classified_at_ms, project_id, request_type_id, category, source)
     VALUES ('1001', 'ITH-1', 1, 1, '100', ?, 'authentication_reset', 'trigger')`,
    RESET,
  );
  db.run(
    `INSERT INTO checks (id, status, score, tier, updated_at_ms, issue_id, issue_key, created_at_ms, project_id, subject_account_id, request_type_id, category)
     VALUES ('c1', ?, 0, 'low', 1, '1001', 'ITH-1', 1, '100', 'olivia', ?, 'authentication_reset')`,
    status,
    RESET,
  );
  db.run(
    `INSERT INTO factors (id, check_id, type, status, finished_at_ms) VALUES ('f1', 'c1', 'owner_check', ?, ?)`,
    factorStatus,
    factorStatus === 'passed' ? passedAtMs : null,
  );
}

const args = {
  issue: { id: '1001', key: 'ITH-1' },
  transition: { from: { id: '1' }, to: { id: '5' } },
  user: { accountId: 'agent-1' },
};
const resolve = () => verifiedGate(args);

let changelog = 700;
const job = (over: Partial<RequestJob>): RequestJob => ({
  issueId: '1001',
  issueKey: 'ITH-1',
  kind: 'updated',
  reporterAtCreation: null,
  changed: [],
  actorAccountId: 'agent-1',
  changelogId: String((changelog += 1)),
  reporterTo: null,
  ...over,
});
const run = (body: RequestJob) =>
  runRequestJob({ body, jobId: `j${changelog}` } as unknown as Parameters<typeof runRequestJob>[0]);
/** Jira's value changes, and the event's job runs. */
const changeReporter = (to: string | null) => {
  jira.reporterId = to;
  return run(job({ changed: ['reporter'], reporterTo: to }));
};
const changeType = (to: string) => {
  jira.requestTypeId = to;
  return run(job({ changed: ['request_type'] }));
};
const sweep = () =>
  runSweep({ body: { reason: 'hourly' }, jobId: 's1' } as unknown as Parameters<
    typeof runSweep
  >[0]);
const deliver = (body: GateEvent) => runGateEvent({ body } as unknown as AsyncEvent<never>);

interface Entry {
  event_type: string;
  actor_account_id: string | null;
  data: Record<string, unknown>;
}
const entries = async (type: string): Promise<Entry[]> =>
  (
    await db.query<Omit<Entry, 'data'> & { data: string }>(
      'SELECT event_type, actor_account_id, data FROM ledger WHERE event_type = ? ORDER BY seq',
      type,
    )
  ).map((e) => ({ ...e, data: JSON.parse(e.data) as Record<string, unknown> }));
const checkRow = () =>
  db.row<{
    request_type_id: string;
    category: string;
    reporter_changed_at_ms: number | null;
    type_changed_at_ms: number | null;
  }>('SELECT * FROM checks');
type Exec = (sql: string, ...p: never[]) => Promise<number>;

beforeEach(() => {
  vi.clearAllMocks();
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
  mode = 'enforce';
  jira = { requestTypeId: RESET, reporterId: 'olivia', serviceDeskId: '1' };
  db = testDb();
  m.exec.mockImplementation((sql: string, ...p: never[]) => mysql(async () => db.exec(sql, ...p)));
  m.query.mockImplementation((sql: string, ...p: never[]) =>
    mysql(async () => db.query(sql, ...p)),
  );
  m.getPolicy.mockImplementation(() => Promise.resolve(policy()));
  m.getRequestInfo.mockImplementation(() => Promise.resolve({ ...jira }));
  m.searchOpenRequests.mockImplementation(() =>
    Promise.resolve({
      issues: [
        {
          issueId: '1001',
          issueKey: 'ITH-1',
          projectId: '100',
          requestTypeId: jira.requestTypeId,
          reporterId: jira.reporterId,
        },
      ],
      nextPageToken: null,
    }),
  );
  m.onConfirmationReporterChanged.mockResolvedValue(false);
  m.gatePush.mockResolvedValue(undefined);
});

describe('C1: a proof has a lifetime, and every pass is recorded', () => {
  it('a check verified 90 days ago no longer passes (P1)', async () => {
    addRequest('verified', 'passed', Date.now() - 90 * 24 * HOUR);
    expect((await resolve()).errorMessage).toContain('more than 72 hours ago');
  });

  it('the newest passed factor counts', async () => {
    addRequest('verified', 'passed', Date.now() - 90 * 24 * HOUR);
    db.run(
      `INSERT INTO factors (id, check_id, type, status, finished_at_ms) VALUES ('f2', 'c1', 'callback', 'passed', ?)`,
      Date.now(),
    );
    expect((await resolve()).result).toBe(true);
  });

  it('a factor that did not pass never extends it', async () => {
    addRequest('verified', 'passed', Date.now() - 90 * 24 * HOUR);
    db.run(
      `INSERT INTO factors (id, check_id, type, status, finished_at_ms) VALUES ('f2', 'c1', 'callback', 'void', ?)`,
      Date.now(),
    );
    expect((await resolve()).result).toBe(false);
  });

  it('two passes of one check leave two entries with the time of each', async () => {
    addRequest('verified', 'passed');
    for (let i = 0; i < 2; i += 1) {
      expect((await resolve()).result).toBe(true);
      await deliver(m.gatePush.mock.calls.at(-1)?.[0].body as GateEvent);
    }
    const passes = await entries('gate.passed');
    expect(passes).toHaveLength(2);
    expect(passes[0]?.data).toMatchObject({ gate: 'verified', gateAtMs: expect.any(Number) });
    // C10: the setup page then knows this type has a gate.
    expect(m.putGateSeen).toHaveBeenCalledWith(RESET, expect.any(Number));
  });

  it('a pass of Cancel never counts as the gate being seen (C10)', async () => {
    addRequest('verified', 'passed');
    await finishedGate(args);
    await deliver(m.gatePush.mock.calls[0]?.[0].body as GateEvent);
    expect(await entries('gate.passed')).toHaveLength(1);
    expect(m.putGateSeen).not.toHaveBeenCalled();
  });
});

describe('C2: the reporter must be the verified person', () => {
  it('a changed reporter blocks, is recorded by ref, and changing it back unblocks (P2)', async () => {
    addRequest('verified', 'passed');
    await changeReporter('victor');
    const r = await resolve();
    expect(r.result).toBe(false);
    expect(r.errorMessage).toContain('the reporter of ITH-1 changed');

    await changeReporter('olivia');
    expect((await resolve()).result).toBe(true);

    const changes = await entries('request.reporter_changed');
    expect(changes.map((e) => e.data.restored)).toEqual([false, true]);
    expect(JSON.stringify(changes)).not.toMatch(/victor|olivia|agent-1/);
  });

  it('a change while the check is open blocks it once verified', async () => {
    addRequest('open', 'awaiting_owner');
    await changeReporter('victor');
    db.run("UPDATE checks SET status = 'verified'");
    db.run("UPDATE factors SET status = 'passed', finished_at_ms = ?", Date.now());
    expect((await resolve()).result).toBe(false);
  });

  it('a removed reporter blocks too', async () => {
    addRequest('verified', 'passed');
    await changeReporter(null);
    expect((await resolve()).result).toBe(false);
  });

  it('jobs that arrive out of order end on what Jira says now', async () => {
    addRequest('verified', 'passed');
    // Olivia -> Victor -> Olivia, but the second job runs first. Both read Olivia.
    const toVictor = job({ changed: ['reporter'], reporterTo: 'victor' });
    await run(job({ changed: ['reporter'], reporterTo: 'olivia' }));
    await run(toVictor);
    expect((await resolve()).result).toBe(true);
    expect(await entries('request.reporter_changed')).toHaveLength(2);
    // And the other way round: Jira says Victor, whatever the late job carries.
    jira.reporterId = 'victor';
    await run(job({ changed: ['reporter'], reporterTo: 'olivia' }));
    expect((await resolve()).result).toBe(false);
  });

  it('an older job never clears the mark of a newer change', async () => {
    addRequest('verified', 'passed');
    await changeReporter('victor');
    jira.reporterId = 'olivia';
    // While this job reads Olivia from Jira, the reporter changes again and that job marks it.
    m.getRequestInfo.mockImplementationOnce(async () => {
      const read = { ...jira };
      await records.markRequestChanged('c1', 'reporter', Date.now() + 5);
      return read;
    });
    await run(job({ changed: ['reporter'], reporterTo: 'olivia' }));
    expect((await resolve()).result).toBe(false);
  });

  it('blocks even if the ledger write fails, and the retry records it once', async () => {
    addRequest('verified', 'passed');
    jira.reporterId = 'victor';
    const change = job({ changed: ['reporter'], reporterTo: 'victor' });
    const exec = m.exec.getMockImplementation() as Exec;
    m.exec.mockImplementation((sql: string, ...p: never[]) =>
      /INTO ledger/.test(sql) ? Promise.reject(new Error('sql down')) : exec(sql, ...p),
    );
    await expect(run(change)).rejects.toThrow();
    expect((await resolve()).result).toBe(false);
    m.exec.mockImplementation(exec);
    await run(change);
    await run(change);
    expect(await entries('request.reporter_changed')).toHaveLength(1);
  });

  it('an assessment that fails never holds back the block', async () => {
    addRequest('verified', 'passed');
    jira.reporterId = 'victor';
    m.getPolicy.mockRejectedValueOnce(new Error('kvs down'));
    await expect(run(job({ changed: ['reporter'], reporterTo: 'victor' }))).rejects.toThrow();
    expect((await resolve()).result).toBe(false);
    expect(await entries('request.reporter_changed')).toHaveLength(1);
  });

  it('still blocks when no type is mapped any more', async () => {
    addRequest('verified', 'passed');
    m.getPolicy.mockResolvedValue({ ...defaultPolicy(), mode: 'enforce' });
    await changeReporter('victor');
    expect((await resolve()).result).toBe(false);
  });

  it('a sensitive request without a check gets the entry alone; a harmless one gets none', async () => {
    db.run(
      `INSERT INTO classifications (issue_id, issue_key, mapped, request_type_id, category, source, purged_at_ms)
       VALUES ('1001', 'ITH-1', 1, ?, 'authentication_reset', 'trigger', 5)`,
      RESET,
    );
    await changeReporter('victor');
    expect(await entries('request.reporter_changed')).toHaveLength(1);
    db.run('UPDATE classifications SET mapped = 0, request_type_id = ?', HARMLESS);
    jira.requestTypeId = HARMLESS;
    await changeReporter('sam');
    expect(await entries('request.reporter_changed')).toHaveLength(1);
  });

  it('the sweep catches a lost event, both ways, once', async () => {
    addRequest('verified', 'passed');
    jira.reporterId = 'victor';
    await sweep();
    await sweep();
    expect((await resolve()).result).toBe(false);
    expect(await entries('request.reporter_changed')).toHaveLength(1);
    jira.reporterId = 'olivia';
    await sweep();
    expect((await resolve()).result).toBe(true);
    expect(await entries('request.reporter_changed')).toHaveLength(2);
  });

  it('the sweep never unblocks on a stale search result', async () => {
    addRequest('verified', 'passed');
    await changeReporter('victor');
    m.searchOpenRequests.mockResolvedValue({
      issues: [
        {
          issueId: '1001',
          issueKey: 'ITH-1',
          projectId: '100',
          requestTypeId: RESET,
          reporterId: 'olivia',
        },
      ],
      nextPageToken: null,
    });
    await sweep();
    expect((await resolve()).result).toBe(false);
    expect(await entries('request.reporter_changed')).toHaveLength(1);
  });
});

describe('C32: what was agreed to must be what is completed', () => {
  it('a verified password reset turned into a bank change is blocked until changed back (P29)', async () => {
    addRequest('verified', 'passed');
    await changeType(BANK);
    const r = await resolve();
    expect(r.result).toBe(false);
    expect(r.errorMessage).toContain('the request type of ITH-1 changed');
    expect((await entries('request_type.changed'))[0]?.data).toMatchObject({
      from: RESET,
      to: BANK,
      fromCategory: 'authentication_reset',
      toCategory: 'money_movement',
      alreadyAnswered: true,
    });
    // The check still says what was agreed to.
    expect(checkRow()).toMatchObject({ request_type_id: RESET, category: 'authentication_reset' });

    await changeType(RESET);
    expect((await resolve()).result).toBe(true);
    expect((await entries('request_type.changed'))[1]?.data).toMatchObject({ restored: true });
  });

  it('two types in one category are still two types', async () => {
    addRequest('verified', 'passed');
    await changeType(MFA);
    expect((await resolve()).result).toBe(false);
  });

  it('through a harmless type and on to another sensitive one is blocked as well', async () => {
    addRequest('verified', 'passed');
    await changeType(HARMLESS);
    await changeType(BANK);
    expect((await resolve()).result).toBe(false);
  });

  it('before anyone answers: the question is voided and the check moves to the new type', async () => {
    addRequest('open', 'code_issued');
    await changeType(BANK);
    expect(checkRow()).toMatchObject({
      request_type_id: BANK,
      category: 'money_movement',
      type_changed_at_ms: null,
    });
    expect(db.row<{ status: string }>('SELECT status FROM factors').status).toBe('void');
    expect(await entries('factor.voided')).toHaveLength(1);
    expect(m.reconcileQuietly).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ closeConfirmations: true }),
    );
  });

  it('the same category keeps a waiting question: its wording is still right', async () => {
    addRequest('open', 'awaiting_owner');
    await changeType(MFA);
    expect(checkRow()).toMatchObject({ request_type_id: MFA, type_changed_at_ms: null });
    expect(db.row<{ status: string }>('SELECT status FROM factors').status).toBe('awaiting_owner');
  });

  it('one of two factors answered: the check stays as agreed, and nothing is voided', async () => {
    addRequest('open', 'passed');
    db.run(
      "INSERT INTO factors (id, check_id, type, status) VALUES ('f2', 'c1', 'manager_approval', 'awaiting_approver')",
    );
    await changeType(BANK);
    expect(checkRow()).toMatchObject({ request_type_id: RESET, category: 'authentication_reset' });
    expect(checkRow().type_changed_at_ms).not.toBeNull();
    expect(await entries('factor.voided')).toHaveLength(0);
    // Changed back, it goes on where it was.
    await changeType(RESET);
    expect(checkRow().type_changed_at_ms).toBeNull();
  });

  it('an answer that arrives during the change keeps it blocked', async () => {
    addRequest('open', 'code_issued');
    const exec = m.exec.getMockImplementation() as Exec;
    // The code is entered after the handler read the factors and before it voids them.
    m.exec.mockImplementation((sql: string, ...p: never[]) => {
      if (/INTO ledger/.test(sql)) {
        db.run("UPDATE factors SET status = 'passed', finished_at_ms = ?", Date.now());
        db.run("UPDATE checks SET status = 'verified'");
      }
      return exec(sql, ...p);
    });
    await changeType(BANK);
    expect(checkRow()).toMatchObject({ category: 'authentication_reset' });
    expect((await resolve()).result).toBe(false);
  });

  it('an answer that arrives while the check still says open keeps it blocked', async () => {
    addRequest('open', 'code_issued');
    const exec = m.exec.getMockImplementation() as Exec;
    // The factor has passed; the check's own status follows a moment later.
    m.exec.mockImplementation((sql: string, ...p: never[]) => {
      if (/INTO ledger/.test(sql)) {
        db.run("UPDATE factors SET status = 'passed', finished_at_ms = ?", Date.now());
      }
      return exec(sql, ...p);
    });
    await changeType(BANK);
    db.run("UPDATE checks SET status = 'verified'");
    expect((await resolve()).result).toBe(false);
  });

  it('is blocked from its first write: a failure after it never leaves it open', async () => {
    addRequest('verified', 'passed');
    const exec = m.exec.getMockImplementation() as Exec;
    m.exec.mockImplementation((sql: string, ...p: never[]) =>
      /INTO ledger/.test(sql) ? Promise.reject(new Error('sql down')) : exec(sql, ...p),
    );
    await expect(changeType(BANK)).rejects.toThrow();
    expect((await resolve()).result).toBe(false);
  });

  it('a retried job records the change once', async () => {
    addRequest('verified', 'passed');
    jira.requestTypeId = BANK;
    const change = job({ changed: ['request_type'] });
    await run(change);
    await run(change);
    expect(await entries('request_type.changed')).toHaveLength(1);
    expect((await resolve()).result).toBe(false);
  });

  it('the sweep catches a lost change', async () => {
    addRequest('verified', 'passed');
    jira.requestTypeId = BANK;
    await sweep();
    expect((await resolve()).result).toBe(false);
    await sweep();
    expect(await entries('request_type.changed')).toHaveLength(1);
  });

  it('both changes at once each keep their own mark', async () => {
    addRequest('verified', 'passed');
    jira = { ...jira, requestTypeId: BANK, reporterId: 'victor' };
    await run(job({ changed: ['reporter', 'request_type'], reporterTo: 'victor' }));
    await changeReporter('olivia');
    expect((await resolve()).errorMessage).toContain('the request type of');
    await changeType(RESET);
    expect((await resolve()).result).toBe(true);
  });
});

describe('before migration v011 has run', () => {
  beforeEach(() => {
    db.run('ALTER TABLE checks DROP COLUMN reporter_changed_at_ms');
    db.run('ALTER TABLE checks DROP COLUMN type_changed_at_ms');
  });

  it('a verified request is blocked and points at Run upgrade now; Cancel works', async () => {
    addRequest('verified', 'passed');
    expect((await resolve()).errorMessage).toContain('Run upgrade now');
    expect((await finishedGate(args)).result).toBe(true);
  });

  it('an open check keeps its own message', async () => {
    addRequest('open', 'awaiting_owner');
    const r = await resolve();
    expect(r.result).toBe(false);
    expect(r.errorMessage).not.toContain('Run upgrade now');
  });

  it('reporter and type jobs fail, so the queue retries them after the upgrade', async () => {
    addRequest('verified', 'passed');
    await expect(changeReporter('victor')).rejects.toThrow(/Unknown column/);
    await expect(changeType(BANK)).rejects.toThrow(/Unknown column/);
  });
});

describe('C8: one failing part of the sweep cannot stop the rest', () => {
  it('a project that cannot be searched costs only itself', async () => {
    addRequest('verified', 'passed');
    jira.reporterId = 'victor';
    const two = policy();
    // The broken project comes first.
    two.mappings = {
      '1': { requestTypeId: '1', serviceDeskId: '2', projectId: '050', category: 'money_movement' },
      ...two.mappings,
    };
    m.getPolicy.mockResolvedValue(two);
    const search = m.searchOpenRequests.getMockImplementation() as (
      ...a: unknown[]
    ) => Promise<unknown>;
    m.searchOpenRequests.mockImplementation((...a: unknown[]) =>
      JSON.stringify(a).includes('050') ? Promise.reject(new Error('HTTP 400')) : search(...a),
    );
    await sweep();
    expect((await resolve()).result).toBe(false);
    const parts = Object.fromEntries(
      m.putSweepPart.mock.calls.map((c) => [c[0] as string, (c[1] as { failed: boolean }).failed]),
    );
    expect(parts.open_requests).toBe(true);
    expect(parts).toMatchObject({ bypasses: false, reconcile: false, retention: false });
  });
});
