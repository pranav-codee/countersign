// The agent panel's state (1.1.1): a confirmation request points to the check's request, and a
// check that can no longer pass says so instead of listing missing factors.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultPolicy } from '../../src/core/policy';
import type { LedgerRow } from '../../src/core/ledger';
import type { Check, Factor } from '../../src/forge/sql/records';

const m = vi.hoisted(() => ({
  records: {
    getCheck: vi.fn(),
    getCheckByIssue: vi.fn(),
    getClassification: vi.fn(),
    getFactorByConfirmationIssueId: vi.fn(),
    listFactors: vi.fn(),
    listSignals: vi.fn(),
  },
  reconcileQuietly: vi.fn(),
  accountsForRefs: vi.fn(),
  jira: {
    getIssueStatus: vi.fn(),
    getRequestInfo: vi.fn(),
    getIssueFacts: vi.fn(),
    // The real one tests `instanceof JiraError`; the module is mocked, so the status decides.
    isNotFound: (e: unknown) => (e as { status?: number } | null)?.status === 404,
  },
  getDirectoryEntry: vi.fn(),
  onePersonMayPlayAll: vi.fn(),
  isUpgradePending: vi.fn(),
  getPolicy: vi.fn(),
  listLedgerForIssue: vi.fn(),
  getLedgerEntry: vi.fn(),
}));

vi.mock('@forge/resolver', () => ({
  default: class {
    define() {}
    getDefinitions() {
      return {};
    }
  },
}));
vi.mock('../../src/forge/sql/records', () => m.records);
vi.mock('../../src/forge/kvs/demo', () => ({ onePersonMayPlayAll: m.onePersonMayPlayAll }));
vi.mock('../../src/forge/reconcile', () => ({ reconcileQuietly: m.reconcileQuietly }));
vi.mock('../../src/forge/sql/ledger', () => ({
  listLedgerForIssue: m.listLedgerForIssue,
  getLedgerEntry: m.getLedgerEntry,
}));
vi.mock('../../src/forge/schema', () => ({ isUpgradePending: m.isUpgradePending }));
vi.mock('../../src/forge/sql/people', () => ({ accountsForRefs: m.accountsForRefs }));
vi.mock('../../src/forge/sql/db', () => ({ describeError: (e: unknown) => String(e) }));
vi.mock('../../src/forge/jira', () => m.jira);
vi.mock('../../src/forge/kvs/store', () => ({ getPolicy: m.getPolicy }));
vi.mock('../../src/forge/ownerCheck', () => ({
  activeOwnerFactor: () => null,
  cancelOwnerCheck: vi.fn(),
  startOwnerCheck: vi.fn(),
  submitCode: vi.fn(),
  withdrawCheck: vi.fn(),
}));
vi.mock('../../src/forge/assess', () => ({ assessNow: vi.fn() }));
vi.mock('../../src/forge/approval', () => ({
  cancelManagerApproval: vi.fn(),
  sendManagerApproval: vi.fn(),
  setCallerCantSignIn: vi.fn(),
}));
vi.mock('../../src/forge/sql/directory', () => ({ getDirectoryEntry: m.getDirectoryEntry }));
vi.mock('../../src/forge/secrets', () => ({ isCodeKeyPresent: () => true }));
vi.mock('../../src/forge/context', () => ({
  issueFromContext: vi.fn(),
  rethrowIfConsentNeeded: vi.fn(),
  viewerFromContext: vi.fn(),
}));

const {
  actionFailure,
  ledgerViews,
  loadPanel,
  panelState,
  refuseIfRequestDone,
  withCantSignInActor,
} = await import('../../src/forge/resolvers/agent');

const POLICY = defaultPolicy();

function check(over: Partial<Check> = {}): Check {
  return {
    id: 'c1',
    issueId: '1001',
    issueKey: 'ITH-22',
    projectId: '100',
    requestTypeId: '10',
    subjectAccountId: 'olivia',
    subjectSource: 'created_event',
    category: 'authentication_reset',
    channel: 'portal',
    score: 30,
    tier: 'elevated',
    tierFloor: null,
    policyVersion: 1,
    status: 'open',
    ownerChecksSent: 1,
    createdAtMs: 1,
    updatedAtMs: 1,
    cantSignInAtMs: null,
    demo: false,
    ...over,
  };
}

function factor(status: Factor['status']): Factor {
  return {
    id: 'f1',
    checkId: 'c1',
    type: 'owner_check',
    status,
    subjectAccountId: 'olivia',
    confirmationIssueId: '2001',
    confirmationIssueKey: 'ITH-23',
    codeHash: null,
    codeExpiresAtMs: null,
    codesIssued: 0,
    attempts: 0,
    sentByAccountId: 'agent',
    expiresAtMs: null,
    createdAtMs: 1,
    updatedAtMs: 1,
    finishedAtMs: 1,
    approverAccountId: null,
    slot: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const level of ['log', 'warn'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
  m.records.listSignals.mockResolvedValue([]);
  m.reconcileQuietly.mockResolvedValue(null);
  m.jira.getIssueStatus.mockResolvedValue({ name: 'Waiting for support', done: false });
  m.jira.getIssueFacts.mockResolvedValue({ creatorId: 'olivia' });
  m.onePersonMayPlayAll.mockResolvedValue(false);
  m.getDirectoryEntry.mockResolvedValue({ accountId: 'olivia', managerAccountId: 'max' });
});

describe('panelState', () => {
  it('on a confirmation request, names the request whose ledger holds its entries', async () => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(factor('void'));
    m.records.getCheck.mockResolvedValue(check());
    const state = await panelState({ id: '2001', key: 'ITH-23' }, 'agent', POLICY);
    expect(state).toEqual({
      kind: 'confirmation_request',
      forIssueKey: 'ITH-22',
      factorType: 'owner_check',
    });
  });

  it.each([
    ['denied', 'denied', 'possible impersonator'],
    ['locked', 'locked', 'locked after repeated wrong codes'],
    ['withdrawn', 'void', 'was withdrawn'],
  ] as const)('a %s check says it can only be cancelled', async (status, fStatus, phrase) => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(null);
    m.records.getCheckByIssue.mockResolvedValue(check({ status }));
    m.records.listFactors.mockResolvedValue([factor(fStatus)]);
    const state = await panelState({ id: '1001', key: 'ITH-22' }, 'agent', POLICY);
    if (state.kind !== 'check') throw new Error('expected a check');
    expect(state.proof.final).toBe(true);
    expect(state.proof.missing).toEqual([]);
    expect(state.proof.sentence).toContain("Can't be verified");
    expect(state.proof.sentence).toContain(phrase);
    expect(state.proof.sentence).toContain('can only be cancelled');
    expect(state.proof.sentence).not.toContain('needs');
  });

  it.each([true, false])(
    'audit C12: a demo check offers the manager what the server allows (relaxed: %s)',
    async (relaxed) => {
      m.onePersonMayPlayAll.mockResolvedValue(relaxed);
      m.records.getFactorByConfirmationIssueId.mockResolvedValue(null);
      m.records.getCheckByIssue.mockResolvedValue(check({ demo: true }));
      m.records.listFactors.mockResolvedValue([]);
      const state = await panelState({ id: '1001', key: 'ITH-22' }, 'max', POLICY);
      if (state.kind !== 'check') throw new Error('expected a check');
      expect(state.check).toMatchObject({ demo: true, separationRelaxed: relaxed });
      expect(state.approval.canSend.allowed && state.approval.section === 'ready').toBe(relaxed);
    },
  );

  it('D78: says whether the requester has a directory row now, and null when unread', async () => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(null);
    m.records.getCheckByIssue.mockResolvedValue(check({ status: 'verified' }));
    m.records.listFactors.mockResolvedValue([factor('passed')]);
    const known = async () => {
      const state = await panelState({ id: '1001', key: 'ITH-22' }, 'agent', POLICY);
      if (state.kind !== 'check') throw new Error('expected a check');
      return state.subjectInDirectory;
    };
    expect(await known()).toBe(true);
    m.getDirectoryEntry.mockResolvedValue(null);
    expect(await known()).toBe(false);
    m.getDirectoryEntry.mockRejectedValue(new Error('sql down'));
    expect(await known()).toBeNull();
  });

  it('an open check still lists what is missing, with the right article', async () => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(null);
    m.records.getCheckByIssue.mockResolvedValue(check());
    m.records.listFactors.mockResolvedValue([factor('passed')]);
    const state = await panelState({ id: '1001', key: 'ITH-22' }, 'agent', POLICY);
    if (state.kind !== 'check') throw new Error('expected a check');
    expect(state.proof.final).toBe(false);
    expect(state.proof.sentence).toMatch(/^Not verified: an Elevated-tier request needs/);
  });
});

describe('a finished request (1.1.3)', () => {
  const MAPPED = {
    ...POLICY,
    mappings: {
      '10': {
        requestTypeId: '10',
        serviceDeskId: '1',
        projectId: '100',
        category: 'authentication_reset' as const,
      },
    },
  };

  it('panelState carries the request status, so the panel can go read-only', async () => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(null);
    m.records.getCheckByIssue.mockResolvedValue(check());
    m.records.listFactors.mockResolvedValue([factor('passed')]);
    m.jira.getIssueStatus.mockResolvedValue({ name: 'Resolved', done: true });
    const state = await panelState({ id: '1001', key: 'ITH-22' }, 'agent', POLICY);
    if (state.kind !== 'check') throw new Error('expected a check');
    expect(state.request).toEqual({ statusName: 'Resolved', done: true });
    expect(m.jira.getIssueStatus).toHaveBeenCalledWith('ITH-22');
  });

  it('carries the bypass the sweep recorded for this check (D43)', async () => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(null);
    m.records.getCheckByIssue.mockResolvedValue(check());
    m.records.listFactors.mockResolvedValue([]);
    m.jira.getIssueStatus.mockResolvedValue({ name: 'Resolved', done: true });
    m.getLedgerEntry.mockImplementation((eventId: string) =>
      Promise.resolve(
        eventId === `gate.bypassed:${check().id}`
          ? { createdAtMs: 5000, data: { statusName: 'Resolved' } }
          : null,
      ),
    );
    const state = await panelState({ id: '1001', key: 'ITH-22' }, 'agent', POLICY);
    if (state.kind !== 'check') throw new Error('expected a check');
    expect(state.bypassed).toEqual({ atMs: 5000, statusName: 'Resolved' });
  });

  it('no bypass entry, or a failed read, shows no bypass', async () => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(null);
    m.records.getCheckByIssue.mockResolvedValue(check());
    m.records.listFactors.mockResolvedValue([]);
    m.jira.getIssueStatus.mockResolvedValue({ name: 'Open', done: false });
    m.getLedgerEntry.mockResolvedValue(null);
    let state = await panelState({ id: '1001', key: 'ITH-22' }, 'agent', POLICY);
    if (state.kind !== 'check') throw new Error('expected a check');
    expect(state.bypassed).toBeNull();
    m.getLedgerEntry.mockRejectedValue(new Error('sql down'));
    state = await panelState({ id: '1001', key: 'ITH-22' }, 'agent', POLICY);
    if (state.kind !== 'check') throw new Error('expected a check');
    expect(state.bypassed).toBeNull();
  });

  it('a failed status read never makes the panel read-only', async () => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(null);
    m.records.getCheckByIssue.mockResolvedValue(check());
    m.records.listFactors.mockResolvedValue([]);
    m.jira.getIssueStatus.mockRejectedValue(new Error('HTTP 500'));
    const state = await panelState({ id: '1001', key: 'ITH-22' }, 'agent', POLICY);
    if (state.kind !== 'check') throw new Error('expected a check');
    expect(state.request).toEqual({ statusName: null, done: false });
  });

  it('a request that is not sensitive costs no status read', async () => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(null);
    m.records.getCheckByIssue.mockResolvedValue(null);
    m.records.getClassification.mockResolvedValue({ mapped: false });
    const state = await panelState({ id: '1001', key: 'ITH-22' }, 'agent', MAPPED);
    expect(state).toEqual({ kind: 'not_sensitive', flagged: null });
    expect(m.jira.getIssueStatus).not.toHaveBeenCalled();
  });

  it('an unmapped request flagged for review shows its reasons (audit B, F7)', async () => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(null);
    m.records.getCheckByIssue.mockResolvedValue(null);
    m.records.getClassification.mockResolvedValue({ mapped: false });
    m.getLedgerEntry.mockImplementation((id: string) =>
      Promise.resolve(
        id === 'request.flagged:1001'
          ? { data: { reasons: ['mentions MFA', 'urgency "asap"'], labelAdded: true } }
          : null,
      ),
    );
    const state = await panelState({ id: '1001', key: 'ITH-22' }, 'agent', MAPPED);
    expect(state).toEqual({
      kind: 'not_sensitive',
      flagged: 'Flagged for review: mentions MFA; urgency "asap".',
    });
  });

  it('a request the lookup answers 404 for is not sensitive (audit B, F6)', async () => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(null);
    m.records.getCheckByIssue.mockResolvedValue(null);
    m.records.getClassification.mockResolvedValue(null);
    m.jira.getRequestInfo.mockRejectedValue(Object.assign(new Error('HTTP 404'), { status: 404 }));
    const state = await panelState({ id: '1001', key: 'ITH-22' }, 'agent', MAPPED);
    expect(state).toMatchObject({ kind: 'not_sensitive' });
    m.jira.getRequestInfo.mockRejectedValue(Object.assign(new Error('HTTP 500'), { status: 500 }));
    await expect(panelState({ id: '1001', key: 'ITH-22' }, 'agent', MAPPED)).rejects.toThrow(
      'HTTP 500',
    );
  });

  it('refuses an agent action on a finished request, naming its status', async () => {
    m.jira.getIssueStatus.mockResolvedValue({ name: 'Canceled', done: true });
    const r = await refuseIfRequestDone('ITH-22');
    expect(r).toEqual({
      error:
        'This request is Canceled, so nothing can be changed in the Countersign panel. The ledger is the record.',
    });
  });

  it("lets the action go ahead on an open request, or when the status can't be read", async () => {
    expect(await refuseIfRequestDone('ITH-22')).toBeNull();
    m.jira.getIssueStatus.mockRejectedValue(new Error('HTTP 500'));
    expect(await refuseIfRequestDone('ITH-22')).toBeNull();
  });
});

describe('ledgerViews (D39)', () => {
  const REF = '0b6a3c1e-2f4d-4a5b-8c7d-9e0f1a2b3c4d';
  const ERASED = '1c7b4d2f-3e5a-4b6c-9d8e-0f1a2b3c4d5e';
  const row = (seq: number, actor: string | null): LedgerRow => ({
    seq,
    eventId: `e${seq}`,
    checkId: 'c1',
    issueId: '1001',
    eventType: 'owner_check.sent',
    actorAccountId: actor,
    data: {},
    createdAtMs: 1,
    prevHash: '0'.repeat(64),
    hash: 'a'.repeat(64),
  });

  it('shows the person behind a ref, an erased ref as erased, and older raw ids as they are', async () => {
    m.accountsForRefs.mockResolvedValue(
      new Map<string, string | null>([
        [REF, 'agent-1'],
        [ERASED, null],
      ]),
    );
    const views = await ledgerViews([
      row(1, `ref:${REF}`),
      row(2, `ref:${ERASED}`),
      row(3, '5b10ac8d82e05b22cc7d4ef5'),
      row(4, null),
    ]);
    expect(views.map((v) => [v.actorAccountId, v.actorErased])).toEqual([
      ['agent-1', false],
      [null, true],
      ['5b10ac8d82e05b22cc7d4ef5', false],
      [null, false],
    ]);
    expect(m.accountsForRefs).toHaveBeenCalledWith([REF, ERASED]);
  });

  it('makes no lookup when no row carries a ref', async () => {
    await ledgerViews([row(1, null)]);
    expect(m.accountsForRefs).not.toHaveBeenCalled();
  });

  it('words an entry stored without a type by the type of the factor it names', async () => {
    const voided = { ...row(1, null), eventType: 'factor.voided', data: { factorId: 'fm' } };
    const plain = await ledgerViews([voided]);
    expect(plain[0]?.summary).toBe('Owner check voided');
    const typed = await ledgerViews([voided], new Map([['fm', 'manager_approval']]));
    expect(typed[0]?.summary).toBe('Manager approval voided');
  });
});

describe('step 4 in the panel state', () => {
  const approvalFactor = (status: Factor['status'], slot: number | null = 1): Factor => ({
    ...factor(status),
    id: `a-${status}`,
    type: 'manager_approval',
    approverAccountId: 'max',
    slot,
  });

  const load = async (viewer: string, factors: Factor[] = [], over: Partial<Check> = {}) => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(null);
    m.records.getCheckByIssue.mockResolvedValue(check(over));
    m.records.listFactors.mockResolvedValue(factors);
    const state = await panelState({ id: '1001', key: 'ITH-22' }, viewer, POLICY);
    if (state.kind !== 'check') throw new Error('expected a check');
    return state;
  };

  it('offers manager approval to the manager on file', async () => {
    const s = await load('agent');
    expect(s.approval).toMatchObject({
      section: 'ready',
      managerAccountId: 'max',
      canSend: { allowed: true, reason: null },
      canCancel: false,
      used: 0,
      max: 2,
    });
  });

  it('explains a disabled send when the manager raised the request', async () => {
    m.jira.getIssueFacts.mockResolvedValue({ creatorId: 'max' });
    const s = await load('agent');
    expect(s.approval.canSend.allowed).toBe(false);
    expect(s.approval.canSend.reason).toContain('raised this request');
  });

  it('tells the manager on file to let another agent send it', async () => {
    const s = await load('max');
    expect(s.approval.section).toBe('viewer_is_manager');
    expect(s.approval.canSend.allowed).toBe(false);
  });

  it('shows D35 without a manager, and makes no Jira read for the creator', async () => {
    m.getDirectoryEntry.mockResolvedValue(null);
    const s = await load('agent');
    expect(s.approval.section).toBe('unavailable');
    expect(m.jira.getIssueFacts).not.toHaveBeenCalled();
  });

  it('lets the agent cancel a waiting approval', async () => {
    const s = await load('agent', [approvalFactor('awaiting_approver')]);
    expect(s.approval).toMatchObject({ section: 'waiting', canCancel: true });
    expect(s.factors[0]).toMatchObject({ approverAccountId: 'max', expiresAtMs: null });
  });

  it('names the manager as the one who denied', async () => {
    const s = await load('agent', [approvalFactor('denied')], { status: 'denied' });
    expect(s.deniedBy).toBe('manager');
    expect(s.proof.sentence).toContain('manager rejected this request');
  });

  it('carries the mark, and the ledger names who set it', async () => {
    const s = await load('agent', [], { cantSignInAtMs: 1234 });
    expect(s.cantSignIn).toEqual({ atMs: 1234, byAccountId: null });
    const withActor = withCantSignInActor(s, [
      {
        seq: 1,
        eventType: 'check.cant_sign_in',
        actorAccountId: 'old',
        actorErased: false,
        createdAtMs: 1,
        summary: '',
        hashShort: '',
      },
      {
        seq: 3,
        eventType: 'check.cant_sign_in',
        actorAccountId: 'agent-2',
        actorErased: false,
        createdAtMs: 3,
        summary: '',
        hashShort: '',
      },
      {
        seq: 2,
        eventType: 'check.cant_sign_in_cleared',
        actorAccountId: 'x',
        actorErased: false,
        createdAtMs: 2,
        summary: '',
        hashShort: '',
      },
    ]);
    expect(withActor.kind === 'check' && withActor.cantSignIn).toEqual({
      atMs: 1234,
      byAccountId: 'agent-2',
    });
  });
});

describe('before the database upgrade has run (step 4 review, fix 2)', () => {
  const unknownColumn = Object.assign(new Error("Unknown column 'f.slot' in 'field list'"), {
    code: 'SQL_EXECUTION_ERROR',
  });

  beforeEach(() => {
    m.getPolicy.mockResolvedValue(POLICY);
    m.listLedgerForIssue.mockResolvedValue([]);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('the panel says "Database upgrade pending" instead of the SQL error', async () => {
    m.records.getFactorByConfirmationIssueId.mockRejectedValue(unknownColumn);
    m.isUpgradePending.mockResolvedValue(true);
    const r = await loadPanel({ id: '1001', key: 'ITH-22' }, 'agent');
    expect(r).toEqual({
      mode: POLICY.mode,
      codeKeyPresent: true,
      state: { kind: 'upgrade_pending' },
      ledger: [],
      issueKey: 'ITH-22',
      isDevelopment: false,
      lockdown: null,
    });
    expect(m.isUpgradePending).toHaveBeenCalledWith(unknownColumn);
    expect(m.listLedgerForIssue).not.toHaveBeenCalled();
  });

  it('a schema error with nothing pending is a bug, and is shown as an error', async () => {
    m.records.getFactorByConfirmationIssueId.mockRejectedValue(unknownColumn);
    m.isUpgradePending.mockResolvedValue(false);
    const r = await loadPanel({ id: '1001', key: 'ITH-22' }, 'agent');
    expect(r).toEqual({ error: expect.stringContaining("Countersign couldn't load this request") });
  });

  it('a normal panel load never consults the runner', async () => {
    m.records.getFactorByConfirmationIssueId.mockResolvedValue(null);
    m.records.getCheckByIssue.mockResolvedValue(check());
    m.records.listFactors.mockResolvedValue([]);
    const r = await loadPanel({ id: '1001', key: 'ITH-22' }, 'agent');
    expect(r).toMatchObject({ state: { kind: 'check' } });
    expect(m.isUpgradePending).not.toHaveBeenCalled();
  });

  it('an action during the upgrade gets a plain message, not the SQL error', async () => {
    m.isUpgradePending.mockResolvedValue(true);
    const r = await actionFailure('startOwnerCheck', unknownColumn);
    expect(r).toEqual({ error: expect.stringContaining("database upgrade hasn't finished") });
    expect(JSON.stringify(r)).not.toContain('Unknown column');
    m.isUpgradePending.mockResolvedValue(false);
    expect(await actionFailure('startOwnerCheck', new Error('boom'))).toEqual({
      error: expect.stringMatching(/^Something went wrong: .*boom/),
    });
  });
});
