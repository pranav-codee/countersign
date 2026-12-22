// Manager approval and "Caller can't sign in" (step 4): sending, the separation rules on the
// server, the rollbacks, the approver's answers and the type dispatch. SQL, the ledger, Jira,
// KVS and reconcile are mocked at their module boundaries.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UPGRADE_PENDING_ACTION_TEXT } from '../../src/core/panelView';
import { defaultPolicy } from '../../src/core/policy';
import type { Check, Factor } from '../../src/forge/sql/records';

const m = vi.hoisted(() => ({
  enqueueImpersonation: vi.fn(),
  onePersonMayPlayAll: vi.fn(),
  records: {
    answerManagerApproval: vi.fn(),
    denyCheck: vi.fn(),
    finishFactor: vi.fn(),
    getCheck: vi.fn(),
    getCheckByIssue: vi.fn(),
    getFactorByConfirmationKey: vi.fn(),
    insertFactor: vi.fn(),
    listFactors: vi.fn(),
    listSignals: vi.fn(),
    raiseSignal: vi.fn(),
    releaseFactorSlot: vi.fn(),
    setCantSignIn: vi.fn(),
    setFactorConfirmationIssue: vi.fn(),
  },
  writeLedger: vi.fn(),
  jira: {
    addInternalComment: vi.fn(),
    noteReason: vi.fn(),
    canTransitionIssue: vi.fn(),
    getDisplayName: vi.fn(),
    getIssueFacts: vi.fn(),
    postAddCustomer: vi.fn(),
    postConfirmationRequest: vi.fn(),
    setConfirmationProperty: vi.fn(),
  },
  directory: { getDirectoryEntry: vi.fn(), getDirectoryTimes: vi.fn() },
  getPolicy: vi.fn(),
  reconcileQuietly: vi.fn(),
  closeOne: vi.fn(),
  isMigrationPending: vi.fn(),
}));

vi.mock('../../src/forge/sql/records', () => m.records);
vi.mock('../../src/forge/kvs/demo', () => ({ onePersonMayPlayAll: m.onePersonMayPlayAll }));
vi.mock('../../src/forge/sql/ledger', () => ({
  writeLedger: m.writeLedger,
  storedActor: (id: string | null) =>
    Promise.resolve(id ? `ref:0b6a3c1e-2f4d-4a5b-8c7d-${id.padStart(12, '0')}` : null),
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
vi.mock('../../src/forge/sql/directory', () => m.directory);
vi.mock('../../src/forge/kvs/store', () => ({ getPolicy: m.getPolicy }));
vi.mock('../../src/forge/impersonation', () => ({
  enqueueImpersonation: m.enqueueImpersonation,
}));
vi.mock('../../src/forge/reconcile', () => ({
  reconcileQuietly: m.reconcileQuietly,
  closeOne: m.closeOne,
}));
vi.mock('../../src/forge/schema', () => ({ isMigrationPending: m.isMigrationPending }));
vi.mock('../../src/forge/sql/migrations', () => ({
  FACTOR_STATUS_WIDTH_MIGRATION: 'v007_factors_status_width',
}));
vi.mock('../../src/forge/sql/db', () => ({
  describeError: (e: unknown) => String(e),
  isDuplicateKey: (e: unknown) => String(e).includes('Duplicate entry'),
}));

const ap = await import('../../src/forge/approval');

const ISSUE = { id: '1001', key: 'ITH-52' };
const SUBJECT = 'olivia';
const MANAGER = 'max';
const AGENT = 'agent';
const DAY = 24 * 60 * 60 * 1000;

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
    channel: 'phone',
    score: 30,
    tier: 'elevated',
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

function approval(over: Partial<Factor> = {}): Factor {
  return {
    id: 'a1',
    checkId: 'c1',
    type: 'manager_approval',
    status: 'awaiting_approver',
    subjectAccountId: SUBJECT,
    confirmationIssueId: '2001',
    confirmationIssueKey: 'ITH-60',
    codeHash: null,
    codeExpiresAtMs: null,
    codesIssued: 0,
    attempts: 0,
    sentByAccountId: AGENT,
    expiresAtMs: Date.now() + 30 * 60_000,
    createdAtMs: 1,
    updatedAtMs: 1,
    finishedAtMs: null,
    approverAccountId: MANAGER,
    slot: 1,
    ...over,
  };
}

type Entry = { eventId: string; eventType: string; actorAccountId: string | null; data: object };
const entries = () => m.writeLedger.mock.calls.map((c) => c[0] as Entry);
const types = () => entries().map((e) => e.eventType);
let logs: string[];

beforeEach(() => {
  vi.clearAllMocks();
  logs = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
  m.getPolicy.mockResolvedValue({
    ...defaultPolicy(),
    confirmation: { requestTypeId: '50', serviceDeskId: '1', projectId: '100' },
  });
  m.jira.canTransitionIssue.mockResolvedValue(true);
  m.jira.noteReason.mockResolvedValue('');
  m.jira.getIssueFacts.mockResolvedValue({ creatorId: SUBJECT });
  m.jira.postConfirmationRequest.mockResolvedValue({
    status: 201,
    body: JSON.stringify({ issueId: '2001', issueKey: 'ITH-60' }),
  });
  m.jira.postAddCustomer.mockResolvedValue({ status: 204, body: '' });
  m.jira.getDisplayName.mockResolvedValue('Olivia Owner');
  m.directory.getDirectoryEntry.mockResolvedValue({
    accountId: SUBJECT,
    managerAccountId: MANAGER,
    privileged: false,
  });
  m.directory.getDirectoryTimes.mockResolvedValue({ managerSetAtMs: null, phoneSetAtMs: null });
  m.records.getCheckByIssue.mockResolvedValue(check());
  m.records.getCheck.mockResolvedValue(check());
  m.records.listFactors.mockResolvedValue([]);
  m.records.listSignals.mockResolvedValue([]);
  m.records.finishFactor.mockResolvedValue(true);
  m.records.answerManagerApproval.mockResolvedValue(true);
  m.records.setCantSignIn.mockResolvedValue(true);
  m.records.denyCheck.mockResolvedValue(true);
  m.reconcileQuietly.mockResolvedValue(null);
  m.records.insertFactor.mockResolvedValue(undefined);
  m.records.raiseSignal.mockResolvedValue(false);
  m.jira.setConfirmationProperty.mockResolvedValue(undefined);
  m.onePersonMayPlayAll.mockResolvedValue(false);
  m.isMigrationPending.mockResolvedValue(false);
});

describe('sendManagerApproval before v007 has run (D54)', () => {
  it('refuses with the upgrade-pending text, before any read, send or ledger entry', async () => {
    m.isMigrationPending.mockResolvedValue(true);
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    expect(r).toEqual({ error: UPGRADE_PENDING_ACTION_TEXT });
    expect(m.isMigrationPending).toHaveBeenCalledWith('v007_factors_status_width');
    expect(m.records.getCheckByIssue).not.toHaveBeenCalled();
    expect(m.records.insertFactor).not.toHaveBeenCalled();
    expect(m.jira.postAddCustomer).not.toHaveBeenCalled();
    expect(m.jira.postConfirmationRequest).not.toHaveBeenCalled();
    expect(m.writeLedger).not.toHaveBeenCalled();
    expect(logs).toContain(
      'sendManagerApproval refused: database upgrade pending: v007_factors_status_width',
    );
  });

  it('sends once the migration has run', async () => {
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: true });
    expect(m.records.insertFactor).toHaveBeenCalledOnce();
  });
});

describe('sendManagerApproval', () => {
  it("raises the request on the manager's behalf and ledgers the send with a ref", async () => {
    const before = Date.now();
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: true, tone: 'success' });
    const inserted = m.records.insertFactor.mock.calls[0]?.[0] as Factor;
    expect(inserted).toMatchObject({
      type: 'manager_approval',
      status: 'awaiting_approver',
      subjectAccountId: SUBJECT,
      approverAccountId: MANAGER,
      sentByAccountId: AGENT,
      slot: 1,
    });
    // The same response window as owner checks (Q1).
    expect(inserted.expiresAtMs).toBeGreaterThanOrEqual(before + 30 * 60_000);
    const raised = m.jira.postConfirmationRequest.mock.calls[0]?.[0] as {
      onBehalfOf: string;
      text: { summary: string; field: string };
    };
    expect(raised.onBehalfOf).toBe(MANAGER);
    expect(raised.text.summary).toBe('Countersign: your approval is needed (ITH-52)');
    expect(m.jira.setConfirmationProperty).toHaveBeenCalledWith('ITH-60', {
      v: 1,
      checkId: 'c1',
      factorId: inserted.id,
    });
    const sent = entries().find((e) => e.eventType === 'manager_approval.sent');
    expect(sent).toMatchObject({
      eventId: `manager_approval.sent:${inserted.id}`,
      actorAccountId: AGENT,
      data: { factorId: inserted.id, confirmationIssueKey: 'ITH-60', number: 1 },
    });
    expect(JSON.stringify(sent?.data)).not.toContain(`"${MANAGER}"`);
    expect((sent?.data as { approver: string }).approver).toMatch(/^ref:/);
    expect(logs.join('\n')).not.toMatch(/olivia|max\b|agent\b/);
  });

  it.each([
    ['the agent is the manager on file (D34)', { agent: MANAGER }, 'approver_is_sender'],
    ['the manager raised the original request', { creator: MANAGER }, 'approver_is_creator'],
    ['there is no manager on file (D35)', { manager: null }, 'no_manager'],
    ['the check is verified', { status: 'verified' as const }, 'check_verified'],
  ])('refuses when %s, and ledgers approval.refused', async (_name, over, reason) => {
    const o = over as {
      agent?: string;
      creator?: string;
      manager?: null;
      status?: Check['status'];
    };
    if (o.creator) m.jira.getIssueFacts.mockResolvedValue({ creatorId: o.creator });
    if (o.manager === null) m.directory.getDirectoryEntry.mockResolvedValue(null);
    if (o.status) m.records.getCheckByIssue.mockResolvedValue(check({ status: o.status }));
    const r = await ap.sendManagerApproval(ISSUE, o.agent ?? AGENT);
    expect(r).toMatchObject({ ok: false });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
    expect(m.jira.postAddCustomer).not.toHaveBeenCalled();
    expect(m.jira.postConfirmationRequest).not.toHaveBeenCalled();
    const refused = entries().find((e) => e.eventType === 'approval.refused');
    expect(refused?.data).toEqual({ type: 'manager_approval', action: 'send', reason });
    expect(refused?.eventId).toMatch(new RegExp(`^approval\\.refused:c1:send:${reason}:\\d+$`));
  });

  it('refuses the subject with D23, before reading anything else', async () => {
    const r = await ap.sendManagerApproval(ISSUE, SUBJECT);
    expect(r).toMatchObject({ ok: false });
    expect(types()).toEqual(['verify.self_refused']);
    expect(m.records.listFactors).not.toHaveBeenCalled();
  });

  it('allows at most two, and none while one waits', async () => {
    m.records.listFactors.mockResolvedValue([approval()]);
    expect(await ap.sendManagerApproval(ISSUE, AGENT)).toMatchObject({ ok: false });
    m.records.listFactors.mockResolvedValue([
      approval({ id: 'a1', status: 'expired', slot: 1 }),
      approval({ id: 'a2', status: 'void', slot: 2 }),
    ]);
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    expect(r).toMatchObject({
      ok: false,
      message: expect.stringContaining('Both manager approvals'),
    });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
  });

  it("audit C12: on a demo check in a real account's name, the manager can't send to themselves (M)", async () => {
    m.records.getCheckByIssue.mockResolvedValue(check({ demo: true }));
    expect(await ap.sendManagerApproval(ISSUE, MANAGER)).toMatchObject({ ok: false });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
    m.onePersonMayPlayAll.mockResolvedValue(true);
    expect(await ap.sendManagerApproval(ISSUE, MANAGER)).toMatchObject({ ok: true });
  });

  it('audit C12: a manager the demo loader wrote counts as set today on a real request (M)', async () => {
    const entry = { accountId: SUBJECT, managerAccountId: MANAGER, privileged: false };
    m.directory.getDirectoryEntry.mockResolvedValue({ ...entry, source: 'demo' });
    await ap.sendManagerApproval(ISSUE, AGENT);
    expect(m.records.raiseSignal).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ key: 'manager_recently_changed', points: 30 }),
      expect.any(Number),
    );
    m.records.raiseSignal.mockClear();
    m.records.getCheckByIssue.mockResolvedValue(check({ demo: true }));
    await ap.sendManagerApproval(ISSUE, AGENT);
    expect(m.records.raiseSignal).not.toHaveBeenCalled();
  });

  it('fails closed when it cannot read who raised the request', async () => {
    m.jira.getIssueFacts.mockRejectedValue(new Error('HTTP 503'));
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: false });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
  });

  it('tells the agent when another click claimed the slot first', async () => {
    m.records.insertFactor.mockRejectedValue(new Error("Duplicate entry 'c1-...' for key"));
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('Someone else') });
    // D53: nobody is made a customer for a send that never claimed its slot.
    expect(m.jira.postAddCustomer).not.toHaveBeenCalled();
    expect(m.jira.postConfirmationRequest).not.toHaveBeenCalled();
  });

  it('on a refused raise: voids, releases the slot, and ledgers the status and key only', async () => {
    m.jira.postConfirmationRequest.mockResolvedValue({
      status: 400,
      body: JSON.stringify({
        errorMessage: 'Max Manager is not a customer of this service project',
        i18nErrorMessage: { i18nKey: 'sd.request.create.error.notcustomer' },
      }),
    });
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('HTTP 400') });
    const id = (m.records.insertFactor.mock.calls[0]?.[0] as Factor).id;
    expect(m.records.finishFactor).toHaveBeenCalledWith(
      id,
      ['awaiting_approver'],
      'void',
      expect.any(Number),
    );
    expect(m.records.releaseFactorSlot).toHaveBeenCalledWith(id, expect.any(Number));
    const failed = entries().find((e) => e.eventType === 'manager_approval.failed');
    expect(failed).toMatchObject({
      eventId: `manager_approval.failed:${id}`,
      data: { stage: 'raise', status: 400, i18nKey: 'sd.request.create.error.notcustomer' },
    });
    const everything = JSON.stringify(entries()) + logs.join('\n');
    expect(everything).not.toContain('Max Manager');
    expect(types()).not.toContain('manager_approval.sent');
  });

  it('on a failed link: notes and closes the request, and releases the slot', async () => {
    m.jira.setConfirmationProperty.mockRejectedValue(new Error('property'));
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('ITH-60') });
    const id = (m.records.insertFactor.mock.calls[0]?.[0] as Factor).id;
    expect(m.records.releaseFactorSlot).toHaveBeenCalledWith(id, expect.any(Number));
    expect(m.jira.addInternalComment).toHaveBeenCalledWith('ITH-60', expect.any(String));
    expect(m.closeOne).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1' }),
      { factorId: id, issueKey: 'ITH-60', outcome: 'other' },
      AGENT,
    );
    expect(entries().find((e) => e.eventType === 'manager_approval.failed')?.data).toMatchObject({
      stage: 'link',
      customerAdd: { status: 204, i18nKey: null },
    });
  });

  it('D42 at send time: a manager set in the last 14 days raises the risk first', async () => {
    m.directory.getDirectoryTimes.mockResolvedValue({
      managerSetAtMs: Date.now() - 2 * DAY,
      phoneSetAtMs: null,
    });
    m.records.raiseSignal.mockResolvedValue(true);
    m.reconcileQuietly.mockResolvedValueOnce({
      check: check({ score: 60, tier: 'high' }),
      factors: [],
      signals: [],
      changed: true,
    });
    await ap.sendManagerApproval(ISSUE, AGENT);
    expect(m.records.raiseSignal).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ key: 'manager_recently_changed', points: 30 }),
      expect.any(Number),
    );
    expect(entries().find((e) => e.eventType === 'check.rescored')).toMatchObject({
      eventId: 'check.rescored:c1:manager_recently_changed',
      data: { tier: 'high', previousTier: 'elevated' },
    });
    // The approval is still sent: the risk only went up.
    expect(m.records.insertFactor).toHaveBeenCalled();
  });

  it('D42 at send time: nothing for the initial import or an old change', async () => {
    m.directory.getDirectoryTimes.mockResolvedValue({
      managerSetAtMs: Date.now() - 20 * DAY,
      phoneSetAtMs: null,
    });
    await ap.sendManagerApproval(ISSUE, AGENT);
    expect(m.records.raiseSignal).not.toHaveBeenCalled();
  });
});

describe('D53: the manager is added as a customer, then the request is raised', () => {
  const NOT_CUSTOMER = 'sd.request.create.error.permission.requestor';
  const D53_TEXT =
    "Jira won't let Countersign raise a request for the manager on file: they need the Jira " +
    'Service Management customer role, which only an org admin can grant. Ask an admin to grant ' +
    "it, then send again. This attempt doesn't count as one of the two.";
  const refused = (status: number, i18nKey: string) => ({
    status,
    body: JSON.stringify({
      errorMessage: "Max Manager can't raise requests here",
      i18nErrorMessage: { i18nKey },
    }),
  });
  const failedEntry = () => entries().find((e) => e.eventType === 'manager_approval.failed');
  const sentEntry = () => entries().find((e) => e.eventType === 'manager_approval.sent');
  const insertedId = () => (m.records.insertFactor.mock.calls[0]?.[0] as Factor).id;

  it('adds the approver to the confirmation desk after the slot is claimed, before the raise', async () => {
    await ap.sendManagerApproval(ISSUE, AGENT);
    expect(m.jira.postAddCustomer).toHaveBeenCalledOnce();
    expect(m.jira.postAddCustomer).toHaveBeenCalledWith('1', MANAGER);
    const order = (fn: { mock: { invocationCallOrder: number[] } }) =>
      fn.mock.invocationCallOrder[0] ?? Number.NaN;
    expect(order(m.records.insertFactor)).toBeLessThan(order(m.jira.postAddCustomer));
    expect(order(m.jira.postAddCustomer)).toBeLessThan(order(m.jira.postConfirmationRequest));
  });

  it('a 2xx raise ledgers the add with the send, and logs it without the account id', async () => {
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: true });
    expect(sentEntry()?.data).toMatchObject({ customerAdd: { status: 204, i18nKey: null } });
    const id = insertedId();
    expect(logs).toContain(
      `Manager approval customer add check=c1 factor=${id} status=204 i18nKey=-`,
    );
    expect(logs.join('\n')).not.toMatch(/\bmax\b/);
  });

  it.each([
    ['refused with 403 (no Service desk administrator permission)', 403],
    ['refused with 404', 404],
  ])('still raises when the add is %s', async (_name, status) => {
    m.jira.postAddCustomer.mockResolvedValue({
      status,
      body: JSON.stringify({ errorMessage: 'nope', i18nErrorMessage: { i18nKey: 'sd.no.perm' } }),
    });
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: true });
    expect(m.jira.postConfirmationRequest).toHaveBeenCalledOnce();
    expect(sentEntry()?.data).toMatchObject({ customerAdd: { status, i18nKey: 'sd.no.perm' } });
    expect(logs.join('\n')).toContain(`status=${status} i18nKey=sd.no.perm`);
    expect(logs.join('\n')).not.toContain('nope');
  });

  it('still raises when the add throws', async () => {
    m.jira.postAddCustomer.mockRejectedValue(new Error('socket hang up'));
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: true });
    expect(m.jira.postConfirmationRequest).toHaveBeenCalledOnce();
    expect(sentEntry()?.data).toMatchObject({ customerAdd: { status: null, i18nKey: null } });
    expect(logs).toContain(
      `Manager approval customer add check=c1 factor=${insertedId()} status=- i18nKey=- error=Error: socket hang up`,
    );
  });

  it('a 401 with the customer-role key offers the callback when a number is on file (step 5)', async () => {
    m.directory.getDirectoryEntry.mockResolvedValue({
      accountId: SUBJECT,
      managerAccountId: MANAGER,
      phoneHash: 'a'.repeat(64),
      privileged: false,
    });
    m.jira.postConfirmationRequest.mockResolvedValue(refused(401, NOT_CUSTOMER));
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    expect(r).toEqual({
      ok: false,
      tone: 'error',
      message: `${D53_TEXT} Meanwhile, use the callback.`,
    });
  });

  it("a 401 with the customer-role key: void, slot released, ledgered with the reason, and D53's text", async () => {
    m.jira.postConfirmationRequest.mockResolvedValue(refused(401, NOT_CUSTOMER));
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    // No number on file in this fixture, so the callback isn't offered.
    expect(r).toEqual({ ok: false, tone: 'error', message: D53_TEXT });
    const id = insertedId();
    expect(m.records.finishFactor).toHaveBeenCalledWith(
      id,
      ['awaiting_approver'],
      'void',
      expect.any(Number),
    );
    expect(m.records.releaseFactorSlot).toHaveBeenCalledWith(id, expect.any(Number));
    expect(failedEntry()).toMatchObject({
      eventId: `manager_approval.failed:${id}`,
      actorAccountId: AGENT,
      data: {
        factorId: id,
        type: 'manager_approval',
        stage: 'raise',
        status: 401,
        i18nKey: NOT_CUSTOMER,
        reason: 'approver_not_customer',
        customerAdd: { status: 204, i18nKey: null },
      },
    });
    expect(types()).not.toContain('manager_approval.sent');
    expect(m.jira.setConfirmationProperty).not.toHaveBeenCalled();
    const everything = JSON.stringify(entries()) + logs.join('\n');
    expect(everything).not.toContain('Max Manager');
  });

  it.each([
    ['a 401 with another key', 401, 'sd.request.create.error.other'],
    ['a 403 with the customer-role key', 403, NOT_CUSTOMER],
  ])('%s keeps the old text, with no reason', async (_name, status, key) => {
    m.jira.postConfirmationRequest.mockResolvedValue(refused(status, key));
    const r = await ap.sendManagerApproval(ISSUE, AGENT);
    expect(r).toEqual({
      ok: false,
      tone: 'error',
      message:
        `The manager approval could not be sent (Jira answered HTTP ${status}). ` +
        "It doesn't count as one of the two. Try again, or ask your admin to check forge logs.",
    });
    expect(failedEntry()?.data).toMatchObject({
      status,
      i18nKey: key,
      customerAdd: { status: 204 },
    });
    expect(failedEntry()?.data).not.toHaveProperty('reason');
    expect(m.records.releaseFactorSlot).toHaveBeenCalledWith(insertedId(), expect.any(Number));
  });
});

describe('cancelManagerApproval', () => {
  it('voids the waiting approval with the reason; it still counts', async () => {
    m.records.listFactors.mockResolvedValue([approval()]);
    const r = await ap.cancelManagerApproval(ISSUE, AGENT, 'The manager is on leave');
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('still counts') });
    expect(m.records.finishFactor).toHaveBeenCalledWith(
      'a1',
      expect.arrayContaining(['awaiting_approver']),
      'void',
      expect.any(Number),
    );
    expect(entries()[0]).toMatchObject({
      eventId: 'factor.voided:a1',
      eventType: 'approval.cancelled',
      data: { factorId: 'a1', type: 'manager_approval', reasonLength: 23 },
    });
    expect(JSON.stringify(entries())).not.toContain('on leave');
    expect(m.jira.noteReason).toHaveBeenCalledWith(
      'ITH-52',
      'The manager approval was cancelled',
      'The manager is on leave',
    );
    expect(m.records.releaseFactorSlot).not.toHaveBeenCalled();
  });

  it('needs a reason', async () => {
    expect(await ap.cancelManagerApproval(ISSUE, AGENT, '')).toMatchObject({ ok: false });
    expect(m.records.finishFactor).not.toHaveBeenCalled();
  });

  it('never cancels an owner check', async () => {
    m.records.listFactors.mockResolvedValue([
      approval({ type: 'owner_check', status: 'awaiting_owner' }),
    ]);
    expect(await ap.cancelManagerApproval(ISSUE, AGENT, 'not answering')).toMatchObject({
      ok: false,
    });
    expect(m.records.finishFactor).not.toHaveBeenCalled();
  });
});

describe("Caller can't sign in (D33)", () => {
  it('marks and clears with a ledger entry each, and changes no score', async () => {
    expect(await ap.setCallerCantSignIn(ISSUE, AGENT, true)).toMatchObject({ ok: true });
    expect(m.records.setCantSignIn).toHaveBeenCalledWith(
      'c1',
      expect.any(Number),
      expect.any(Number),
    );
    expect(await ap.setCallerCantSignIn(ISSUE, AGENT, false)).toMatchObject({ ok: true });
    expect(m.records.setCantSignIn).toHaveBeenLastCalledWith('c1', null, expect.any(Number));
    expect(types()).toEqual(['check.cant_sign_in', 'check.cant_sign_in_cleared']);
    expect(entries().every((e) => e.actorAccountId === AGENT)).toBe(true);
    expect(m.records.raiseSignal).not.toHaveBeenCalled();
    expect(m.reconcileQuietly).not.toHaveBeenCalled();
  });

  it('keys each entry on the stored mark, so reconcile can repair a lost one (audit B, F10)', async () => {
    await ap.setCallerCantSignIn(ISSUE, AGENT, true);
    const markedAt = m.records.setCantSignIn.mock.calls[0]?.[1] as number;
    expect(entries()[0]).toMatchObject({
      eventId: `check.cant_sign_in:c1:${markedAt}`,
      data: { markedAtMs: markedAt },
    });
    m.records.getCheckByIssue.mockResolvedValue(check({ cantSignInAtMs: 1234 }));
    await ap.setCallerCantSignIn(ISSUE, AGENT, false);
    expect(entries()[1]).toMatchObject({
      eventId: 'check.cant_sign_in_cleared:c1:1234',
      data: { markedAtMs: 1234 },
    });
  });

  it('is refused to the subject and on a closed check', async () => {
    expect(await ap.setCallerCantSignIn(ISSUE, SUBJECT, true)).toMatchObject({ ok: false });
    m.records.getCheckByIssue.mockResolvedValue(check({ status: 'denied' }));
    expect(await ap.setCallerCantSignIn(ISSUE, AGENT, true)).toMatchObject({ ok: false });
    expect(m.records.setCantSignIn).not.toHaveBeenCalled();
  });

  it('writes nothing when the mark was already there', async () => {
    m.records.setCantSignIn.mockResolvedValue(false);
    expect(await ap.setCallerCantSignIn(ISSUE, AGENT, true)).toMatchObject({ ok: false });
    expect(m.writeLedger).not.toHaveBeenCalled();
  });
});

describe('the approver in the portal', () => {
  beforeEach(() => {
    m.records.getFactorByConfirmationKey.mockResolvedValue(approval());
  });

  it('shows the question, with the name read on the server, only to the approver', async () => {
    const v = await ap.getApprovalView('ITH-60', MANAGER);
    expect(v).toMatchObject({ kind: 'approval', view: 'approve', requestKey: 'ITH-52' });
    expect(v?.question?.heading).toBe('Approve a help-desk request for Olivia Owner?');
    expect(v?.question?.body).not.toMatch(/vouch|on a team/);
    expect(logs.join('\n')).not.toContain('Olivia');

    m.jira.getDisplayName.mockClear();
    const other = await ap.getApprovalView('ITH-60', SUBJECT);
    expect(other).toMatchObject({ view: 'waiting', requestKey: null, question: null });
    expect(m.jira.getDisplayName).not.toHaveBeenCalled();
  });

  it('is not an approval view for an owner check', async () => {
    m.records.getFactorByConfirmationKey.mockResolvedValue(
      approval({ type: 'owner_check', status: 'awaiting_owner', approverAccountId: null }),
    );
    expect(await ap.getApprovalView('ITH-60', MANAGER)).toBeNull();
  });

  it('approves with both attestations, as the manager', async () => {
    const r = await ap.approveAsApprover('ITH-60', MANAGER, {
      spokeDirectly: true,
      subjectAsked: true,
    });
    expect(r).toMatchObject({ ok: true, message: 'Thanks. The help desk can continue.' });
    expect(m.records.answerManagerApproval).toHaveBeenCalledWith(
      'a1',
      'passed',
      expect.any(Number),
    );
    expect(m.records.finishFactor).not.toHaveBeenCalled();
    expect(entries()[0]).toMatchObject({
      eventId: 'manager.approved:a1',
      eventType: 'manager.approved',
      actorAccountId: MANAGER,
      data: { factorId: 'a1', attested: ['spoke_directly', 'subject_asked'] },
    });
    expect(m.reconcileQuietly).toHaveBeenCalledWith('c1', {
      actorAccountId: MANAGER,
      closeConfirmations: true,
    });
  });

  it.each([
    ['someone else', 'nina', {}, true],
    ['missing attestations', MANAGER, { attest: { spokeDirectly: true } }, false],
    ['a changed manager', MANAGER, { manager: 'nina' }, true],
    ['an expired approval', MANAGER, { expired: true }, false],
    ['the manager raised the request', MANAGER, { creator: MANAGER }, true],
  ] as const)('refuses Approve by %s', async (_n, viewer, over, ledgered) => {
    const o = over as {
      attest?: object;
      manager?: string;
      expired?: boolean;
      creator?: string;
    };
    if (o.manager) {
      m.directory.getDirectoryEntry.mockResolvedValue({
        accountId: SUBJECT,
        managerAccountId: o.manager,
      });
    }
    if (o.expired) {
      m.records.getFactorByConfirmationKey.mockResolvedValue(
        approval({ expiresAtMs: Date.now() - 1 }),
      );
    }
    if (o.creator) m.jira.getIssueFacts.mockResolvedValue({ creatorId: o.creator });
    const r = await ap.approveAsApprover(
      'ITH-60',
      viewer,
      o.attest ?? { spokeDirectly: true, subjectAsked: true },
    );
    expect(r).toHaveProperty('error');
    expect(m.records.answerManagerApproval).not.toHaveBeenCalled();
    expect(types().includes('approval.refused')).toBe(ledgered);
  });

  it("audit C12: on a demo check in a real account's name, the request's creator can't approve (M)", async () => {
    m.records.getFactorByConfirmationKey.mockResolvedValue(approval());
    m.records.getCheck.mockResolvedValue(check({ demo: true }));
    m.jira.getIssueFacts.mockResolvedValue({ creatorId: MANAGER });
    const yes = { spokeDirectly: true, subjectAsked: true };
    const refused = await ap.approveAsApprover('ITH-60', MANAGER, yes);
    expect(refused).toHaveProperty('error');
    expect(m.records.answerManagerApproval).not.toHaveBeenCalled();
    m.onePersonMayPlayAll.mockResolvedValue(true);
    expect(await ap.approveAsApprover('ITH-60', MANAGER, yes)).not.toHaveProperty('error');
    expect(m.records.answerManagerApproval).toHaveBeenCalled();
  });

  it('rejects: the factor first, then the check, with its own ledger id', async () => {
    const order: string[] = [];
    m.records.answerManagerApproval.mockImplementation(async () => {
      order.push('factor');
      return true;
    });
    m.records.denyCheck.mockImplementation(async () => {
      order.push('check');
      return true;
    });
    const r = await ap.rejectAsApprover('ITH-60', MANAGER);
    expect(r).toMatchObject({ ok: true, message: "Thanks, we've stopped this request." });
    expect(order).toEqual(['factor', 'check']);
    expect(m.records.answerManagerApproval).toHaveBeenCalledWith(
      'a1',
      'denied',
      expect.any(Number),
    );
    expect(entries()[0]).toMatchObject({
      eventId: 'manager.rejected:a1',
      eventType: 'manager.rejected',
      actorAccountId: MANAGER,
    });
    // Step 6: Reject queues the impersonation response.
    expect(m.enqueueImpersonation).toHaveBeenCalledWith('c1');
  });

  it('a second Reject changes nothing', async () => {
    m.records.answerManagerApproval.mockResolvedValue(false);
    m.records.getFactorByConfirmationKey
      .mockResolvedValueOnce(approval())
      .mockResolvedValue(approval({ status: 'denied' }));
    expect(await ap.rejectAsApprover('ITH-60', MANAGER)).toHaveProperty('error');
    expect(m.records.denyCheck).not.toHaveBeenCalled();
    expect(m.writeLedger).not.toHaveBeenCalled();
    expect(m.enqueueImpersonation).not.toHaveBeenCalled();
  });

  it('an answer the database refused because the window closed says expired, not manager changed (finding 8)', async () => {
    // The page was read just inside the window; the guarded write ran just after it closed.
    m.records.answerManagerApproval.mockResolvedValue(false);
    m.records.getFactorByConfirmationKey
      .mockResolvedValueOnce(approval())
      .mockResolvedValue(approval({ expiresAtMs: Date.now() - 1 }));
    const r = await ap.approveAsApprover('ITH-60', MANAGER, {
      spokeDirectly: true,
      subjectAsked: true,
    });
    expect(r).toEqual({ error: expect.stringContaining('expired') });
    expect(m.writeLedger).not.toHaveBeenCalled();
    expect(m.records.denyCheck).not.toHaveBeenCalled();
  });

  it('Reject is refused to anyone but the approver', async () => {
    expect(await ap.rejectAsApprover('ITH-60', SUBJECT)).toHaveProperty('error');
    expect(m.records.answerManagerApproval).not.toHaveBeenCalled();
  });

  it('approve and reject refuse an owner check (5.4)', async () => {
    m.records.getFactorByConfirmationKey.mockResolvedValue(
      approval({ type: 'owner_check', status: 'awaiting_owner', approverAccountId: null }),
    );
    expect(
      await ap.approveAsApprover('ITH-60', SUBJECT, { spokeDirectly: true, subjectAsked: true }),
    ).toEqual({ error: 'This request is not an approval.' });
    expect(await ap.rejectAsApprover('ITH-60', SUBJECT)).toEqual({
      error: 'This request is not an approval.',
    });
    expect(m.records.answerManagerApproval).not.toHaveBeenCalled();
    // Refused before anything else is read or written.
    expect(m.directory.getDirectoryEntry).not.toHaveBeenCalled();
    expect(m.writeLedger).not.toHaveBeenCalled();
    expect(m.reconcileQuietly).not.toHaveBeenCalled();
  });
});

describe('an import that changes the manager while the answer runs (review fix 1)', () => {
  /** Lets other pending work run, so the answer and the import interleave between awaits. */
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  let managerOnFile: string;
  let status: Factor['status'];
  let events: string[];

  function reset() {
    managerOnFile = MANAGER;
    status = 'awaiting_approver';
    events = [];
    m.writeLedger.mockClear();
    m.records.denyCheck.mockClear();
  }

  beforeEach(() => {
    reset();
    m.records.getFactorByConfirmationKey.mockImplementation(async () => {
      await tick();
      return approval({ status });
    });
    m.records.getCheck.mockImplementation(async () => {
      await tick();
      return check();
    });
    m.directory.getDirectoryEntry.mockImplementation(async () => {
      await tick();
      events.push(`read:${managerOnFile}`);
      return { accountId: SUBJECT, managerAccountId: managerOnFile };
    });
    m.jira.getIssueFacts.mockImplementation(async () => {
      await tick();
      await tick();
      return { creatorId: SUBJECT };
    });
    // The guarded statement as the database runs it: the status and the manager on file are
    // checked and the row written in one step.
    m.records.answerManagerApproval.mockImplementation(
      async (_id: string, to: Factor['status']) => {
        await tick();
        const ok = status === 'awaiting_approver' && managerOnFile === MANAGER;
        if (ok) status = to;
        events.push(`write:${ok ? 'ok' : 'none'}`);
        return ok;
      },
    );
    // The unguarded write, so a return to it fails this test.
    m.records.finishFactor.mockImplementation(
      async (_id: string, from: Factor['status'][], to: Factor['status']) => {
        await tick();
        const ok = from.includes(status);
        if (ok) status = to;
        events.push(`write:${ok ? 'ok' : 'none'}`);
        return ok;
      },
    );
  });

  async function importChangesManager(afterTicks: number): Promise<void> {
    for (let i = 0; i < afterTicks; i += 1) await tick();
    managerOnFile = 'nina';
    events.push('import');
  }

  it.each(['approve', 'reject'] as const)(
    '%s: an answer written after the change is refused, at every interleaving',
    async (action) => {
      let raced = 0;
      let before = 0;
      let after = 0;
      for (let delay = 0; delay <= 14; delay += 1) {
        reset();
        const answer =
          action === 'approve'
            ? ap.approveAsApprover('ITH-60', MANAGER, { spokeDirectly: true, subjectAsked: true })
            : ap.rejectAsApprover('ITH-60', MANAGER);
        const [r] = await Promise.all([answer, importChangesManager(delay)]);
        const importAt = events.indexOf('import');
        const writeAt = events.findIndex((e) => e.startsWith('write'));
        const changedFirst = writeAt === -1 || importAt < writeAt;
        if (changedFirst) {
          // The change came first: nothing is answered, whatever the earlier read saw.
          expect(status, `delay ${delay}: ${events.join(' ')}`).toBe('awaiting_approver');
          expect(r).toEqual({ error: expect.stringContaining('no longer') });
          expect(types()).not.toContain('manager.approved');
          expect(types()).not.toContain('manager.rejected');
          expect(m.records.denyCheck).not.toHaveBeenCalled();
          const refused = entries().find((e) => e.eventType === 'approval.refused');
          expect(refused?.data).toMatchObject({ action, reason: 'manager_changed' });
          before += 1;
          if (events.includes(`read:${MANAGER}`)) raced += 1;
        } else {
          // The answer came first: it stands, and the import is ordered after it.
          expect(status, `delay ${delay}: ${events.join(' ')}`).toBe(
            action === 'approve' ? 'passed' : 'denied',
          );
          expect(r).toMatchObject({ ok: true });
          after += 1;
        }
      }
      // The runs cover all three cases: the change before the read, between the read and the
      // write (the race the guard closes), and after the write.
      expect(raced).toBeGreaterThan(0);
      expect(before - raced).toBeGreaterThan(0);
      expect(after).toBeGreaterThan(0);
    },
  );
});
