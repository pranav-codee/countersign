// Step 6 (D56): the impersonation response on the server. The consumer (order, idempotency, the
// security request exactly once, the lease, the try cap, which checks get one), Report
// impersonation and the number the caller gave. SQL rows, Jira and the queue are mocked at their
// module boundaries; the ledger and KVS are small in-memory fakes, so a retry sees what the run
// before it wrote. The KVS records module and the crypto are real.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPhone } from '../../src/core/phone';
import { LOCKED_BEFORE_TEXT, secLabel } from '../../src/core/impersonation';
import { UPGRADE_PENDING_ACTION_TEXT } from '../../src/core/panelView';
import type { Check, Factor } from '../../src/forge/sql/records';

const KEYS = { encrypt: Buffer.alloc(32, 1), hash: Buffer.alloc(32, 2) };
const NUMBER = '+1 202 555 0178';
const E164 = '+12025550178';
const REASON = 'Caller knew nothing about the account and pushed hard';
const DEST = { projectId: 'p1', issueTypeId: 't1' };

const m = vi.hoisted(() => {
  class JiraError extends Error {
    constructor(
      readonly what: string,
      readonly status: number,
      readonly body = '',
    ) {
      super(`${what} failed: ${status}`);
    }
  }
  return {
    JiraError,
    store: new Map<string, unknown>(),
    ledger: [] as {
      eventId: string;
      checkId: string;
      eventType: string;
      data: Record<string, unknown>;
      actorAccountId: string | null;
      seq: number;
      createdAtMs: number;
    }[],
    failLedger: null as null | ((eventType: string) => boolean),
    getPolicy: vi.fn(),
    push: vi.fn(),
    enqueueRadar: vi.fn(),
    records: {
      getCheck: vi.fn(),
      getCheckByIssue: vi.fn(),
      insertFactor: vi.fn(),
      denyCheck: vi.fn(),
      listFactors: vi.fn(),
      listImpersonationRepairs: vi.fn(),
      listSignals: vi.fn(),
      raiseSignal: vi.fn(),
    },
    jira: {
      addIssueLabel: vi.fn(),
      getHighestPriorityId: vi.fn(),
      setIssuePriority: vi.fn(),
      findOwnIssueByLabel: vi.fn(),
      createIssue: vi.fn(),
      linkRelates: vi.fn(),
      addInternalComment: vi.fn(),
      canTransitionIssue: vi.fn(),
      getIssueStatus: vi.fn(),
    },
    callers: {
      insertCallerNumber: vi.fn(),
      countCallerNumbers: vi.fn(),
      hasCallerNumber: vi.fn(),
      countDeniedElsewhere: vi.fn(),
    },
    getPhoneOnFile: vi.fn(),
    reconcileQuietly: vi.fn(),
    isMigrationPending: vi.fn(),
    getPhoneKeys: vi.fn(),
    // Ids are a per-test counter, so no test's output depends on chance.
    uuidSeq: 0,
  };
});

vi.mock('crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('crypto')>();
  return {
    ...actual,
    randomUUID: () => `00000000-0000-4000-8000-${(m.uuidSeq += 1).toString(16).padStart(12, '0')}`,
  };
});

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: (key: string) => Promise.resolve(m.store.get(key)),
    set: (key: string, value: unknown, opts?: { keyPolicy?: string }) => {
      if (opts?.keyPolicy === 'FAIL_IF_EXISTS' && m.store.has(key)) {
        return Promise.reject(new Error('exists'));
      }
      m.store.set(key, value);
      return Promise.resolve();
    },
    delete: (key: string) => {
      m.store.delete(key);
      return Promise.resolve();
    },
  },
}));
vi.mock('../../src/forge/kvs/store', () => ({
  getPolicy: m.getPolicy,
  setIfAbsent: (key: string, value: unknown) => {
    if (m.store.has(key)) return Promise.resolve(false);
    m.store.set(key, value);
    return Promise.resolve(true);
  },
}));
vi.mock('../../src/forge/queues', () => ({ impersonationQueue: { push: m.push } }));
vi.mock('../../src/forge/sql/records', () => m.records);
vi.mock('../../src/forge/sql/ledger', () => ({
  writeLedger: (e: {
    eventId: string;
    checkId: string;
    eventType: string;
    data?: Record<string, unknown>;
    actorAccountId: string | null;
  }) => {
    if (m.failLedger?.(e.eventType)) return Promise.reject(new Error('ledger down'));
    if (m.ledger.some((r) => r.eventId === e.eventId)) return Promise.resolve();
    m.ledger.push({
      ...e,
      data: e.data ?? {},
      seq: m.ledger.length + 1,
      createdAtMs: Date.now(),
    });
    return Promise.resolve();
  },
  listLedgerForCheck: (checkId: string) =>
    Promise.resolve(m.ledger.filter((r) => r.checkId === checkId).reverse()),
  storedActor: (id: string | null) => Promise.resolve(id ? 'ref:00000000-agent' : null),
}));
vi.mock('../../src/forge/jira', () => ({ ...m.jira, JiraError: m.JiraError }));
vi.mock('../../src/forge/sql/callerNumbers', () => m.callers);
vi.mock('../../src/forge/sql/directory', () => ({ getPhoneOnFile: m.getPhoneOnFile }));
vi.mock('../../src/forge/reconcile', () => ({ reconcileQuietly: m.reconcileQuietly }));
vi.mock('../../src/forge/schema', () => ({ isMigrationPending: m.isMigrationPending }));
vi.mock('../../src/forge/radar', () => ({ enqueueRadar: m.enqueueRadar }));
vi.mock('../../src/forge/sql/migrations', () => ({
  CALLER_NUMBERS_MIGRATION: 'v008_create_caller_numbers',
}));
vi.mock('../../src/forge/sql/db', () => ({
  describeError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isDuplicateKey: (e: unknown) => String(e).includes('Duplicate entry'),
}));
vi.mock('../../src/forge/secrets', () => {
  class MissingCodeKeyError extends Error {}
  return { getPhoneKeys: m.getPhoneKeys, MissingCodeKeyError, MISSING_KEY_MESSAGE: 'key missing' };
});

const im = await import('../../src/forge/impersonation');
const { LEASE_STALE_MS } = await import('../../src/forge/kvs/impersonation');
const { MissingCodeKeyError } = await import('../../src/forge/secrets');

const ISSUE = { id: '1001', key: 'ITH-70' };
const AGENT = 'acct-zq-reporter';

function check(over: Partial<Check> = {}): Check {
  return {
    id: 'c1',
    issueId: ISSUE.id,
    issueKey: ISSUE.key,
    projectId: '100',
    requestTypeId: '10',
    subjectAccountId: 'olivia',
    subjectSource: 'created_event',
    category: 'authentication_reset',
    channel: 'jira',
    score: 30,
    tier: 'critical',
    tierFloor: null,
    policyVersion: 1,
    status: 'denied',
    ownerChecksSent: 1,
    createdAtMs: 1,
    updatedAtMs: 1,
    cantSignInAtMs: null,
    demo: false,
    ...over,
  };
}

const denied = (type: Factor['type']) => [{ id: 'f1', type, status: 'denied' } as Factor];

const job = () => im.runImpersonationJob({ body: { checkId: 'c1' } } as never);
const types = () => m.ledger.map((r) => r.eventType);
const byType = (t: string) => m.ledger.filter((r) => r.eventType === t);
const done = () => m.ledger.find((r) => r.eventId === 'impersonation.done:c1');
let logs: string[];

/** Seeds a check denied by the owner, as denyAsOwner leaves it. */
function seedOwnerDenial(): void {
  m.records.getCheck.mockResolvedValue(check());
  m.records.listFactors.mockResolvedValue(denied('owner_check'));
  m.ledger.push({
    eventId: 'check.denied:c1',
    checkId: 'c1',
    eventType: 'check.denied',
    data: {},
    actorAccountId: 'olivia',
    seq: 1,
    createdAtMs: Date.UTC(2026, 11, 14, 9, 30),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  m.store.clear();
  m.ledger.length = 0;
  m.failLedger = null;
  m.uuidSeq = 0;
  logs = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => {
      logs.push(a.map(String).join(' '));
    });
  }
  m.getPolicy.mockResolvedValue({ securityDestination: DEST });
  m.jira.getHighestPriorityId.mockResolvedValue('1');
  m.jira.findOwnIssueByLabel.mockResolvedValue(null);
  m.jira.createIssue.mockResolvedValue({ id: '5007', key: 'SEC-7' });
  m.jira.canTransitionIssue.mockResolvedValue(true);
  m.jira.getIssueStatus.mockResolvedValue({ name: 'Open', done: false });
  m.records.listSignals.mockResolvedValue([{ key: 'provenance', points: 30 }]);
  m.records.denyCheck.mockResolvedValue(true);
  m.isMigrationPending.mockResolvedValue(false);
  m.callers.countCallerNumbers.mockResolvedValue(0);
  m.callers.hasCallerNumber.mockResolvedValue(false);
  m.callers.countDeniedElsewhere.mockResolvedValue(0);
  m.getPhoneKeys.mockReturnValue(KEYS);
  m.getPhoneOnFile.mockResolvedValue(null);
  m.reconcileQuietly.mockResolvedValue(null);
  m.records.raiseSignal.mockResolvedValue(false);
});

// ---------- the consumer ----------

describe('the response run', () => {
  it('flags, raises priority, opens one security request, notes, links, then done', async () => {
    seedOwnerDenial();
    await job();
    expect(m.jira.addIssueLabel).toHaveBeenCalledWith('ITH-70', 'countersign-impersonation');
    expect(m.jira.setIssuePriority).toHaveBeenCalledWith('ITH-70', '1');
    expect(m.jira.createIssue).toHaveBeenCalledTimes(1);
    expect(m.jira.createIssue.mock.calls[0]?.[0]).toMatchObject({
      ...DEST,
      labels: [secLabel('c1')],
    });
    const note = String(m.jira.addInternalComment.mock.calls[0]?.[1]);
    expect(note).toContain('SEC-7');
    expect(m.jira.linkRelates).toHaveBeenCalledWith('ITH-70', 'SEC-7');
    expect(types()).toEqual([
      'check.denied',
      'impersonation.started',
      'impersonation.flagged',
      'impersonation.priority',
      'impersonation.security',
      'impersonation.noted',
      'impersonation.linked',
      'impersonation.done',
    ]);
    expect(done()?.data).toMatchObject({
      outcomes: {
        flag: 'done',
        priority: 'done',
        security: 'done',
        note: 'done',
        link: 'done',
        number: 'not_available',
      },
    });
    // The lease is released.
    expect(m.store.has('impersonation-lease:c1')).toBe(false);
  });

  it('a run that did the work queues one radar run for R4; a run after done does not (D63)', async () => {
    seedOwnerDenial();
    await job();
    expect(m.enqueueRadar).toHaveBeenCalledWith('denied', 'c1');
    m.enqueueRadar.mockClear();
    await job();
    expect(m.enqueueRadar).not.toHaveBeenCalled();
  });

  it('the security request carries no name, account or number', async () => {
    seedOwnerDenial();
    await job();
    const sent = JSON.stringify(m.jira.createIssue.mock.calls[0]?.[0]);
    expect(sent).not.toMatch(/olivia|acct-zq|\+1|555/i);
    expect(sent).toContain('ITH-70');
  });

  it('a second job after done changes nothing (idempotent)', async () => {
    seedOwnerDenial();
    await job();
    const before = m.ledger.length;
    await job();
    expect(m.jira.createIssue).toHaveBeenCalledTimes(1);
    expect(m.jira.addIssueLabel).toHaveBeenCalledTimes(1);
    expect(m.jira.addInternalComment).toHaveBeenCalledTimes(1);
    expect(m.ledger.length).toBe(before);
  });

  it('exactly once: the create succeeds, its ledger entry fails, the retry finds the KVS key (amendment A)', async () => {
    seedOwnerDenial();
    m.failLedger = (t) => t === 'impersonation.security';
    await job();
    expect(m.jira.createIssue).toHaveBeenCalledTimes(1);
    expect(m.store.get('impersonation-security:c1')).toEqual({ key: 'SEC-7' });
    expect(byType('impersonation.step_failed')[0]?.data).toMatchObject({ step: 'security' });
    // The lease is kept after an unledgered create (amendment B): an immediate retry waits.
    expect(m.store.has('impersonation-lease:c1')).toBe(true);
    m.failLedger = null;
    await job();
    expect(m.jira.createIssue).toHaveBeenCalledTimes(1);
    // Once the lease is stale, the retry runs and Jira's search hasn't indexed SEC-7 yet.
    vi.useFakeTimers({ now: Date.now() + LEASE_STALE_MS + 1000, toFake: ['Date'] });
    await job();
    expect(m.jira.createIssue).toHaveBeenCalledTimes(1);
    expect(byType('impersonation.security')[0]?.data).toMatchObject({ key: 'SEC-7' });
    expect(done()).toBeDefined();
  });

  it('on the last try, a request whose entry never got written is still named in the note', async () => {
    seedOwnerDenial();
    m.failLedger = (t) => t === 'impersonation.security';
    let now = Date.now();
    for (let i = 0; i < 3; i += 1) {
      vi.useFakeTimers({ now, toFake: ['Date'] });
      await job();
      now += LEASE_STALE_MS + 1000;
    }
    expect(m.jira.createIssue).toHaveBeenCalledTimes(1);
    const note = String(m.jira.addInternalComment.mock.calls[0]?.[1]);
    expect(note).toContain('SEC-7');
    expect(note).not.toMatch(/couldn't open/i);
  });

  it('a security request the label search finds is reused, never created again', async () => {
    seedOwnerDenial();
    m.jira.findOwnIssueByLabel.mockResolvedValue('SEC-3');
    await job();
    expect(m.jira.findOwnIssueByLabel).toHaveBeenCalledWith(secLabel('c1'), DEST.projectId);
    expect(m.jira.createIssue).not.toHaveBeenCalled();
    expect(m.jira.linkRelates).toHaveBeenCalledWith('ITH-70', 'SEC-3');
  });

  it('no destination: not_configured, no create, the link not_available, still done', async () => {
    seedOwnerDenial();
    m.getPolicy.mockResolvedValue({ securityDestination: null });
    await job();
    expect(m.jira.createIssue).not.toHaveBeenCalled();
    expect(done()?.data).toMatchObject({
      outcomes: { security: 'not_configured', link: 'not_available', note: 'done' },
    });
  });

  it('no destination and a failing search: not_configured without searching, the note on try 1, done', async () => {
    seedOwnerDenial();
    m.getPolicy.mockResolvedValue({ securityDestination: null });
    m.jira.findOwnIssueByLabel.mockRejectedValue(new m.JiraError('Search', 503));
    await job();
    expect(m.jira.findOwnIssueByLabel).not.toHaveBeenCalled();
    expect(m.jira.createIssue).not.toHaveBeenCalled();
    expect(byType('impersonation.step_failed')).toHaveLength(0);
    expect(byType('impersonation.noted')).toHaveLength(1);
    expect(m.jira.addInternalComment).toHaveBeenCalledTimes(1);
    expect(done()?.data).toMatchObject({
      try: 1,
      outcomes: { security: 'not_configured', note: 'done' },
    });
  });

  it('no destination but a key already in KVS: that request is still named', async () => {
    seedOwnerDenial();
    m.getPolicy.mockResolvedValue({ securityDestination: null });
    m.store.set('impersonation-security:c1', { key: 'SEC-9' });
    await job();
    expect(m.jira.findOwnIssueByLabel).not.toHaveBeenCalled();
    expect(String(m.jira.addInternalComment.mock.calls[0]?.[1])).toContain('SEC-9');
    expect(done()?.data).toMatchObject({ outcomes: { security: 'done' } });
  });

  it('no priority field in editmeta: not_available, nothing set (amendment E)', async () => {
    seedOwnerDenial();
    m.jira.getHighestPriorityId.mockResolvedValue(null);
    await job();
    expect(m.jira.setIssuePriority).not.toHaveBeenCalled();
    expect(done()?.data).toMatchObject({ outcomes: { priority: 'not_available' } });
  });

  it('a failed step is ledgered with its HTTP status and retried on the next try', async () => {
    seedOwnerDenial();
    m.jira.addIssueLabel.mockRejectedValueOnce(new m.JiraError('Add label', 503));
    await job();
    expect(byType('impersonation.step_failed')[0]?.data).toEqual({
      step: 'flag',
      try: 1,
      status: 503,
    });
    expect(done()).toBeUndefined();
    await job();
    expect(m.jira.addIssueLabel).toHaveBeenCalledTimes(2);
    expect(byType('impersonation.flagged')).toHaveLength(1);
    expect(done()?.data).toMatchObject({ try: 2, outcomes: { flag: 'done' } });
    // Each step ran once it had succeeded: no second note, no second security request.
    expect(m.jira.addInternalComment).toHaveBeenCalledTimes(1);
    expect(m.jira.createIssue).toHaveBeenCalledTimes(1);
  });

  it('the note waits for the security request, and on the last try says it could not open one', async () => {
    seedOwnerDenial();
    m.jira.createIssue.mockRejectedValue(new m.JiraError('Create issue', 500));
    await job();
    await job();
    expect(m.jira.addInternalComment).not.toHaveBeenCalled();
    expect(done()).toBeUndefined();
    await job();
    expect(String(m.jira.addInternalComment.mock.calls[0]?.[1])).toMatch(/couldn't open/i);
    expect(done()?.data).toMatchObject({ try: 3, outcomes: { security: 'failed' } });
  });

  it('stops after 3 tries', async () => {
    seedOwnerDenial();
    m.jira.addIssueLabel.mockRejectedValue(new m.JiraError('Add label', 500));
    m.failLedger = (t) => t === 'impersonation.done';
    for (let i = 0; i < 4; i += 1) await job();
    expect(byType('impersonation.started')).toHaveLength(3);
    expect(m.jira.addIssueLabel).toHaveBeenCalledTimes(3);
  });

  it.each(['open', 'verified', 'locked', 'withdrawn'] as const)(
    'a %s check gets no response',
    async (status) => {
      m.records.getCheck.mockResolvedValue(check({ status }));
      await job();
      expect(m.ledger).toEqual([]);
      expect(m.jira.addIssueLabel).not.toHaveBeenCalled();
      expect(m.store.size).toBe(0);
    },
  );

  it('a fresh lease makes a second run wait; a stale one is taken over', async () => {
    seedOwnerDenial();
    m.store.set('impersonation-lease:c1', { takenAtMs: Date.now() });
    await job();
    expect(m.jira.addIssueLabel).not.toHaveBeenCalled();
    m.store.set('impersonation-lease:c1', { takenAtMs: Date.now() - LEASE_STALE_MS - 1 });
    await job();
    expect(m.jira.addIssueLabel).toHaveBeenCalledTimes(1);
  });

  it('a report: the note gives the reason and never names the agent; the reason is then deleted', async () => {
    m.records.getCheck.mockResolvedValue(check());
    m.records.listFactors.mockResolvedValue(denied('agent_report'));
    m.ledger.push({
      eventId: 'impersonation.reported:c1',
      checkId: 'c1',
      eventType: 'impersonation.reported',
      data: { previousStatus: 'locked' },
      actorAccountId: AGENT,
      seq: 1,
      createdAtMs: 1,
    });
    m.store.set('impersonation-reason:c1', { reason: REASON });
    await job();
    const note = String(m.jira.addInternalComment.mock.calls[0]?.[1]);
    expect(note.startsWith('An agent reported this request as a possible impersonation.')).toBe(
      true,
    );
    expect(note).toContain(REASON);
    expect(note).toContain(LOCKED_BEFORE_TEXT);
    expect(note).not.toContain(AGENT);
    expect(m.store.has('impersonation-reason:c1')).toBe(false);
  });

  it('logs carry check ids, steps and HTTP status only', async () => {
    seedOwnerDenial();
    m.jira.setIssuePriority.mockRejectedValueOnce(new m.JiraError('Set priority', 403));
    await job();
    expect(logs.some((l) => l.includes('step=priority') && l.includes('status=403'))).toBe(true);
    for (const l of logs) expect(l).not.toMatch(/olivia|SEC-7|ITH-70|Caller/);
  });
});

describe('the sweep and the enqueue', () => {
  it('enqueues each repair, with the cap and a cutover', async () => {
    m.records.listImpersonationRepairs.mockResolvedValue(['c1', 'c2']);
    expect(await im.repairImpersonations(Date.now())).toBe(2);
    const [cutover, cap, limit] = m.records.listImpersonationRepairs.mock.calls[0] as number[];
    expect(cap).toBe(3);
    expect(limit).toBe(20);
    expect(cutover).toBeLessThan(Date.now());
    expect(m.push.mock.calls.map((c) => (c[0] as { body: unknown }).body)).toEqual([
      { checkId: 'c1' },
      { checkId: 'c2' },
    ]);
  });

  it('a failed push is logged and never thrown', async () => {
    m.push.mockRejectedValue(new Error('queue down'));
    await expect(im.enqueueImpersonation('c1')).resolves.toBeUndefined();
    expect(logs.some((l) => l.includes('not queued check=c1'))).toBe(true);
  });
});

// ---------- Report impersonation ----------

describe('reportImpersonation', () => {
  const report = (reason: unknown = REASON) => im.reportImpersonation(ISSUE, AGENT, reason);
  const inserted = () => m.records.insertFactor.mock.calls[0]?.[0] as Factor | undefined;

  it('an open check: a denied agent_report factor, the check denied, the ledger, the queue', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check({ status: 'open', tier: 'elevated' }));
    const r = await report();
    expect(r).toMatchObject({ ok: true, tone: 'error' });
    expect(inserted()).toMatchObject({ type: 'agent_report', status: 'denied', slot: 1 });
    expect(m.records.denyCheck).toHaveBeenCalledWith('c1', 30, expect.any(Number));
    const entry = byType('impersonation.reported')[0];
    expect(entry).toMatchObject({
      eventId: 'impersonation.reported:c1',
      actorAccountId: AGENT,
      data: {
        type: 'agent_report',
        reasonLength: REASON.length,
        previousStatus: 'open',
        previousTier: 'elevated',
        tier: 'critical',
      },
    });
    // The reason never reaches the ledger or the logs; it waits in KVS for the note.
    expect(JSON.stringify(m.ledger)).not.toContain('Caller knew');
    expect(logs.join('\n')).not.toContain('Caller knew');
    expect(m.store.get('impersonation-reason:c1')).toEqual({ reason: REASON });
    expect(m.push).toHaveBeenCalledWith({ body: { checkId: 'c1' } });
    expect(m.reconcileQuietly).toHaveBeenCalled();
  });

  it('a verified check can be reported: the report denies it', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check({ status: 'verified' }));
    expect(await report()).toMatchObject({ ok: true });
    expect(m.records.denyCheck).toHaveBeenCalled();
  });

  it('a locked check can be reported, and the entry says it was locked', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check({ status: 'locked' }));
    expect(await report()).toMatchObject({ ok: true });
    expect(byType('impersonation.reported')[0]?.data).toMatchObject({ previousStatus: 'locked' });
  });

  it.each([
    ['a completed request', { done: true }, 'open', 'This request is already completed.'],
    ['a denied check', { done: false }, 'denied', null],
    ['a withdrawn check', { done: false }, 'withdrawn', null],
  ] as const)('refuses %s', async (_, status, checkStatus, text) => {
    m.jira.getIssueStatus.mockResolvedValue({ name: 'X', ...status });
    m.records.getCheckByIssue.mockResolvedValue(check({ status: checkStatus }));
    const r = await report();
    expect(r).toMatchObject({ ok: false });
    if (text) expect(r).toMatchObject({ message: text });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
    expect(m.records.denyCheck).not.toHaveBeenCalled();
    expect(m.push).not.toHaveBeenCalled();
  });

  it.each([['four'], ['x'.repeat(501)], [42]])('refuses the reason %#', async (reason) => {
    m.records.getCheckByIssue.mockResolvedValue(check({ status: 'open' }));
    expect(await report(reason)).toMatchObject({ ok: false });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
  });

  it('refuses someone who cannot work the request', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check({ status: 'open' }));
    m.jira.canTransitionIssue.mockResolvedValue(false);
    expect(await report()).toMatchObject({ ok: false });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
  });

  it('a second report (the slot taken) changes nothing', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check({ status: 'open' }));
    m.records.insertFactor.mockRejectedValue(new Error('Duplicate entry'));
    expect(await report()).toMatchObject({
      ok: false,
      message: expect.stringContaining('already'),
    });
    expect(m.records.denyCheck).not.toHaveBeenCalled();
    expect(m.ledger).toEqual([]);
  });
});

// ---------- the number the caller gave ----------

describe('recordCallerNumber', () => {
  const record = (input: unknown = NUMBER) => im.recordCallerNumber(ISSUE, AGENT, input);
  const HASH = hashPhone(KEYS.hash, E164);

  beforeEach(() => {
    m.records.getCheckByIssue.mockResolvedValue(check({ status: 'open', tier: 'elevated' }));
  });

  it('stores only the keyed hash, and nothing in the ledger or logs carries the number', async () => {
    // A fixed time and counter ids: a random id or timestamp could hold "555" by chance.
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 14, 9, 30), toFake: ['Date'] });
    expect(await record()).toMatchObject({ ok: true, tone: 'success' });
    expect(m.callers.insertCallerNumber).toHaveBeenCalledWith(
      expect.objectContaining({
        checkId: 'c1',
        numberHash: HASH,
        recordedByRef: expect.any(String),
      }),
    );
    const everything = JSON.stringify([m.callers.insertCallerNumber.mock.calls, m.ledger, logs]);
    expect(everything).not.toMatch(/555|0178|2025550178/);
    expect(byType('caller_number.recorded')[0]?.data).toEqual({});
  });

  it('a recorded number queues one radar run for R2 (D63, Q2)', async () => {
    await record();
    expect(m.enqueueRadar).toHaveBeenCalledWith('caller_number', 'c1');
  });

  it('a different number from the one on file raises contact_mismatch (+20)', async () => {
    m.getPhoneOnFile.mockResolvedValue({ phoneHash: 'z'.repeat(64) });
    await record();
    expect(m.records.raiseSignal).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ key: 'contact_mismatch', points: 20 }),
      expect.any(Number),
    );
  });

  it('the number on file itself raises nothing', async () => {
    m.getPhoneOnFile.mockResolvedValue({ phoneHash: HASH });
    await record();
    expect(m.records.raiseSignal).not.toHaveBeenCalled();
  });

  it('a number used on another denied check raises number_impersonation (+40)', async () => {
    m.callers.countDeniedElsewhere.mockResolvedValue(1);
    await record();
    expect(m.callers.countDeniedElsewhere).toHaveBeenCalledWith(HASH, 'c1');
    expect(m.records.raiseSignal).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ key: 'number_impersonation', points: 40 }),
      expect.any(Number),
    );
  });

  it('the same number twice is a no-op; a sixth is refused', async () => {
    m.callers.hasCallerNumber.mockResolvedValueOnce(true);
    expect(await record()).toMatchObject({ ok: true, tone: 'information' });
    m.callers.countCallerNumbers.mockResolvedValue(5);
    expect(await record()).toMatchObject({ ok: false });
    expect(m.callers.insertCallerNumber).not.toHaveBeenCalled();
  });

  it('refuses before v008, on a check that is not open, a bad number and a missing key', async () => {
    m.isMigrationPending.mockResolvedValueOnce(true);
    expect(await record()).toEqual({ error: UPGRADE_PENDING_ACTION_TEXT });
    m.records.getCheckByIssue.mockResolvedValueOnce(check({ status: 'denied' }));
    expect(await record()).toMatchObject({ ok: false });
    expect(await record('not a number')).toMatchObject({ ok: false });
    m.getPhoneKeys.mockImplementationOnce(() => {
      throw new MissingCodeKeyError();
    });
    expect(await record()).toMatchObject({ ok: false, message: 'key missing' });
    expect(m.callers.insertCallerNumber).not.toHaveBeenCalled();
  });
});
