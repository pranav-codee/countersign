// D86 to D91 end to end (docs/BREAKGLASS-PLAN.md): the real ask, approval, gate, consumer, sweep,
// request-change and portal code over one in-memory database. Jira, KVS and the queues are the
// only fakes. The races are made by running the other side's step just before a given statement.
// Mutation-checked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultPolicy, type Policy } from '../../src/core/policy';
import type { GateEvent, RequestJob } from '../../src/forge/queues';

const m = vi.hoisted(() => {
  class JiraError extends Error {
    constructor(
      what: string,
      readonly status: number,
      readonly body = '',
    ) {
      super(`${what}: ${status}`);
    }
  }
  return {
    JiraError,
    exec: vi.fn(),
    query: vi.fn(),
    kvs: new Map<string, unknown>(),
    gatePush: vi.fn(),
    enqueueImpersonation: vi.fn(),
    isJiraAdmin: vi.fn(),
    canTransitionIssue: vi.fn(),
    getIssueFacts: vi.fn(),
    getRequestInfo: vi.fn(),
    getChangeHistory: vi.fn(),
    searchDoneIssues: vi.fn(),
    internal: vi.fn(),
    toOwner: vi.fn(),
    toSecurity: vi.fn(),
    createIssue: vi.fn(),
    findOwnIssueByLabel: vi.fn(),
  };
});

vi.mock('@forge/sql', () => {
  const migrationRunner = { enqueue: () => migrationRunner };
  return { sql: {}, migrationRunner };
});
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
vi.mock('../../src/forge/jira', () => ({
  JiraError: m.JiraError,
  DONE_SEARCH_BATCH: 50,
  addInternalComment: m.internal,
  addPublicComment: m.toOwner,
  commentOnSecurityIssue: m.toSecurity,
  createIssue: m.createIssue,
  findOwnIssueByLabel: m.findOwnIssueByLabel,
  isJiraAdmin: m.isJiraAdmin,
  canTransitionIssue: m.canTransitionIssue,
  getIssueFacts: m.getIssueFacts,
  getRequestInfo: m.getRequestInfo,
  getChangeHistory: m.getChangeHistory,
  searchDoneIssues: m.searchDoneIssues,
  isDoneStatusId: (id: string) => Promise.resolve(id === '5' || id === '6'),
  searchOpenRequests: () => Promise.resolve({ issues: [], nextPageToken: null }),
  getRequestTypeFieldId: () => Promise.resolve('customfield_10010'),
  getStatusName: () => Promise.resolve(null),
  closeConfirmationRequest: () => Promise.resolve({ ok: true }),
  noteReason: () => Promise.resolve(''),
  isNotFound: () => false,
}));
vi.mock('../../src/forge/kvs/store', () => ({
  getPolicy: () => Promise.resolve(policy()),
  putLedgerHead: vi.fn(),
  getSweepCursor: () => Promise.resolve(null),
  putSweepCursor: vi.fn(),
  getBackfillState: () => Promise.resolve(null),
  setIfAbsent: () => Promise.resolve(true),
  getKey: () => Promise.resolve(null),
  putGateSeen: vi.fn(),
  putSweepPart: vi.fn(),
}));
vi.mock('../../src/forge/queues', () => ({
  gateEventsQueue: { push: m.gatePush },
  requestsQueue: { push: vi.fn() },
  backfillQueue: { push: vi.fn() },
  sweepQueue: { push: vi.fn() },
}));
vi.mock('../../src/forge/impersonation', () => ({
  enqueueImpersonation: m.enqueueImpersonation,
  repairImpersonations: () => Promise.resolve(0),
}));
vi.mock('../../src/forge/secrets', () => ({
  MISSING_KEY_MESSAGE: 'missing key',
  MissingCodeKeyError: class extends Error {},
  isCodeKeyPresent: () => true,
  getInstallKey: () => Buffer.alloc(32, 7),
}));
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

const ov = await import('../../src/forge/override');
const { runGateEvent, runRequestJob, runSweep } = await import('../../src/forge/events');
const { finishedGate, verifiedGate } = await import('../../src/forge/validators');
const { denyAsOwner, getOwnerView, withdrawCheck } = await import('../../src/forge/ownerCheck');
const { eraseAccount } = await import('../../src/forge/sql/privacy');
const { getCheck, listFactors } = await import('../../src/forge/sql/records');
const { beginApproval } = await import('../../src/forge/sql/overrides');
const { putDemoPeople } = await import('../../src/forge/kvs/demo');
const { testDb } = await import('./sqlite');
const { APPROVAL_WINDOW_MS, ASK_WINDOW_MS, ASKING_STALE_MS, DENIED_LOOKBACK_MS } =
  await import('../../src/core/override');

const ISSUE = { id: '1001', key: 'ITH-1' };
const RESET = '10';
const BANK = '11';
const MFA = '12';
const MIN = 60_000;
const START = Date.UTC(2026, 11, 16, 9);
const REASON = 'Boards a flight in an hour and is locked out';
const BOTH_TICKS = { needConfirmed: true, knowsUnverified: true };

let db: ReturnType<typeof testDb>;
let mode: Policy['mode'];
let enabled: boolean;
/** Runs once, just before the first statement that contains this text. */
let before: { text: string; run: () => unknown } | null;
/** What happened, in order: statements on overrides, comments, security, ledger entries. */
let trail: string[];
/** What Jira says about the request right now. */
let jira: { requestTypeId: string; reporterId: string | null };
let logs: string[];
let changelog = 700;

function policy(): Policy {
  const type = (requestTypeId: string, category: Policy['mappings'][string]['category']) => ({
    requestTypeId,
    serviceDeskId: '1',
    projectId: '100',
    category,
  });
  return {
    ...defaultPolicy(),
    mode,
    overrides: { enabled },
    confirmation: { requestTypeId: '30', serviceDeskId: '1', projectId: '100' },
    securityDestination: { projectId: '200', issueTypeId: '1' },
    mappings: {
      [RESET]: type(RESET, 'authentication_reset'),
      [MFA]: type(MFA, 'authentication_reset'),
      [BANK]: type(BANK, 'money_movement'),
    },
  };
}

/** SQLite's words for a missing table, column or duplicate key, in MySQL's. */
async function mysql<T>(sql: string, run: () => Promise<T>): Promise<T> {
  const hook = before;
  if (hook && sql.includes(hook.text)) {
    before = null;
    await hook.run();
  }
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
}

const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);
const down = (what: string) => () => Promise.reject(new Error(`${what} down`));

interface RequestOptions {
  id?: string;
  issueId?: string;
  subject?: string;
  status?: string;
  category?: string;
  type?: string;
  demo?: boolean;
  /** The owner check's status, or null for none. */
  ownerCheck?: string | null;
}

/** An Elevated request from Olivia, whose account owner was asked just now by Ada. */
function addRequest(over: RequestOptions = {}) {
  const at = Date.now();
  const r = {
    id: 'c1',
    issueId: ISSUE.id,
    subject: 'olivia',
    status: 'open',
    category: 'authentication_reset',
    type: RESET,
    demo: false,
    ownerCheck: 'awaiting_owner',
    ...over,
  };
  const key = r.id === 'c1' ? ISSUE.key : `ITH-${r.id}`;
  db.run(
    `INSERT INTO classifications (issue_id, issue_key, mapped, classified_at_ms, project_id, request_type_id, category, source)
     VALUES (?, ?, 1, 1, '100', ?, ?, 'trigger')`,
    r.issueId,
    key,
    r.type,
    r.category,
  );
  db.run(
    `INSERT INTO checks (id, status, score, tier, updated_at_ms, issue_id, issue_key, created_at_ms, project_id, subject_account_id, request_type_id, category, demo)
     VALUES (?, ?, 35, 'elevated', ?, ?, ?, ?, '100', ?, ?, ?, ?)`,
    r.id,
    r.status,
    at,
    r.issueId,
    key,
    at,
    r.subject,
    r.type,
    r.category,
    r.demo,
  );
  db.run(
    `INSERT INTO signals (check_id, signal_key, points, reason) VALUES (?, 'test_signal', 35, 'x')`,
    r.id,
  );
  if (r.ownerCheck === null) return;
  const answered = r.ownerCheck === 'denied' || r.ownerCheck === 'passed';
  db.run(
    `INSERT INTO factors (id, check_id, type, status, subject_account_id, sent_by_account_id, created_at_ms, updated_at_ms, expires_at_ms, slot, confirmation_issue_id, confirmation_issue_key, finished_at_ms)
     VALUES (?, ?, 'owner_check', ?, ?, 'ada', ?, ?, ?, 1, ?, ?, ?)`,
    `f-${r.id}`,
    r.id,
    r.ownerCheck,
    r.subject,
    at,
    at,
    at + 24 * 60 * MIN,
    `9${r.issueId}`,
    `OWN-${r.id}`,
    answered ? at : null,
  );
}

interface Row {
  id: string;
  slot: number | null;
  status: string;
  decided_by_account_id: string | null;
  ends_at_ms: number | null;
  used_event_id: string | null;
  security_issue_key: string | null;
}
const rows = () => db.query<Row>('SELECT * FROM overrides ORDER BY asked_at_ms, rowid');
const latest = async (): Promise<Row> => {
  const row = (await rows()).at(-1);
  if (!row) throw new Error('no override');
  return row;
};
const statusOf = (table: 'checks' | 'factors', id: string) =>
  db.row<{ status: string }>(`SELECT status FROM ${table} WHERE id = ?`, id).status;
const entries = async (type = 'override.') =>
  (
    await db.query<{ event_type: string; data: string }>(
      'SELECT event_type, data FROM ledger WHERE event_type LIKE ? ORDER BY seq',
      `${type}%`,
    )
  ).map((r) => ({ type: r.event_type, data: JSON.parse(r.data) as Record<string, unknown> }));
const types = async (type?: string) => (await entries(type)).map((e) => e.type);
const countOf = async (type: string) => (await types(type)).length;

const ask = (who: string | null = 'ada', reason: unknown = REASON) =>
  ov.askOverride(ISSUE, who, reason);
const approve = async (who: string | null = 'jill', ticks: object = BOTH_TICKS) =>
  ov.approveOverride(ISSUE, who, {
    overrideId: (await latest()).id,
    ...ticks,
  } as Parameters<typeof ov.approveOverride>[2]);

const OK = { ok: true };
const NO = { ok: false };
const OWN_REQUEST = "You can't ask for an override on your own request. Ask another agent.";

/** Asked by Ada, ten minutes after the owner check. */
async function asked() {
  addRequest();
  wait(10 * MIN);
  expect(await ask()).toMatchObject(OK);
  trail = [];
  m.toSecurity.mockClear();
}
/** And approved by Jill. */
async function approved() {
  await asked();
  expect(await approve()).toMatchObject(OK);
  expect((await latest()).status).toBe('approved');
}

const resolve = async (who: string | null = 'ada', to = '5') =>
  verifiedGate({
    issue: ISSUE,
    transition: { from: { id: '3' }, to: { id: to } },
    user: who ? { accountId: who } : undefined,
  });
const passes = async (who?: string | null) => (await resolve(who)).result;

const gateEvent = (body: GateEvent | undefined) =>
  runGateEvent({ body } as unknown as Parameters<typeof runGateEvent>[0]);
/** The gate events waiting in the queue, taken from it. */
function queued(): GateEvent[] {
  const bodies = m.gatePush.mock.calls.map((c) => (c[0] as { body: GateEvent }).body);
  m.gatePush.mockClear();
  return bodies;
}
async function consume(times = 1): Promise<GateEvent[]> {
  const bodies = queued();
  for (const body of bodies) for (let i = 0; i < times; i += 1) await gateEvent(body);
  return bodies;
}
/** Ada completes the request on the override, and the consumer has run. */
async function used() {
  await approved();
  expect(await passes()).toBe(true);
  await consume();
  expect((await latest()).status).toBe('used');
}
const sweep = () => runSweep({ jobId: 'sweep' } as unknown as Parameters<typeof runSweep>[0]);

const change = (changed: RequestJob['changed'], reporterTo: string | null = null) =>
  runRequestJob({
    jobId: `j${changelog}`,
    body: {
      issueId: ISSUE.id,
      issueKey: ISSUE.key,
      kind: 'updated',
      reporterAtCreation: null,
      changed,
      actorAccountId: 'ada',
      changelogId: String((changelog += 1)),
      reporterTo,
    },
  } as unknown as Parameters<typeof runRequestJob>[0]);

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  logs = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
  db = testDb();
  mode = 'enforce';
  enabled = true;
  before = null;
  trail = [];
  m.kvs.clear();
  m.exec.mockImplementation((sql: string, ...p: never[]) =>
    mysql(sql, async () => {
      const n = await db.exec(sql, ...p);
      const status = /UPDATE overrides\s+SET status = '(\w+)'/.exec(sql)?.[1];
      if (sql.includes('INSERT INTO overrides')) trail.push('row:asking');
      else if (status) trail.push(`row:${status}:${n}`);
      if (sql.includes('INTO ledger') && n > 0) trail.push('ledger');
      return n;
    }),
  );
  m.query.mockImplementation((sql: string, ...p: never[]) => mysql(sql, () => db.query(sql, ...p)));
  m.gatePush.mockResolvedValue(undefined);
  m.isJiraAdmin.mockResolvedValue(true);
  m.canTransitionIssue.mockResolvedValue(true);
  m.getIssueFacts.mockResolvedValue({ creatorId: 'carl', reporterId: 'olivia' });
  jira = { requestTypeId: RESET, reporterId: 'olivia' };
  m.getRequestInfo.mockImplementation(() => Promise.resolve({ ...jira, serviceDeskId: '1' }));
  m.getChangeHistory.mockResolvedValue({ histories: [], complete: true });
  m.searchDoneIssues.mockResolvedValue([]);
  const says = (name: string) => () => {
    trail.push(name);
    return Promise.resolve();
  };
  m.internal.mockImplementation(says('comment'));
  m.toOwner.mockImplementation(says('owner'));
  m.toSecurity.mockImplementation(says('security-comment'));
  m.findOwnIssueByLabel.mockResolvedValue(null);
  m.createIssue.mockImplementation(() => {
    trail.push('security');
    return Promise.resolve({ key: `SEC-${m.createIssue.mock.calls.length}`, id: '1' });
  });
  db.run(
    `INSERT INTO directory (account_id, manager_account_id, source, created_at_ms, updated_at_ms)
     VALUES ('olivia', 'max', 'csv', 1, 1)`,
  );
});
afterEach(() => {
  vi.useRealTimers();
});

describe('asking', () => {
  it('tells security and writes the record before anything can be approved', async () => {
    addRequest();
    wait(10 * MIN);
    expect(await ask()).toMatchObject(OK);
    expect(trail).toEqual(['row:asking', 'comment', 'security', 'ledger', 'row:asked:1', 'owner']);
    expect(await latest()).toMatchObject({ slot: 1, security_issue_key: 'SEC-1' });
    expect(m.toOwner.mock.calls[0]?.[0]).toBe('OWN-c1');
    expect((await entries())[0]).toMatchObject({
      type: 'override.asked',
      data: { reasonLength: REASON.length, tier: 'elevated', securityKey: 'SEC-1' },
    });
  });

  it('keeps the reason out of the ledger, the security request and the logs', async () => {
    await used();
    expect(m.internal.mock.calls[0]?.[1]).toContain(REASON);
    const ledger = await db.query<{ data: string }>('SELECT data FROM ledger');
    expect(ledger.length).toBeGreaterThan(3);
    expect(ledger.map((r) => r.data).join()).not.toContain('flight');
    expect(JSON.stringify(m.createIssue.mock.calls)).not.toContain('flight');
    expect(JSON.stringify(m.toSecurity.mock.calls)).not.toContain('flight');
    expect(logs.join('\n')).not.toContain('flight');
  });

  it('if the comment fails, the ask fails, and its place is free again', async () => {
    addRequest();
    wait(10 * MIN);
    for (let i = 0; i < 3; i += 1) {
      m.internal.mockRejectedValueOnce(new m.JiraError('Add internal comment', 403));
      expect(await ask()).toMatchObject(NO);
    }
    expect(m.createIssue).not.toHaveBeenCalled();
    expect((await rows()).map((r) => [r.status, r.slot])).toEqual([
      ['failed', null],
      ['failed', null],
      ['failed', null],
    ]);
    expect((await entries())[0]).toMatchObject({
      type: 'override.failed',
      data: { step: 'comment', status: 403 },
    });
    expect([...m.kvs.keys()]).toEqual([]);
    expect(await ask()).toMatchObject(OK);
  });

  it('if security cannot be told, nothing can be approved', async () => {
    addRequest();
    wait(10 * MIN);
    m.createIssue.mockRejectedValueOnce(new m.JiraError('Create issue', 400));
    expect(await ask()).toMatchObject(NO);
    expect(m.internal).toHaveBeenCalledTimes(2);
    expect(m.toOwner).not.toHaveBeenCalled();
    expect(await approve()).toMatchObject(NO);
    expect(await passes()).toBe(false);
  });

  it('if the ledger fails, it stays unapprovable and the sweep frees its place', async () => {
    addRequest();
    wait(10 * MIN);
    before = { text: 'INTO ledger', run: down('ledger') };
    await expect(ask()).rejects.toThrow('ledger down');
    expect((await latest()).status).toBe('asking');
    expect(await approve()).toMatchObject(NO);
    wait(ASKING_STALE_MS + 1);
    await sweep();
    expect(await latest()).toMatchObject({ status: 'failed', slot: null });
    expect(await types()).toEqual(['override.failed']);
  });

  it('two asks at once: one wins', async () => {
    addRequest();
    wait(10 * MIN);
    let other: unknown = null;
    before = {
      text: 'INSERT INTO overrides',
      run: async () => {
        other = await ask('ben');
      },
    };
    expect(await ask()).toMatchObject(NO);
    expect(other).toMatchObject(OK);
    expect(await rows()).toHaveLength(1);
    expect(m.createIssue).toHaveBeenCalledTimes(1);
  });

  it('a check that is denied during the ask ends it', async () => {
    addRequest();
    wait(10 * MIN);
    before = {
      text: "SET status = 'asked'",
      run: () => db.run("UPDATE checks SET status = 'denied'"),
    };
    expect(await ask()).toMatchObject(NO);
    expect((await latest()).status).toBe('void');
    expect(m.toOwner).not.toHaveBeenCalled();
  });

  it('refuses the subject and the manager on file, and records it', async () => {
    addRequest();
    wait(10 * MIN);
    expect(await ask('olivia')).toMatchObject({ ...NO, message: OWN_REQUEST });
    expect(await ask('max')).toMatchObject(NO);
    expect(await ask(null)).toMatchObject(NO);
    expect(await rows()).toEqual([]);
    expect(await types('')).toEqual(['verify.self_refused', 'override.not_allowed']);
  });

  it('refuses someone who may not work on the request', async () => {
    addRequest();
    wait(10 * MIN);
    m.canTransitionIssue.mockResolvedValue(false);
    expect(await ask()).toMatchObject(NO);
    expect(await rows()).toEqual([]);
  });

  it('needs a reason of 20 characters', async () => {
    addRequest();
    wait(10 * MIN);
    expect(await ask('ada', 'urgent')).toMatchObject(NO);
    expect(await ask('ada', null)).toMatchObject(NO);
    expect(await rows()).toEqual([]);
  });

  it('needs an owner check', async () => {
    addRequest({ ownerCheck: null });
    wait(10 * MIN);
    expect(await ask()).toMatchObject(NO);
    expect(await rows()).toEqual([]);
  });

  it('needs the owner check to be ten minutes old', async () => {
    addRequest();
    wait(10 * MIN - 1);
    expect(await ask()).toMatchObject(NO);
    wait(1);
    expect(await ask()).toMatchObject(OK);
  });

  it('a denial in the last 7 days on another request of the same person blocks it', async () => {
    addRequest();
    addRequest({ id: 'old', issueId: '1002', status: 'denied', ownerCheck: 'denied' });
    wait(10 * MIN);
    expect(await ask()).toMatchObject(NO);
    wait(DENIED_LOOKBACK_MS - 10 * MIN);
    expect(await ask()).toMatchObject(NO);
    wait(1);
    expect(await ask()).toMatchObject(OK);
  });

  it("a denial that has only reached the factor blocks it too; someone else's does not", async () => {
    addRequest();
    addRequest({ id: 'old', issueId: '1002', ownerCheck: 'denied' });
    wait(10 * MIN);
    expect(await ask()).toMatchObject(NO);
    db.run("UPDATE checks SET subject_account_id = 'victor' WHERE id = 'old'");
    expect(await ask()).toMatchObject(OK);
  });

  it.each<[string, RequestOptions]>([
    ['a denied', { status: 'denied' }],
    ['a locked', { status: 'locked' }],
    ['a withdrawn', { status: 'withdrawn' }],
    ['a bank-details', { category: 'money_movement', type: BANK }],
  ])('never on %s request', async (_name, over) => {
    addRequest(over);
    wait(10 * MIN);
    expect(await ask()).toMatchObject(NO);
    expect(await rows()).toEqual([]);
  });

  it('fails closed when the directory cannot be read', async () => {
    addRequest();
    wait(10 * MIN);
    before = { text: 'FROM directory', run: down('sql') };
    expect(await ask()).toMatchObject(NO);
    expect(await rows()).toEqual([]);
  });

  it('off means off', async () => {
    addRequest();
    wait(10 * MIN);
    enabled = false;
    expect(await ask()).toMatchObject(NO);
    expect(await rows()).toEqual([]);
  });
});

describe('approving', () => {
  it('the gate opens last, after the record', async () => {
    await asked();
    let atLedger: { status: string; passes: boolean } | null = null;
    before = {
      text: 'INTO ledger',
      run: async () => {
        atLedger = { status: (await latest()).status, passes: await passes() };
      },
    };
    expect(await approve()).toMatchObject(OK);
    expect(atLedger).toEqual({ status: 'approving', passes: false });
    expect(trail).toEqual(['row:approving:1', 'ledger', 'row:approved:1', 'security-comment']);
    expect(await types()).toEqual(['override.asked', 'override.approved']);
    expect(await passes()).toBe(true);
    // The reason waited only for the approver.
    expect([...m.kvs.keys()].filter((k) => k.startsWith('override-reason'))).toEqual([]);
  });

  it('lasts 30 minutes from the approval', async () => {
    await asked();
    wait(MIN);
    await approve();
    expect((await latest()).ends_at_ms).toBe(Date.now() + APPROVAL_WINDOW_MS);
  });

  it.each([
    ['the asker', 'ada'],
    ['the subject', 'olivia'],
    ['the manager on file', 'max'],
    ['who created the request', 'carl'],
  ])('refuses %s, and records it', async (_name, who) => {
    await asked();
    expect(await approve(who)).toMatchObject(NO);
    expect((await latest()).status).toBe('asked');
    expect(await countOf('override.not_allowed')).toBe(1);
    expect(await passes()).toBe(false);
  });

  it('refuses the reporter as Jira has it now, and anyone who took part', async () => {
    await asked();
    m.getIssueFacts.mockResolvedValue({ creatorId: 'carl', reporterId: 'rita' });
    expect(await approve('rita')).toMatchObject(NO);
    db.run(
      `INSERT INTO factors (id, check_id, type, status, sent_by_account_id, slot)
       VALUES ('cb', 'c1', 'callback', 'not_reached', 'ben', 1)`,
    );
    expect(await approve('ben')).toMatchObject(NO);
    expect((await latest()).status).toBe('asked');
  });

  it('refuses anyone who is not a Jira admin, whatever the payload says', async () => {
    await asked();
    m.isJiraAdmin.mockResolvedValue(false);
    expect(await approve('jill', { ...BOTH_TICKS, approverIsAdmin: true })).toMatchObject(NO);
    expect(await ov.refuseOverrideAsk(ISSUE, 'jill', (await latest()).id)).toMatchObject(NO);
    expect(await approve(null)).toMatchObject(NO);
    expect((await latest()).status).toBe('asked');
  });

  it('needs both ticks', async () => {
    await asked();
    for (const ticks of [
      {},
      { needConfirmed: true },
      { knowsUnverified: true },
      { needConfirmed: 'true', knowsUnverified: true },
    ]) {
      expect(await approve('jill', ticks)).toMatchObject(NO);
    }
    expect((await latest()).status).toBe('asked');
  });

  it('only on the request it was asked for', async () => {
    await asked();
    const { id } = await latest();
    addRequest({ id: 'c2', issueId: '1002' });
    wait(10 * MIN);
    const other = { id: '1002', key: 'ITH-c2' };
    expect(
      await ov.approveOverride(other, 'jill', { overrideId: id, ...BOTH_TICKS }),
    ).toMatchObject(NO);
    expect((await latest()).status).toBe('asked');
  });

  it('fails closed when the creator cannot be read', async () => {
    await asked();
    m.getIssueFacts.mockRejectedValueOnce(new m.JiraError('Get issue', 500));
    expect(await approve()).toMatchObject(NO);
    m.getIssueFacts.mockResolvedValueOnce({ creatorId: null, reporterId: 'olivia' });
    expect(await approve()).toMatchObject(NO);
    expect((await latest()).status).toBe('asked');
  });

  it('two admins at once: one approval, and the other is told', async () => {
    await asked();
    let first: unknown = null;
    before = {
      text: "SET status = 'approving'",
      run: async () => {
        first = await approve('jill');
      },
    };
    expect(await approve('kim')).toMatchObject(NO);
    expect(first).toMatchObject(OK);
    expect(await latest()).toMatchObject({ status: 'approved', decided_by_account_id: 'jill' });
    expect(await countOf('override.approved')).toBe(1);
  });

  it('a double click is one approval, and does not make it last longer', async () => {
    await asked();
    expect(await approve()).toMatchObject(OK);
    const { ends_at_ms } = await latest();
    wait(5 * MIN);
    expect(await approve()).toMatchObject(OK);
    expect((await latest()).ends_at_ms).toBe(ends_at_ms);
    expect(await countOf('override.approved')).toBe(1);
  });

  it('not after the 2 hours', async () => {
    await asked();
    wait(ASK_WINDOW_MS + 1);
    expect(await approve()).toMatchObject(NO);
    expect(await passes()).toBe(false);
  });

  it('the end of the 2 hours and the tier are in the statement itself', async () => {
    await asked();
    const { id } = await latest();
    const end = Date.now() + ASK_WINDOW_MS;
    expect(await beginApproval(id, 'jill', 'elevated', end + 1)).toBe(false);
    expect(await beginApproval(id, 'jill', 'low', end)).toBe(false);
    expect(await beginApproval(id, 'jill', 'elevated', end)).toBe(true);
    expect(await beginApproval(id, 'kim', 'elevated', end)).toBe(false);
  });

  it.each(["SET status = 'approving'", 'INTO ledger', "SET status = 'approved'"])(
    '"This wasn\'t me" just before %s: the gate stays shut',
    async (text) => {
      await asked();
      before = { text, run: () => denyAsOwner('OWN-c1', 'olivia') };
      expect(await approve()).toMatchObject(NO);
      expect((await latest()).status).toBe('void');
      expect(await passes()).toBe(false);
    },
  );

  it.each([
    ['the tier rises', "UPDATE checks SET tier = 'critical'"],
    ['the type changes', "UPDATE checks SET request_type_id = '12'"],
    ['the subject changes', "UPDATE checks SET subject_account_id = 'victor'"],
    ['the reporter mark is set', 'UPDATE checks SET reporter_changed_at_ms = 5'],
    ['the type mark is set', 'UPDATE checks SET type_changed_at_ms = 5'],
    ['a factor is denied', "UPDATE factors SET status = 'denied'"],
    ['the check is locked', "UPDATE checks SET status = 'locked'"],
  ])('%s between the two steps: not approved', async (_name, sql) => {
    for (const text of ["SET status = 'approving'", "SET status = 'approved'"]) {
      db = testDb();
      vi.setSystemTime(START);
      await asked();
      before = { text, run: () => db.run(sql) };
      expect(await approve(), text).toMatchObject(NO);
      expect((await latest()).status, text).not.toBe('approved');
    }
  });

  it('a crash halfway leaves the gate shut; the same admin can finish it, no one else', async () => {
    await asked();
    before = { text: 'INTO ledger', run: down('ledger') };
    await expect(approve()).rejects.toThrow('ledger down');
    expect((await latest()).status).toBe('approving');
    expect(await passes()).toBe(false);
    wait(5 * MIN);
    await sweep();
    expect((await latest()).status).toBe('approving');
    expect(await approve('kim')).toMatchObject(NO);
    expect(await approve('jill')).toMatchObject(OK);
    expect(await passes()).toBe(true);
  });

  it('refusing tells security and keeps the gate shut', async () => {
    await asked();
    expect(await ov.refuseOverrideAsk(ISSUE, 'jill', (await latest()).id)).toMatchObject(OK);
    expect(await types()).toEqual(['override.asked', 'override.refused']);
    expect(m.toSecurity.mock.calls[0]?.[1]).toContain('refused');
    expect(await approve()).toMatchObject(NO);
    expect(await passes()).toBe(false);
  });

  it('the asker or any Jira admin can withdraw an approval; nobody else', async () => {
    await approved();
    const { id } = await latest();
    m.isJiraAdmin.mockResolvedValue(false);
    expect(await ov.withdrawOverride(ISSUE, 'ben', id)).toMatchObject(NO);
    expect(await ov.withdrawOverride(ISSUE, null, id)).toMatchObject(NO);
    expect(await passes()).toBe(true);
    expect(await ov.withdrawOverride(ISSUE, 'ada', id)).toMatchObject(OK);
    expect(await passes()).toBe(false);
    expect((await types()).at(-1)).toBe('override.withdrawn');
  });
});

describe('the demo exception (2b)', () => {
  it('one Jira admin asks and approves at once on an invented person, marked everywhere', async () => {
    await putDemoPeople({ olivia: 'olivia' });
    addRequest({ demo: true });
    expect(await ask('jill')).toMatchObject(OK);
    expect(await approve('jill')).toMatchObject(OK);
    expect(await passes('jill')).toBe(true);
    await consume();
    const all = await entries();
    expect(all.map((e) => e.type)).toEqual([
      'override.asked',
      'override.approved',
      'override.used',
    ]);
    for (const e of all) expect(e.data).toMatchObject({ demo: true });
    expect(all[2]?.data).toMatchObject({ samePerson: true });
    expect((m.createIssue.mock.calls[0]?.[0] as { summary: string }).summary).toMatch(/^Demo: /);
  });

  it('it still needs an owner check, a Jira admin and no denial', async () => {
    await putDemoPeople({ olivia: 'olivia' });
    addRequest({ demo: true, ownerCheck: null });
    expect(await ask('jill')).toMatchObject(NO);
    addRequest({ id: 'd2', issueId: '1002', demo: true });
    const second = { id: '1002', key: 'ITH-d2' };
    expect(await ov.askOverride(second, 'jill', REASON)).toMatchObject(OK);
    m.isJiraAdmin.mockResolvedValue(false);
    const decide = async () =>
      ov.approveOverride(second, 'jill', { overrideId: (await latest()).id, ...BOTH_TICKS });
    expect(await decide()).toMatchObject(NO);
    m.isJiraAdmin.mockResolvedValue(true);
    db.run("UPDATE factors SET status = 'denied'");
    expect(await decide()).toMatchObject(NO);
  });

  it("a demo check in a real account's name keeps every rule", async () => {
    await putDemoPeople({ max: 'max' });
    addRequest({ demo: true });
    expect(await ask('jill')).toMatchObject(NO);
    wait(10 * MIN);
    expect(await ask('jill')).toMatchObject(OK);
    expect(await approve('jill')).toMatchObject(NO);
  });

  it('an invented person on a check that is not a demo changes nothing', async () => {
    await putDemoPeople({ olivia: 'olivia' });
    addRequest();
    expect(await ask('jill')).toMatchObject(NO);
    wait(10 * MIN);
    expect(await ask('jill')).toMatchObject(OK);
    expect(await approve('jill')).toMatchObject(NO);
  });

  it('an unreadable list of invented people changes nothing', async () => {
    const list = vi.spyOn(m.kvs, 'get').mockImplementation(() => {
      throw new Error('kvs down');
    });
    addRequest({ demo: true });
    expect(await ask('jill')).toMatchObject(NO);
    list.mockRestore();
  });
});

describe('the gate', () => {
  it('only the asker gets through, once the approval is there', async () => {
    await asked();
    expect(await passes()).toBe(false);
    await approve();
    for (const who of ['jill', 'automation', null]) {
      const r = await resolve(who);
      expect(r.result, String(who)).toBe(false);
      expect(r.errorMessage).not.toMatch(/overrid/i);
    }
    expect(await passes()).toBe(true);
    expect(queued().at(-1)).toMatchObject({
      decision: 'passed',
      reason: 'override',
      overrideId: (await latest()).id,
    });
  });

  it('ends on time, and at once when an admin turns overrides off', async () => {
    await approved();
    enabled = false;
    expect(await passes()).toBe(false);
    enabled = true;
    wait(APPROVAL_WINDOW_MS);
    expect(await passes()).toBe(true);
    wait(1);
    expect(await passes()).toBe(false);
  });

  it.each([
    ['a higher tier', "UPDATE checks SET tier = 'high'"],
    ['a tier floor (a lockdown)', "UPDATE checks SET tier_floor = 'critical'"],
    ['more points than the tier says', 'UPDATE signals SET points = 80'],
    ['another type', "UPDATE checks SET request_type_id = '12'"],
    ['another person', "UPDATE checks SET subject_account_id = 'victor'"],
    ['a reporter change', 'UPDATE checks SET reporter_changed_at_ms = 5'],
    ['a type change', 'UPDATE checks SET type_changed_at_ms = 5'],
    ['bank details', "UPDATE checks SET category = 'money_movement'"],
    ['a denied factor', "UPDATE factors SET status = 'denied'"],
    ['a denied check', "UPDATE checks SET status = 'denied'"],
    ['a locked check', "UPDATE checks SET status = 'locked'"],
    ['a withdrawn check', "UPDATE checks SET status = 'withdrawn'"],
  ])('is stopped by %s', async (_name, sql) => {
    await approved();
    db.run(sql);
    expect(await passes()).toBe(false);
  });

  it('an erased account matches nobody (D72)', async () => {
    await approved();
    await eraseAccount('ada', Date.now());
    expect(await passes(null)).toBe(false);
    expect(await passes('ada')).toBe(false);
  });

  it('is read only when an open check is about to be blocked', async () => {
    addRequest();
    const reads = () =>
      m.query.mock.calls.filter((c) => String(c[0]).includes('FROM overrides')).length;
    await finishedGate({ issue: ISSUE, user: { accountId: 'ada' } });
    expect(reads()).toBe(0);
    await resolve();
    expect(reads()).toBe(1);
    enabled = false;
    await resolve();
    expect(reads()).toBe(1);
    enabled = true;
    db.run("UPDATE checks SET status = 'locked'");
    await resolve();
    expect(reads()).toBe(1);
    db.run("UPDATE factors SET status = 'passed', finished_at_ms = ?", Date.now());
    db.run("UPDATE checks SET status = 'verified', tier = 'low', score = 0");
    db.run('DELETE FROM signals');
    expect(await passes()).toBe(true);
    expect(reads()).toBe(1);
  });

  it('never opens Cancel, which needs a finished check', async () => {
    await approved();
    expect((await finishedGate({ issue: ISSUE, user: { accountId: 'ada' } })).result).toBe(false);
  });

  it('unreadable: blocked as a storage failure', async () => {
    await approved();
    queued();
    before = { text: 'FROM overrides', run: down('sql') };
    expect(await passes()).toBe(false);
    expect(queued()[0]).toMatchObject({ reason: 'storage_failed' });
  });

  it('an override nobody would hear about is blocked; Monitor never blocks', async () => {
    await approved();
    m.gatePush.mockRejectedValue(new Error('queue down'));
    const r = await resolve();
    expect(r.result).toBe(false);
    expect(r.errorMessage).toContain('ITH-1');
    mode = 'monitor';
    expect(await passes()).toBe(true);
  });
});

describe('using it', () => {
  it('works once: the next completion is blocked', async () => {
    await used();
    expect(await types()).toEqual(['override.asked', 'override.approved', 'override.used']);
    expect(await passes()).toBe(false);
    expect(m.toOwner).toHaveBeenCalledTimes(2);
    expect(m.toSecurity.mock.calls.at(-1)?.[1]).toContain('used');
    // It is never proof: the check stays open.
    expect(statusOf('checks', 'c1')).toBe('open');
  });

  it('the same event twice is one use, and each notice goes once', async () => {
    await approved();
    await resolve();
    m.toSecurity.mockClear();
    m.toOwner.mockClear();
    await consume(2);
    expect((await types()).slice(2)).toEqual(['override.used']);
    expect(m.toSecurity).toHaveBeenCalledTimes(1);
    expect(m.toOwner).toHaveBeenCalledTimes(1);
  });

  it('a second pass before the first was counted is recorded apart, and security hears', async () => {
    await approved();
    await resolve();
    expect(await passes()).toBe(true);
    const [first] = await consume();
    expect((await latest()).used_event_id).toBe(first?.eventId);
    expect((await types()).slice(2)).toEqual(['override.used', 'override.reused']);
    expect(m.toSecurity.mock.calls.at(-1)?.[1]).toMatch(/^URGENT/);
  });

  it('a failed urgent comment is retried by the queue', async () => {
    await approved();
    await resolve();
    await resolve();
    const [first, second] = queued();
    await gateEvent(first);
    m.toSecurity.mockRejectedValueOnce(new Error('jira down'));
    await expect(gateEvent(second)).rejects.toThrow('jira down');
    await gateEvent(second);
    expect(await countOf('override.reused')).toBe(1);
    expect(m.toSecurity.mock.calls.at(-1)?.[1]).toMatch(/^URGENT/);
  });

  it('counts as used even if someone withdrew it a moment later', async () => {
    await approved();
    await resolve();
    await ov.withdrawOverride(ISSUE, 'ada', (await latest()).id);
    await consume();
    expect((await latest()).status).toBe('used');
    expect((await types()).slice(2)).toEqual(['override.withdrawn', 'override.used']);
  });

  it('a notice that fails does not stop the record, and the sweep sends it once', async () => {
    await approved();
    await resolve();
    m.toOwner.mockRejectedValueOnce(new Error('jira down'));
    await consume();
    expect((await types()).at(-1)).toBe('override.used');
    m.toOwner.mockClear();
    wait(3 * MIN);
    await sweep();
    await sweep();
    expect(m.toOwner).toHaveBeenCalledTimes(1);
  });

  it('two asks at most on one request', async () => {
    await used();
    expect(await ask()).toMatchObject(OK);
    expect((await latest()).slot).toBe(2);
    await ov.withdrawOverride(ISSUE, 'ada', (await latest()).id);
    expect(await ask()).toMatchObject(NO);
  });
});

describe('a change ends it for good (D88)', () => {
  it('another type, even when it is changed back', async () => {
    await approved();
    jira.requestTypeId = MFA;
    await change(['request_type']);
    expect((await latest()).status).toBe('void');
    jira.requestTypeId = RESET;
    await change(['request_type']);
    expect(await passes()).toBe(false);
    expect(await countOf('override.voided')).toBe(1);
  });

  it('a type that is not sensitive ends it too', async () => {
    await approved();
    jira.requestTypeId = '20';
    await change(['request_type']);
    expect((await latest()).status).toBe('void');
  });

  it('even when Jira cannot be read', async () => {
    await approved();
    m.getRequestInfo.mockRejectedValue(new Error('jira down'));
    await change(['request_type']).catch(() => undefined);
    expect((await latest()).status).toBe('void');
  });

  it('another reporter, even when it is changed back', async () => {
    await approved();
    jira.reporterId = 'victor';
    await change(['reporter'], 'victor');
    expect((await latest()).status).toBe('void');
    jira.reporterId = 'olivia';
    await change(['reporter'], 'olivia');
    expect(await passes()).toBe(false);
    expect((await entries('override.voided'))[0]?.data).toMatchObject({
      reason: 'reporter_changed',
    });
  });

  it('a withdrawn check', async () => {
    await approved();
    expect(await withdrawCheck(ISSUE, 'ben', 'No longer needed')).toMatchObject(OK);
    expect((await latest()).status).toBe('void');
    expect((await entries('override.voided'))[0]?.data).toMatchObject({ reason: 'check_closed' });
  });

  it('the sweep ends one whose event was lost', async () => {
    await approved();
    db.run('UPDATE checks SET type_changed_at_ms = 5');
    await sweep();
    expect((await latest()).status).toBe('void');
  });
});

describe('the sweep (D91)', () => {
  it('ends what ran out, once', async () => {
    await approved();
    wait(APPROVAL_WINDOW_MS + 1);
    await sweep();
    await sweep();
    expect((await latest()).status).toBe('expired');
    expect(await countOf('override.expired')).toBe(1);
  });

  it('writes an entry a crash lost, marked as late', async () => {
    await used();
    db.run("DELETE FROM ledger WHERE event_type = 'override.used'");
    wait(3 * MIN);
    await sweep();
    expect((await entries('override.used'))[0]?.data).toMatchObject({ repaired: true });
  });

  /** The request is in Done now, after these status changes; an hour later the sweep looks. */
  const done = (...changes: [number, string][]) => {
    m.searchDoneIssues.mockResolvedValue([
      { issueId: ISSUE.id, statusId: changes.at(-1)?.[1] ?? '5', statusName: 'Resolved' },
    ]);
    m.getChangeHistory.mockResolvedValue({
      histories: changes.map(([ms, to]) => ({
        created: new Date(ms).toISOString(),
        items: [{ field: 'status', fieldId: 'status', to }],
      })),
      complete: true,
    });
    wait(60 * MIN);
  };
  const bypasses = () => countOf('gate.bypassed');

  it('a completion by an override is not a bypass, also after the owner said no', async () => {
    await used();
    done([Date.now(), '5']);
    await sweep();
    expect(m.getChangeHistory).toHaveBeenCalled();
    expect(await bypasses()).toBe(0);
    await denyAsOwner('OWN-c1', 'olivia');
    await sweep();
    expect(await bypasses()).toBe(0);
  });

  it('a reopen and a second completion is judged afresh, later ones included', async () => {
    await used();
    const at = Date.now();
    done([at, '5']);
    await sweep();
    expect(await bypasses()).toBe(0);
    done([at, '5'], [at + MIN, '3'], [at + 2 * MIN, '5']);
    await sweep();
    expect(await bypasses()).toBe(1);
  });

  it('an override whose transition failed excuses nothing', async () => {
    await used();
    done([Date.now() + 20 * MIN, '5']);
    await sweep();
    expect(await bypasses()).toBe(1);
  });

  it('an approved override nobody used excuses nothing', async () => {
    await approved();
    done([Date.now(), '5']);
    await sweep();
    expect(await bypasses()).toBe(1);
  });
});

describe('"This wasn\'t me" afterwards (D90)', () => {
  const view = (who = 'olivia') => getOwnerView('OWN-c1', who);

  it('works after the override was used and the owner check expired', async () => {
    await used();
    wait(25 * 60 * MIN);
    expect(await view()).toMatchObject({
      view: 'expired',
      override: 'used',
      actions: { canConfirm: false, canDeny: true },
    });
    expect(await view('victor')).toMatchObject({ override: null, actions: { canDeny: false } });
    m.toSecurity.mockClear();
    await denyAsOwner('OWN-c1', 'victor');
    expect(statusOf('checks', 'c1')).toBe('open');
    expect(await denyAsOwner('OWN-c1', 'olivia')).not.toHaveProperty('error');
    expect(statusOf('checks', 'c1')).toBe('denied');
    expect(statusOf('factors', 'f-c1')).toBe('denied');
    expect(m.enqueueImpersonation).toHaveBeenCalled();
    expect(m.toSecurity.mock.calls[0]?.[1]).toMatch(/^URGENT/);
    expect(await passes()).toBe(false);
    expect(await view()).toMatchObject({ view: 'done_denied', actions: { canDeny: false } });
  });

  it('withdrawing the check does not take it away', async () => {
    await used();
    expect(await withdrawCheck(ISSUE, 'ada', 'All done here')).toMatchObject(OK);
    expect(await view()).toMatchObject({ actions: { canConfirm: false, canDeny: true } });
    await denyAsOwner('OWN-c1', 'olivia');
    expect(statusOf('checks', 'c1')).toBe('denied');
  });

  it('without an override nothing changes: an expired owner check has no button', async () => {
    addRequest();
    wait(25 * 60 * MIN);
    expect(await view()).toMatchObject({ view: 'expired', actions: { canDeny: false } });
    await denyAsOwner('OWN-c1', 'olivia');
    expect(statusOf('checks', 'c1')).toBe('open');
  });
});

describe('the panel', () => {
  const panel = async (who = 'ada') => {
    const check = await getCheck('c1');
    if (!check) throw new Error('no check');
    return ov.overridePanel(check, policy(), await listFactors('c1'), who);
  };

  it('is hidden while overrides are off and none was asked for', async () => {
    addRequest();
    enabled = false;
    expect(await panel()).toMatchObject({ show: false });
  });

  it('offers the ask, then shows who asked, who approved, and the use', async () => {
    addRequest();
    expect(await panel()).toMatchObject({ show: true, ask: { allowed: false } });
    wait(10 * MIN);
    expect(await panel()).toMatchObject({ ask: { allowed: true } });
    await ask();
    expect(await panel()).toMatchObject({
      current: { state: 'asked', askedByAccountId: 'ada', viewerIsAsker: true },
      ask: { allowed: false },
    });
    await approve();
    expect(await panel('jill')).toMatchObject({
      current: { state: 'approved', decidedByAccountId: 'jill', viewerIsAsker: false },
    });
    await resolve();
    await consume();
    expect(await panel()).toMatchObject({ current: null, used: { samePerson: false }, count: 1 });
    enabled = false;
    expect(await panel()).toMatchObject({ show: true, used: { samePerson: false } });
  });

  it('disables the ask for the subject and the manager on file, and never tells them to wait', async () => {
    addRequest();
    for (const minutes of [0, 10]) {
      wait(minutes * MIN);
      expect(await panel('olivia')).toMatchObject({ ask: { allowed: false, reason: OWN_REQUEST } });
      expect(await panel('max')).toMatchObject({
        ask: { allowed: false, reason: expect.stringContaining('manager on file') as string },
      });
    }
    expect(await panel('ada')).toMatchObject({ ask: { allowed: true, reason: null } });
  });

  it('shows the review to a Jira admin only, with what they need to decide', async () => {
    addRequest({ id: 'old', issueId: '1002', status: 'withdrawn' });
    await asked();
    m.isJiraAdmin.mockResolvedValue(false);
    expect(await ov.overrideReview(ISSUE, 'ben')).toEqual({ kind: 'not_admin' });
    m.isJiraAdmin.mockResolvedValue(true);
    const review = await ov.overrideReview(ISSUE, 'jill');
    expect(review).toMatchObject({
      kind: 'review',
      canApprove: { allowed: true },
      reason: REASON,
      managerMissing: false,
      ownerToldAtMs: Date.now(),
    });
    expect('history' in review ? review.history : null).toHaveLength(1);
    expect(await ov.overrideReview(ISSUE, 'ada')).toMatchObject({ canApprove: { allowed: false } });
  });

  it('says so when the owner could not be told, or a read fails', async () => {
    addRequest();
    wait(10 * MIN);
    m.toOwner.mockRejectedValue(new Error('jira down'));
    expect(await ask()).toMatchObject(OK);
    expect(await ov.overrideReview(ISSUE, 'jill')).toMatchObject({ ownerToldAtMs: null });
    m.getIssueFacts.mockRejectedValue(new Error('jira down'));
    expect(await ov.overrideReview(ISSUE, 'jill')).toMatchObject({
      kind: 'review',
      canApprove: { allowed: false },
    });
  });
});

describe('before migration v012 has run', () => {
  beforeEach(() => {
    db.run('DROP TABLE overrides');
  });

  it('the gate gives its usual answer, and everything else goes on', async () => {
    addRequest();
    const r = await resolve();
    expect(r.result).toBe(false);
    expect(r.errorMessage).not.toContain('Run upgrade now');
    expect(queued()[0]).not.toMatchObject({ reason: 'storage_failed' });
    await change(['reporter'], 'olivia');
    await change(['request_type']);
    await sweep();
    expect(await getOwnerView('OWN-c1', 'olivia')).toMatchObject({ override: null });
    const check = await getCheck('c1');
    if (!check) throw new Error('no check');
    expect(await ov.overridePanel(check, policy(), [], 'ada')).toMatchObject({ show: false });
  });

  it('nothing can be asked for', async () => {
    addRequest();
    wait(10 * MIN);
    await expect(ask()).rejects.toThrow(/doesn't exist/);
    expect(m.internal).not.toHaveBeenCalled();
  });
});
