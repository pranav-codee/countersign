// The owner-check orchestration (finding 15): the order of writes, what is ledgered, and the
// rollbacks. SQL, the ledger, Jira, KVS and reconcile are mocked at their module boundaries.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CODE_TTL_MS, hashCode } from '../../src/core/codes';
import {
  appendEntry,
  verifyChain,
  type ChainHead,
  type LedgerRow,
  type LedgerStore,
} from '../../src/core/ledger';
import { defaultPolicy } from '../../src/core/policy';
import { reporterKey } from '../../src/core/reporterChange';
import type { Signal } from '../../src/core/types';
import type { LedgerEvent } from '../../src/forge/sql/ledger';
import type { Check, Factor } from '../../src/forge/sql/records';

const KEY = Buffer.alloc(32, 7);

const m = vi.hoisted(() => ({
  enqueueImpersonation: vi.fn(),
  records: {
    claimConfirmationClose: vi.fn(),
    claimOwnerCheckSlot: vi.fn(),
    denyCheck: vi.fn(),
    finishFactor: vi.fn(),
    getCheck: vi.fn(),
    getCheckByIssue: vi.fn(),
    getFactorByConfirmationIssueId: vi.fn(),
    getFactorByConfirmationKey: vi.fn(),
    insertFactor: vi.fn(),
    insertSignal: vi.fn(),
    issueFirstCode: vi.fn(),
    listFactors: vi.fn(),
    listSignals: vi.fn(),
    readPassMarks: vi.fn(),
    recordCodeOutcome: vi.fn(),
    reissueCode: vi.fn(),
    releaseFactorSlot: vi.fn(),
    releaseOwnerCheckSlot: vi.fn(),
    setCheckStatus: vi.fn(),
    setCheckScore: vi.fn(),
    setCheckStatusAtTier: vi.fn(),
    setFactorConfirmationIssue: vi.fn(),
  },
  writeLedger: vi.fn(),
  jira: {
    addInternalComment: vi.fn(),
    noteReason: vi.fn(),
    canTransitionIssue: vi.fn(),
    closeConfirmationRequest: vi.fn(),
    raiseConfirmationRequest: vi.fn(),
    setConfirmationProperty: vi.fn(),
  },
  getPolicy: vi.fn(),
  reconcileQuietly: vi.fn(),
  closeOne: vi.fn(),
  overrideOnCheck: vi.fn(),
  tellSecurityOwnerDenied: vi.fn(),
  calls: [] as string[],
}));

vi.mock('../../src/forge/sql/records', () => m.records);
vi.mock('../../src/forge/sql/overrides', () => ({ overrideOnCheck: m.overrideOnCheck }));
vi.mock('../../src/forge/override', () => ({
  tellSecurityOwnerDenied: m.tellSecurityOwnerDenied,
}));
vi.mock('../../src/forge/overrideEnd', () => ({ voidOverrides: vi.fn() }));
vi.mock('../../src/forge/sql/ledger', () => ({
  writeLedger: m.writeLedger,
  listRecordedForCheck: vi.fn(),
}));
vi.mock('../../src/forge/jira', () => ({
  ...m.jira,
  JiraError: class JiraError extends Error {
    constructor(
      what: string,
      readonly status: number,
    ) {
      super(what);
    }
  },
}));
vi.mock('../../src/forge/kvs/store', () => ({ getPolicy: m.getPolicy }));
vi.mock('../../src/forge/impersonation', () => ({
  enqueueImpersonation: m.enqueueImpersonation,
}));
vi.mock('../../src/forge/reconcile', () => ({
  reconcileQuietly: m.reconcileQuietly,
  closeOne: m.closeOne,
}));
vi.mock('../../src/forge/secrets', () => ({
  MISSING_KEY_MESSAGE: 'missing key',
  MissingCodeKeyError: class extends Error {},
  isCodeKeyPresent: () => true,
  getInstallKey: () => KEY,
}));
vi.mock('../../src/forge/sql/db', () => ({
  describeError: (e: unknown) => String(e),
  isDuplicateKey: (e: unknown) => /duplicate entry/i.test(String(e)),
}));

const oc = await import('../../src/forge/ownerCheck');
// The real closeOne, whose imports resolve to the mocks above (the claim and Jira's close).
const { closeOne } = await vi.importActual<typeof import('../../src/forge/reconcile')>(
  '../../src/forge/reconcile',
);

const ISSUE = { id: '1001', key: 'ITH-1' };
const SUBJECT = 'owner-1';
const AGENT = 'agent-1';

function check(over: Partial<Check> = {}): Check {
  return {
    id: 'c1',
    issueId: ISSUE.id,
    issueKey: ISSUE.key,
    projectId: '100',
    requestTypeId: '10',
    subjectAccountId: SUBJECT,
    subjectSource: 'created_event',
    category: 'authentication_reset',
    channel: 'portal',
    score: 0,
    tier: 'low',
    tierFloor: null,
    policyVersion: 1,
    status: 'open',
    ownerChecksSent: 0,
    createdAtMs: 1,
    updatedAtMs: 1,
    cantSignInAtMs: null,
    demo: false,
    ...over,
  };
}

function factor(over: Partial<Factor> = {}): Factor {
  return {
    id: 'f1',
    checkId: 'c1',
    type: 'owner_check',
    status: 'awaiting_owner',
    subjectAccountId: SUBJECT,
    confirmationIssueId: '2001',
    confirmationIssueKey: 'ITH-2',
    codeHash: null,
    codeExpiresAtMs: null,
    codesIssued: 0,
    attempts: 0,
    sentByAccountId: AGENT,
    expiresAtMs: null,
    createdAtMs: 1,
    updatedAtMs: 1,
    finishedAtMs: null,
    approverAccountId: null,
    slot: null,
    ...over,
  };
}

/** A factor whose current code is 123456. */
function withCode(over: Partial<Factor> = {}): Factor {
  const f = factor({ status: 'code_issued', codesIssued: 1, ...over });
  const hash = hashCode(
    KEY,
    { checkId: 'c1', factorId: f.id, subjectAccountId: SUBJECT },
    '123456',
  );
  return { ...f, codeHash: hash, codeExpiresAtMs: Date.now() + CODE_TTL_MS };
}

const ledgerIds = () => m.writeLedger.mock.calls.map((c) => (c[0] as { eventId: string }).eventId);

beforeEach(() => {
  vi.clearAllMocks();
  m.calls.length = 0;
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
  m.getPolicy.mockResolvedValue({
    ...defaultPolicy(),
    confirmation: { requestTypeId: '50', serviceDeskId: '1', projectId: '100' },
  });
  m.jira.canTransitionIssue.mockResolvedValue(true);
  m.jira.noteReason.mockResolvedValue('');
  m.records.readPassMarks.mockImplementation(() =>
    Promise.resolve({ lastPassedAtMs: Date.now(), reporterChanged: false, typeChanged: false }),
  );
  m.records.listSignals.mockResolvedValue([]);
  m.reconcileQuietly.mockResolvedValue(null);
  m.writeLedger.mockImplementation(async (e: { eventId: string }) => {
    m.calls.push(`ledger:${e.eventId}`);
  });
});

describe('D23: nobody verifies their own request', () => {
  it('startOwnerCheck by the subject is refused and the refusal is ledgered', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check());
    const r = await oc.startOwnerCheck(ISSUE, SUBJECT);
    expect(r).toMatchObject({ ok: false });
    expect(ledgerIds()[0]).toMatch(/^verify\.self_refused:c1:start_owner_check:/);
    expect(m.records.claimOwnerCheckSlot).not.toHaveBeenCalled();
  });

  it('withdraw by the subject is refused too (finding 20)', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check());
    const r = await oc.withdrawCheck(ISSUE, SUBJECT, 'changed my mind');
    expect(r).toMatchObject({ ok: false });
    expect(m.records.setCheckStatus).not.toHaveBeenCalled();
    expect(ledgerIds()[0]).toMatch(/^verify\.self_refused:c1:withdraw:/);
  });

  it('submitCode by the subject is refused', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check());
    expect(await oc.submitCode(ISSUE, SUBJECT, '123456')).toMatchObject({ ok: false });
    expect(m.records.recordCodeOutcome).not.toHaveBeenCalled();
  });
});

describe('startOwnerCheck rollbacks (findings 7, 18)', () => {
  beforeEach(() => {
    m.records.getCheckByIssue.mockResolvedValue(check());
    m.records.listFactors.mockResolvedValue([]);
    m.records.claimOwnerCheckSlot.mockResolvedValue(true);
    m.records.finishFactor.mockResolvedValue(true);
  });

  it('claims no count when the factor cannot be written (audit finding 9: factor first)', async () => {
    m.records.insertFactor.mockRejectedValue(new Error('sql'));
    await expect(oc.startOwnerCheck(ISSUE, AGENT)).rejects.toThrow('sql');
    expect(m.records.claimOwnerCheckSlot).not.toHaveBeenCalled();
    expect(m.records.releaseOwnerCheckSlot).not.toHaveBeenCalled();
    expect(m.reconcileQuietly).toHaveBeenCalled();
  });

  it('a failed raise voids the factor, releases the slot and ledgers owner_check.failed', async () => {
    m.records.insertFactor.mockResolvedValue(undefined);
    m.jira.raiseConfirmationRequest.mockRejectedValue(new Error('jira'));
    const r = await oc.startOwnerCheck(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: false });
    expect(m.records.finishFactor).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      'void',
      expect.any(Number),
    );
    expect(m.records.releaseOwnerCheckSlot).toHaveBeenCalled();
    expect(m.records.releaseFactorSlot).toHaveBeenCalled();
    expect(ledgerIds()[0]).toMatch(/^owner_check\.failed:/);
    expect(m.writeLedger.mock.calls[0]?.[0].data).toMatchObject({ stage: 'raise' });
  });

  it('a failed link records the key, notes and cancels the orphaned request', async () => {
    m.records.insertFactor.mockResolvedValue(undefined);
    m.jira.raiseConfirmationRequest.mockResolvedValue({ issueId: '2001', issueKey: 'ITH-2' });
    m.records.setFactorConfirmationIssue.mockResolvedValue(undefined);
    m.jira.setConfirmationProperty.mockRejectedValue(new Error('property'));
    const r = await oc.startOwnerCheck(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: false });
    expect(m.writeLedger.mock.calls[0]?.[0].data).toMatchObject({
      stage: 'link',
      confirmationIssueKey: 'ITH-2',
    });
    expect(m.jira.addInternalComment).toHaveBeenCalledWith('ITH-2', expect.any(String));
    expect(m.closeOne).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1' }),
      expect.objectContaining({ issueKey: 'ITH-2', outcome: 'other' }),
      AGENT,
    );
  });

  it('a successful start stores the response deadline and ledgers owner_check.sent', async () => {
    m.records.insertFactor.mockResolvedValue(undefined);
    m.jira.raiseConfirmationRequest.mockResolvedValue({ issueId: '2001', issueKey: 'ITH-2' });
    m.jira.setConfirmationProperty.mockResolvedValue(undefined);
    const before = Date.now();
    const r = await oc.startOwnerCheck(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: true });
    const inserted = m.records.insertFactor.mock.calls[0]?.[0] as Factor;
    expect(inserted.expiresAtMs).toBeGreaterThanOrEqual(before + 30 * 60_000);
    expect(ledgerIds()).toEqual([`owner_check.sent:${inserted.id}`]);
  });
});

// D59: the agent tools run the same function with the tool's origin. Mutation-checked: a guard
// that skipped D23 for tools, or asked the panel's permission check instead of the chain's
// answer, fails here.
describe('startOwnerCheck from an agent tool (D59)', () => {
  const toolOrigin = (allowed: boolean) => ({
    via: 'agent_tool' as const,
    canWork: vi.fn(() => Promise.resolve(allowed)),
  });

  beforeEach(() => {
    m.records.getCheckByIssue.mockResolvedValue(check());
    m.records.listFactors.mockResolvedValue([]);
    m.records.claimOwnerCheckSlot.mockResolvedValue(true);
    m.records.insertFactor.mockResolvedValue(undefined);
    m.jira.raiseConfirmationRequest.mockResolvedValue({ issueId: '2001', issueKey: 'ITH-2' });
    m.jira.setConfirmationProperty.mockResolvedValue(undefined);
  });

  it('D23 holds: the subject chatting is refused, and the refusal says via agent_tool (M)', async () => {
    const origin = toolOrigin(true);
    const r = await oc.startOwnerCheck(ISSUE, SUBJECT, origin);
    expect(r).toMatchObject({ ok: false });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
    expect(m.writeLedger.mock.calls[0]?.[0]).toMatchObject({
      eventType: 'verify.self_refused',
      actorAccountId: SUBJECT,
      data: { action: 'start_owner_check', via: 'agent_tool' },
    });
  });

  it("uses the chain's answer, not the panel's permission check (M)", async () => {
    const origin = toolOrigin(false);
    const r = await oc.startOwnerCheck(ISSUE, AGENT, origin);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('permission') });
    expect(origin.canWork).toHaveBeenCalledWith('ITH-1');
    expect(m.jira.canTransitionIssue).not.toHaveBeenCalled();
    expect(m.records.insertFactor).not.toHaveBeenCalled();
  });

  it('ledgers the send with the chatting agent as actor and via agent_tool', async () => {
    const r = await oc.startOwnerCheck(ISSUE, AGENT, toolOrigin(true));
    expect(r).toMatchObject({ ok: true });
    expect(m.writeLedger.mock.calls[0]?.[0]).toMatchObject({
      eventType: 'owner_check.sent',
      actorAccountId: AGENT,
      data: { via: 'agent_tool' },
    });
  });

  it('a panel send keeps the old ledger shape (no via)', async () => {
    await oc.startOwnerCheck(ISSUE, AGENT);
    expect(m.writeLedger.mock.calls[0]?.[0].data).not.toHaveProperty('via');
    expect(m.jira.canTransitionIssue).toHaveBeenCalledWith('ITH-1');
  });
});

// D68: the owner-seat scenario's send, as the app. Mutation-checked: dropping either the demo
// flag or the setup's own list from the guard fails a test here.
describe('startDemoOwnerCheck (D68)', () => {
  beforeEach(() => {
    m.records.listFactors.mockResolvedValue([]);
    m.records.claimOwnerCheckSlot.mockResolvedValue(true);
    m.records.insertFactor.mockResolvedValue(undefined);
    m.jira.raiseConfirmationRequest.mockResolvedValue({ issueId: '2001', issueKey: 'ITH-2' });
    m.jira.setConfirmationProperty.mockResolvedValue(undefined);
  });

  it('sends for a demo check the setup listed, as the app, via demo_setup', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check({ demo: true }));
    const r = await oc.startDemoOwnerCheck(ISSUE, [ISSUE.id]);
    expect(r).toMatchObject({ ok: true });
    expect(m.writeLedger.mock.calls[0]?.[0]).toMatchObject({
      eventType: 'owner_check.sent',
      actorAccountId: null,
      data: { via: 'demo_setup' },
    });
  });

  it('refuses a check that is not demo (M)', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check({ demo: false }));
    expect(await oc.startDemoOwnerCheck(ISSUE, [ISSUE.id])).toMatchObject({ ok: false });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
  });

  it('refuses an issue the setup did not create, even if its check is demo (M)', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check({ demo: true }));
    expect(await oc.startDemoOwnerCheck(ISSUE, ['other-issue'])).toMatchObject({ ok: false });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
  });

  it('D23 still refuses the subject entering a code on a demo check (M)', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check({ demo: true }));
    m.records.listFactors.mockResolvedValue([withCode()]);
    expect(await oc.submitCode(ISSUE, SUBJECT, '123456')).toMatchObject({ ok: false });
    expect(m.records.recordCodeOutcome).not.toHaveBeenCalled();
  });
});

describe('entering codes', () => {
  beforeEach(() => {
    m.records.getCheckByIssue.mockResolvedValue(check());
    m.records.recordCodeOutcome.mockResolvedValue(true);
  });

  it('a wrong code ledgers code.wrong with a deterministic id', async () => {
    m.records.listFactors.mockResolvedValue([withCode({ attempts: 0 })]);
    const r = await oc.submitCode(ISSUE, AGENT, '000000');
    expect(r).toMatchObject({ ok: false, tone: 'warning' });
    expect(ledgerIds()).toEqual(['code.wrong:f1:1']);
  });

  it('the third wrong code locks the factor, then reconcile reports the second lockout', async () => {
    m.records.listFactors.mockResolvedValue([withCode({ attempts: 2 })]);
    m.reconcileQuietly.mockResolvedValue({
      check: check({ status: 'locked', score: 40, tier: 'elevated' }),
      factors: [],
      signals: [],
      changed: true,
    });
    const r = await oc.submitCode(ISSUE, AGENT, '000000');
    expect(m.records.recordCodeOutcome.mock.calls[0]?.[1]).toMatchObject({
      status: 'locked',
      attempts: 3,
    });
    expect(ledgerIds()).toEqual(['factor.locked:f1']);
    expect(r).toMatchObject({ ok: false });
    expect((r as { message: string }).message).toContain('second lockout');
  });

  it('the right code passes and names the verified account', async () => {
    m.records.listFactors.mockResolvedValue([withCode()]);
    m.reconcileQuietly.mockResolvedValue({
      check: check({ status: 'verified' }),
      factors: [],
      signals: [],
      changed: true,
    });
    const r = await oc.submitCode(ISSUE, AGENT, '123456');
    expect(r).toMatchObject({ ok: true, verifiedAccountId: SUBJECT });
    expect(ledgerIds()).toEqual(['factor.passed:f1']);
  });

  it.each([
    ['reporter', { reporterChanged: true, typeChanged: false }, 'reporter is no longer'],
    ['type', { reporterChanged: false, typeChanged: true }, 'request type back'],
  ])(
    'a changed %s: the code counts, but nothing says to reset anything (D82)',
    async (_n, marks, text) => {
      m.records.listFactors.mockResolvedValue([withCode()]);
      m.records.readPassMarks.mockResolvedValue({ lastPassedAtMs: Date.now(), ...marks });
      m.reconcileQuietly.mockResolvedValue({
        check: check({ status: 'verified' }),
        factors: [],
        signals: [],
        changed: true,
      });
      const r = await oc.submitCode(ISSUE, AGENT, '123456');
      expect(r).toMatchObject({
        ok: true,
        tone: 'warning',
        message: expect.stringContaining(text),
      });
      expect(r).not.toHaveProperty('verifiedAccountId');
    },
  );

  it('refuses any code once a factor was denied', async () => {
    m.records.listFactors.mockResolvedValue([factor({ status: 'denied' }), withCode({ id: 'f2' })]);
    expect(await oc.submitCode(ISSUE, AGENT, '123456')).toMatchObject({ ok: false });
    expect(m.records.recordCodeOutcome).not.toHaveBeenCalled();
  });
});

describe('"This wasn\'t me" ordering (finding 3)', () => {
  beforeEach(() => {
    m.records.getFactorByConfirmationKey.mockResolvedValue(withCode());
    m.records.getCheck.mockResolvedValue(check());
    m.records.denyCheck.mockImplementation(async () => {
      m.calls.push('denyCheck');
      return true;
    });
    m.records.finishFactor.mockImplementation(async () => {
      m.calls.push('finishFactor');
      return true;
    });
  });

  it('denies the check first, then the factor, then the ledger, then reconciles', async () => {
    const r = await oc.denyAsOwner('ITH-2', SUBJECT);
    expect(r).toMatchObject({ ok: true });
    expect(m.calls).toEqual(['denyCheck', 'finishFactor', 'ledger:check.denied:c1']);
    // Step 6: the impersonation response is queued once the denial is recorded.
    expect(m.enqueueImpersonation).toHaveBeenCalledWith('c1');
    expect(m.reconcileQuietly).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ actorAccountId: SUBJECT }),
    );
  });

  it('still reconciles when a later write fails, leaving the check denied', async () => {
    m.records.finishFactor.mockRejectedValue(new Error('sql'));
    await expect(oc.denyAsOwner('ITH-2', SUBJECT)).rejects.toThrow('sql');
    expect(m.calls).toEqual(['denyCheck']);
    expect(m.reconcileQuietly).toHaveBeenCalled();
  });

  it('only the subject can deny', async () => {
    expect(await oc.denyAsOwner('ITH-2', 'someone-else')).toHaveProperty('error');
    expect(m.records.denyCheck).not.toHaveBeenCalled();
    expect(m.enqueueImpersonation).not.toHaveBeenCalled();
  });
});

describe('cancelOwnerCheck (D26)', () => {
  it('voids the waiting factor and ledgers the reason', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check());
    m.records.listFactors.mockResolvedValue([factor()]);
    m.records.finishFactor.mockResolvedValue(true);
    const r = await oc.cancelOwnerCheck(ISSUE, AGENT, 'owner is on leave');
    expect(r).toMatchObject({ ok: true });
    expect(m.writeLedger.mock.calls[0]?.[0]).toMatchObject({
      eventId: 'factor.voided:f1',
      eventType: 'owner_check.cancelled',
      data: { factorId: 'f1', reasonLength: 17 },
    });
    // D84 (audit C15): the text goes to the request, never into the ledger.
    expect(JSON.stringify(m.writeLedger.mock.calls)).not.toContain('on leave');
    expect(m.jira.noteReason).toHaveBeenCalledWith(
      'ITH-1',
      'The owner check was cancelled',
      'owner is on leave',
    );
  });

  it('needs a reason', async () => {
    expect(await oc.cancelOwnerCheck(ISSUE, AGENT, ' ')).toMatchObject({ ok: false });
    expect(m.records.getCheckByIssue).not.toHaveBeenCalled();
  });
});

describe('withdrawCheck keeps the reason out of the ledger (D84, audit C15)', () => {
  const TEXT = 'Olivia Martin, olivia@example.com, is ill';

  it('stores the length and comments the text', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check());
    m.records.listFactors.mockResolvedValue([]);
    m.records.setCheckStatus.mockResolvedValue(true);
    expect(await oc.withdrawCheck(ISSUE, AGENT, TEXT)).toMatchObject({ ok: true });
    expect(m.writeLedger.mock.calls.at(-1)?.[0]).toMatchObject({
      eventType: 'check.withdrawn',
      data: { reasonLength: TEXT.length },
    });
    expect(JSON.stringify(m.writeLedger.mock.calls)).not.toMatch(/Olivia|example\.com|is ill/);
    expect(m.jira.noteReason).toHaveBeenCalledWith('ITH-1', 'The check was withdrawn', TEXT);
  });

  it('says so when the comment could not be added', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check());
    m.records.listFactors.mockResolvedValue([]);
    m.records.setCheckStatus.mockResolvedValue(true);
    m.jira.noteReason.mockResolvedValue(" Your reason couldn't be saved on the request.");
    expect(await oc.withdrawCheck(ISSUE, AGENT, TEXT)).toMatchObject({
      ok: true,
      message: expect.stringContaining("couldn't be saved"),
    });
  });
});

describe('a confirmation request pointed at someone else (D29)', () => {
  it('voids the factor, ledgers who did it and adds the tamper signal once', async () => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(factor());
    m.records.getCheck.mockResolvedValue(check());
    m.records.finishFactor.mockResolvedValue(true);
    const ok = await oc.onConfirmationReporterChanged('2001', 'mallory', '777', 'mallory-id');
    expect(ok).toBe(true);
    expect(m.writeLedger.mock.calls[0]?.[0]).toMatchObject({
      eventId: `confirmation.tampered:f1:${reporterKey('mallory-id', '777')}`,
      actorAccountId: 'mallory',
      data: { changelogId: '777' },
    });
    expect(m.records.insertSignal).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ key: 'confirmation_tampered', points: 30 }),
      expect.any(Number),
    );
  });
});

describe('one reporter edit, several changelogs, handled at once (1.1.1, ITH-23)', () => {
  /** Lets other pending work run, so two calls interleave between their reads and writes. */
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const NEW_REPORTER = 'mallory-id';

  let rows: LedgerRow[];
  let factorStatus: Factor['status'];
  let signals: Map<string, Signal>;
  let closeClaimedAt: number | null;
  let jiraClosed: boolean;
  let jiraCloseCalls: number;

  // Enforces what the ledger table enforces: seq is the primary key, event_id is unique.
  const store: LedgerStore = {
    async readHead(): Promise<ChainHead | null> {
      await tick();
      const last = rows.reduce<LedgerRow | null>((a, r) => (!a || r.seq > a.seq ? r : a), null);
      return last ? { seq: last.seq, hash: last.hash } : null;
    },
    async insert(row) {
      await tick();
      if (rows.some((r) => r.seq === row.seq || r.eventId === row.eventId)) return 'duplicate';
      rows.push(row);
      return 'inserted';
    },
    async eventExists(eventId) {
      return rows.some((r) => r.eventId === eventId);
    },
  };

  const count = (type: string) => rows.filter((r) => r.eventType === type).length;
  const chainOk = () => {
    const sorted = [...rows].sort((a, b) => a.seq - b.seq);
    expect(sorted.map((r) => r.seq)).toEqual(sorted.map((_, i) => i + 1));
    expect(verifyChain(sorted).ok).toBe(true);
  };

  beforeEach(() => {
    rows = [];
    factorStatus = 'awaiting_owner';
    signals = new Map();
    closeClaimedAt = null;
    jiraClosed = false;
    jiraCloseCalls = 0;
    // Each call reads the factor as it was when the job started, as the real jobs did.
    m.records.getFactorByConfirmationIssueId.mockImplementation(async () => factor());
    m.records.getCheck.mockResolvedValue(check());
    m.records.finishFactor.mockImplementation(
      async (_id: string, from: readonly Factor['status'][], to: Factor['status']) => {
        await tick();
        if (!from.includes(factorStatus)) return false;
        factorStatus = to;
        return true;
      },
    );
    m.records.insertSignal.mockImplementation(async (_c: string, sig: Signal) => {
      await tick();
      if (signals.has(sig.key)) return false;
      signals.set(sig.key, sig);
      return true;
    });
    m.records.claimConfirmationClose.mockImplementation(
      async (_f: string, now: number, staleMs: number) => {
        await tick();
        if (closeClaimedAt !== null && closeClaimedAt >= now - staleMs) return false;
        closeClaimedAt = now;
        return true;
      },
    );
    m.jira.closeConfirmationRequest.mockImplementation(async () => {
      jiraCloseCalls += 1;
      await tick();
      if (jiraClosed) return { ok: false, reason: 'no_transition', status: null };
      jiraClosed = true;
      return { ok: true, transitionId: '5' };
    });
    m.writeLedger.mockImplementation(async (e: LedgerEvent) => {
      await appendEntry(
        store,
        {
          eventId: e.eventId ?? 'random',
          checkId: e.checkId,
          issueId: e.issueId,
          eventType: e.eventType,
          actorAccountId: e.actorAccountId,
          data: e.data,
          createdAtMs: Date.now(),
        },
        { sleep: tick },
      );
    });
    // Reconcile as far as this flow needs it: close the finished confirmation request unless
    // the ledger already records the outcome, through the real closeOne and its claim.
    m.reconcileQuietly.mockImplementation(
      async (_checkId: string, opts: { closeConfirmations?: boolean; actorAccountId?: string }) => {
        const recorded = rows.some(
          (r) =>
            r.eventType === 'confirmation.closed' || r.eventType === 'confirmation.close_failed',
        );
        if (opts.closeConfirmations && factorStatus === 'void' && !recorded) {
          await closeOne(
            check(),
            { factorId: 'f1', issueKey: 'ITH-2', outcome: 'other' },
            opts.actorAccountId ?? null,
          );
        }
        return {
          check: check({ score: 30, tier: 'elevated' }),
          factors: [],
          signals: [],
          changed: true,
        };
      },
    );
  });

  it('two at once record each fact exactly once, and the chain stays valid', async () => {
    await Promise.all([
      oc.onConfirmationReporterChanged('2001', 'mallory', '777', NEW_REPORTER),
      oc.onConfirmationReporterChanged('2001', 'mallory', '778', NEW_REPORTER),
    ]);
    expect(count('confirmation.tampered')).toBe(1);
    expect(count('factor.voided')).toBe(1);
    expect(signals.size).toBe(1);
    expect(count('check.rescored')).toBe(1);
    expect(jiraCloseCalls).toBe(1);
    expect(count('confirmation.closed')).toBe(1);
    expect(count('confirmation.close_failed')).toBe(0);
    expect(factorStatus).toBe('void');
    chainOk();
  });

  it('a later delivery adds nothing; a change to another account is recorded once more', async () => {
    await Promise.all([
      oc.onConfirmationReporterChanged('2001', 'mallory', '777', NEW_REPORTER),
      oc.onConfirmationReporterChanged('2001', 'mallory', '778', NEW_REPORTER),
    ]);
    const before = rows.length;
    await oc.onConfirmationReporterChanged('2001', 'mallory', '779', NEW_REPORTER);
    expect(rows.length).toBe(before);

    await oc.onConfirmationReporterChanged('2001', 'mallory', '780', 'eve-id');
    expect(count('confirmation.tampered')).toBe(2);
    expect(count('check.rescored')).toBe(1);
    expect(jiraCloseCalls).toBe(1);
    chainOk();
  });

  it('a change back to the owner is recorded once and undoes nothing', async () => {
    await oc.onConfirmationReporterChanged('2001', 'mallory', '777', NEW_REPORTER);
    await Promise.all([
      oc.onConfirmationReporterChanged('2001', 'mallory', '781', SUBJECT),
      oc.onConfirmationReporterChanged('2001', 'mallory', '782', SUBJECT),
    ]);
    expect(count('confirmation.restored')).toBe(1);
    expect(rows.find((r) => r.eventType === 'confirmation.restored')?.eventId).toBe(
      `confirmation.restored:f1:${reporterKey(SUBJECT, null)}`,
    );
    expect(factorStatus).toBe('void');
    expect(signals.size).toBe(1);
    expect(count('confirmation.tampered')).toBe(1);
    chainOk();
  });
});

describe('step 4: the owner flow never reaches a manager approval (5.4)', () => {
  const approval = factor({
    type: 'manager_approval',
    status: 'awaiting_approver',
    approverAccountId: 'manager-1',
    slot: 1,
  });

  beforeEach(() => {
    m.records.getFactorByConfirmationKey.mockResolvedValue(approval);
    m.records.getCheck.mockResolvedValue(check());
  });

  it.each([
    ['confirm', () => oc.confirmAsOwner('ITH-2', 'manager-1')],
    ['getNewCode', () => oc.newCodeAsOwner('ITH-2', 'manager-1')],
    ['deny', () => oc.denyAsOwner('ITH-2', 'manager-1')],
    ['confirm, as the subject', () => oc.confirmAsOwner('ITH-2', SUBJECT)],
    ['deny, as the subject', () => oc.denyAsOwner('ITH-2', SUBJECT)],
  ])('%s refuses it', async (_name, run) => {
    expect(await run()).toEqual({ error: 'This request is not an owner check.' });
    expect(m.records.issueFirstCode).not.toHaveBeenCalled();
    expect(m.records.reissueCode).not.toHaveBeenCalled();
    expect(m.records.denyCheck).not.toHaveBeenCalled();
    expect(m.records.finishFactor).not.toHaveBeenCalled();
    expect(m.writeLedger).not.toHaveBeenCalled();
  });

  it('getOwnerView shows nothing of the owner flow for it', async () => {
    const v = await oc.getOwnerView('ITH-2', SUBJECT);
    expect(v).toMatchObject({ kind: 'owner', view: 'none', actions: { canConfirm: false } });
    expect(m.reconcileQuietly).not.toHaveBeenCalled();
  });

  it('D29 compares a reporter change with the approver, not the subject', async () => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(approval);
    m.records.finishFactor.mockResolvedValue(true);
    // Pointed back at the approver: recorded as restored, nothing voided.
    await oc.onConfirmationReporterChanged('2001', 'mallory', '777', 'manager-1');
    expect(m.writeLedger.mock.calls[0]?.[0]).toMatchObject({ eventType: 'confirmation.restored' });
    expect(m.records.finishFactor).not.toHaveBeenCalled();
    // Pointed at the subject: for an approval that is tampering.
    await oc.onConfirmationReporterChanged('2001', 'mallory', '778', SUBJECT);
    expect(m.records.finishFactor).toHaveBeenCalledWith(
      'f1',
      expect.arrayContaining(['awaiting_approver']),
      'void',
      expect.any(Number),
    );
    expect(m.records.insertSignal).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ key: 'confirmation_tampered' }),
      expect.any(Number),
    );
  });
});

describe('two concurrent sends (audit finding 9)', () => {
  beforeEach(() => {
    m.records.getCheckByIssue.mockResolvedValue(check());
    m.records.claimOwnerCheckSlot.mockResolvedValue(true);
    m.records.finishFactor.mockResolvedValue(true);
    m.jira.raiseConfirmationRequest.mockResolvedValue({ issueId: '2001', issueKey: 'ITH-2' });
    m.jira.setConfirmationProperty.mockResolvedValue(undefined);
  });

  it('takes the first free owner slot', async () => {
    m.records.listFactors.mockResolvedValue([]);
    m.records.insertFactor.mockResolvedValue(undefined);
    await oc.startOwnerCheck(ISSUE, AGENT);
    expect((m.records.insertFactor.mock.calls[0]?.[0] as Factor).slot).toBe(1);
  });

  it('only one of two sends from the same read goes out: the unique slot refuses the other', async () => {
    // Both read no owner check; the shared fake index lets the first factor take slot 1 only once.
    m.records.listFactors.mockResolvedValue([]);
    const taken = new Set<string>();
    m.records.insertFactor.mockImplementation((f: Factor) => {
      const key = `${f.checkId}|${f.type}|${String(f.slot)}`;
      if (f.slot !== null && taken.has(key)) {
        return Promise.reject(
          new Error(`Duplicate entry '${key}' for key 'uq_factors_check_type_slot'`),
        );
      }
      taken.add(key);
      return Promise.resolve();
    });
    const [a, b] = await Promise.all([
      oc.startOwnerCheck(ISSUE, AGENT),
      oc.startOwnerCheck(ISSUE, 'agent-2'),
    ]);
    const ok = (r: unknown) => (r as { ok?: boolean }).ok === true;
    expect([ok(a), ok(b)].sort()).toEqual([false, true]);
    const refused = ok(a) ? b : a;
    expect(JSON.stringify(refused)).toContain('Someone else just changed this check');
    expect(m.jira.raiseConfirmationRequest).toHaveBeenCalledTimes(1);
    expect(m.records.claimOwnerCheckSlot).toHaveBeenCalledTimes(1);
  });

  it('a lost count claim voids the factor, gives the slot back and raises nothing', async () => {
    m.records.listFactors.mockResolvedValue([]);
    m.records.insertFactor.mockResolvedValue(undefined);
    m.records.claimOwnerCheckSlot.mockResolvedValue(false);
    const r = await oc.startOwnerCheck(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: false });
    const id = (m.records.insertFactor.mock.calls[0]?.[0] as Factor).id;
    expect(m.records.finishFactor).toHaveBeenCalledWith(
      id,
      expect.anything(),
      'void',
      expect.any(Number),
    );
    expect(m.records.releaseFactorSlot).toHaveBeenCalledWith(id, expect.any(Number));
    expect(m.records.releaseOwnerCheckSlot).not.toHaveBeenCalled();
    expect(m.jira.raiseConfirmationRequest).not.toHaveBeenCalled();
    expect(ledgerIds()).toEqual([`owner_check.failed:${id}`]);
  });

  it('the second owner check takes slot 2 after the first one finished', async () => {
    m.records.getCheckByIssue.mockResolvedValue(check({ ownerChecksSent: 1 }));
    m.records.listFactors.mockResolvedValue([
      { type: 'owner_check', status: 'locked_out', slot: 1 } as unknown as Factor,
    ]);
    m.records.insertFactor.mockResolvedValue(undefined);
    await oc.startOwnerCheck(ISSUE, AGENT);
    expect((m.records.insertFactor.mock.calls[0]?.[0] as Factor).slot).toBe(2);
  });
});
