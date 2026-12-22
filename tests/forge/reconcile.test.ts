// closeOne (1.1.1): only the worker that claims the close transitions the confirmation request,
// so two reconciles at once never record a false "could not be closed". reconcileCheck (1.1.2): a
// run that finishes a factor closes its confirmation request at once, even on a panel load.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultPolicy } from '../../src/core/policy';
import type { Check, Factor } from '../../src/forge/sql/records';

const m = vi.hoisted(() => ({
  claim: vi.fn(),
  close: vi.fn(),
  writeLedger: vi.fn(),
  finishFactor: vi.fn(),
  getCheck: vi.fn(),
  listFactors: vi.fn(),
  listSignals: vi.fn(),
  listRecordedForCheck: vi.fn(),
  getDirectoryEntry: vi.fn(),
}));

vi.mock('../../src/forge/sql/records', () => ({
  claimConfirmationClose: m.claim,
  finishFactor: m.finishFactor,
  getCheck: m.getCheck,
  insertSignal: vi.fn(),
  listFactors: m.listFactors,
  listSignals: m.listSignals,
  setCheckScore: vi.fn(),
  setCheckStatus: vi.fn(),
  setCheckStatusAtTier: vi.fn(),
}));
vi.mock('../../src/forge/jira', () => ({ closeConfirmationRequest: m.close }));
vi.mock('../../src/forge/sql/ledger', () => ({
  writeLedger: m.writeLedger,
  listRecordedForCheck: m.listRecordedForCheck,
}));
vi.mock('../../src/forge/kvs/store', () => ({ getPolicy: vi.fn() }));
vi.mock('../../src/forge/sql/db', () => ({ describeError: (e: unknown) => String(e) }));
vi.mock('../../src/forge/sql/directory', () => ({ getDirectoryEntry: m.getDirectoryEntry }));

const { closeOne, CLOSE_CLAIM_STALE_MS, reconcileCheck } =
  await import('../../src/forge/reconcile');

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const CHECK = { id: 'c1', issueId: '1001' };
const CLOSE = { factorId: 'f1', issueKey: 'ITH-2', outcome: 'other' as const };

let claimedAt: number | null;
let closed: boolean;

beforeEach(() => {
  vi.clearAllMocks();
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
  claimedAt = null;
  closed = false;
  m.claim.mockImplementation(async (_f: string, now: number, staleMs: number) => {
    await tick();
    if (claimedAt !== null && claimedAt >= now - staleMs) return false;
    claimedAt = now;
    return true;
  });
  m.close.mockImplementation(async () => {
    await tick();
    if (closed) return { ok: false, reason: 'no_transition', status: null };
    closed = true;
    return { ok: true, transitionId: '5' };
  });
});

describe('closeOne', () => {
  it('two at once: one transition and one ledger entry, never a false close_failed', async () => {
    await Promise.all([closeOne(CHECK, CLOSE, 'a'), closeOne(CHECK, CLOSE, 'b')]);
    expect(m.close).toHaveBeenCalledOnce();
    expect(m.writeLedger).toHaveBeenCalledOnce();
    expect(m.writeLedger.mock.calls[0]?.[0]).toMatchObject({
      eventId: 'confirmation.closed:f1',
      eventType: 'confirmation.closed',
    });
  });

  it('a claim left by a worker that stopped is taken over after 10 minutes', async () => {
    claimedAt = Date.now() - CLOSE_CLAIM_STALE_MS - 1;
    await closeOne(CHECK, CLOSE, null);
    expect(m.close).toHaveBeenCalledOnce();
    expect(CLOSE_CLAIM_STALE_MS).toBe(10 * 60 * 1000);
  });

  it('a fresh claim held by someone else means this worker does nothing', async () => {
    claimedAt = Date.now();
    await closeOne(CHECK, CLOSE, null);
    expect(m.close).not.toHaveBeenCalled();
    expect(m.writeLedger).not.toHaveBeenCalled();
  });

  it('before migration v003_2 has run, it closes as before', async () => {
    m.claim.mockRejectedValue(new Error('Unknown column close_claimed_at_ms'));
    await closeOne(CHECK, CLOSE, null);
    expect(m.close).toHaveBeenCalledOnce();
    expect(m.writeLedger.mock.calls[0]?.[0]).toMatchObject({ eventType: 'confirmation.closed' });
  });
});

describe('reconcileCheck closes what it finishes (1.1.2, check 9d121753)', () => {
  const NOW = Date.now();
  const check: Check = {
    id: 'c1',
    issueId: '1001',
    issueKey: 'ITH-30',
    projectId: '100',
    requestTypeId: '10',
    subjectAccountId: 'olivia',
    subjectSource: 'created_event',
    category: 'authentication_reset',
    channel: 'portal',
    score: 0,
    tier: 'low',
    tierFloor: null,
    policyVersion: 1,
    status: 'open',
    ownerChecksSent: 1,
    createdAtMs: NOW - 60 * 60_000,
    updatedAtMs: NOW - 60 * 60_000,
    cantSignInAtMs: null,
    demo: false,
  };
  const waiting = (id: string, over: Partial<Factor> = {}): Factor => ({
    id,
    checkId: 'c1',
    type: 'owner_check',
    status: 'awaiting_owner',
    subjectAccountId: 'olivia',
    confirmationIssueId: `2${id}`,
    confirmationIssueKey: `ITH-${id}`,
    codeHash: null,
    codeExpiresAtMs: null,
    codesIssued: 0,
    attempts: 0,
    sentByAccountId: 'agent',
    // The 30-minute response window ran out 5 minutes ago.
    expiresAtMs: NOW - 5 * 60_000,
    createdAtMs: NOW - 35 * 60_000,
    updatedAtMs: NOW - 35 * 60_000,
    finishedAtMs: null,
    approverAccountId: null,
    slot: null,
    ...over,
  });

  let factors: Factor[];

  beforeEach(() => {
    factors = [waiting('31')];
    m.getCheck.mockResolvedValue(check);
    m.listSignals.mockResolvedValue([]);
    m.listFactors.mockImplementation(async () => factors);
    m.listRecordedForCheck.mockResolvedValue([]);
    m.finishFactor.mockImplementation(async (id: string, _from: unknown, to: Factor['status']) => {
      factors = factors.map((f) =>
        f.id === id ? { ...f, status: to, finishedAtMs: NOW, updatedAtMs: NOW } : f,
      );
      return true;
    });
  });

  it('a panel load that expires an owner check closes its confirmation request at once', async () => {
    // As the agent panel calls it: no closeConfirmations.
    await reconcileCheck('c1', { policy: defaultPolicy() });
    expect(m.finishFactor).toHaveBeenCalledWith(
      '31',
      ['awaiting_owner'],
      'expired',
      expect.any(Number),
    );
    expect(m.close).toHaveBeenCalledOnce();
    expect(m.close).toHaveBeenCalledWith('ITH-31', 'other');
    const ids = m.writeLedger.mock.calls.map((c) => (c[0] as { eventId: string }).eventId);
    expect(ids).toContain('factor.expired:31');
    expect(ids).toContain('confirmation.closed:31');
  });

  it('a panel load that finishes nothing closes nothing, even an older unclosed request', async () => {
    factors = [waiting('32', { status: 'void', finishedAtMs: NOW - 60_000, expiresAtMs: null })];
    await reconcileCheck('c1', { policy: defaultPolicy() });
    expect(m.close).not.toHaveBeenCalled();
  });

  it('the sweep still closes the older one', async () => {
    factors = [waiting('32', { status: 'void', finishedAtMs: NOW - 60_000, expiresAtMs: null })];
    await reconcileCheck('c1', { policy: defaultPolicy(), closeConfirmations: true });
    expect(m.close).toHaveBeenCalledWith('ITH-32', 'other');
  });
});

describe('reconcileCheck and the manager on file (step 4, Q3)', () => {
  const NOW = Date.now();
  const check = {
    id: 'c1',
    issueId: '1001',
    issueKey: 'ITH-30',
    projectId: '100',
    requestTypeId: '10',
    subjectAccountId: 'olivia',
    subjectSource: 'created_event',
    category: 'authentication_reset',
    channel: 'portal',
    score: 0,
    tier: 'low',
    tierFloor: null,
    policyVersion: 1,
    status: 'open',
    ownerChecksSent: 0,
    createdAtMs: NOW - 60_000,
    updatedAtMs: NOW - 60_000,
    cantSignInAtMs: null,
    demo: false,
  } as Check;
  const approval = (over: Partial<Factor> = {}): Factor => ({
    id: 'a1',
    checkId: 'c1',
    type: 'manager_approval',
    status: 'awaiting_approver',
    subjectAccountId: 'olivia',
    confirmationIssueId: '2a1',
    confirmationIssueKey: 'ITH-60',
    codeHash: null,
    codeExpiresAtMs: null,
    codesIssued: 0,
    attempts: 0,
    sentByAccountId: 'agent',
    expiresAtMs: NOW + 20 * 60_000,
    createdAtMs: NOW - 60_000,
    updatedAtMs: NOW - 60_000,
    finishedAtMs: null,
    approverAccountId: 'max',
    slot: 1,
    ...over,
  });
  let factors: Factor[];

  beforeEach(() => {
    factors = [approval()];
    m.getCheck.mockResolvedValue(check);
    m.listSignals.mockResolvedValue([]);
    m.listFactors.mockImplementation(async () => factors);
    m.listRecordedForCheck.mockResolvedValue([]);
    m.finishFactor.mockImplementation(async (id: string, _from: unknown, to: Factor['status']) => {
      factors = factors.map((f) => (f.id === id ? { ...f, status: to, finishedAtMs: NOW } : f));
      return true;
    });
  });

  it('voids a waiting approval sent to someone who is no longer the manager', async () => {
    m.getDirectoryEntry.mockResolvedValue({ accountId: 'olivia', managerAccountId: 'nina' });
    await reconcileCheck('c1', { policy: defaultPolicy() });
    expect(m.getDirectoryEntry).toHaveBeenCalledWith('olivia');
    expect(m.finishFactor).toHaveBeenCalledWith(
      'a1',
      ['awaiting_approver'],
      'void',
      expect.any(Number),
    );
    const voided = m.writeLedger.mock.calls
      .map((c) => c[0] as { eventId: string; data: { reason?: string } })
      .find((e) => e.eventId === 'factor.voided:a1');
    expect(voided?.data.reason).toBe('The manager on file changed.');
    expect(m.close).toHaveBeenCalledWith('ITH-60', 'other');
  });

  it('keeps it while the manager is unchanged, and when the read fails', async () => {
    m.getDirectoryEntry.mockResolvedValue({ accountId: 'olivia', managerAccountId: 'max' });
    await reconcileCheck('c1', { policy: defaultPolicy() });
    m.getDirectoryEntry.mockRejectedValue(new Error('sql down'));
    await reconcileCheck('c1', { policy: defaultPolicy() });
    expect(m.finishFactor).not.toHaveBeenCalled();
  });

  it('does not read the directory when no approval waits', async () => {
    factors = [approval({ status: 'passed', finishedAtMs: NOW - 1000 })];
    await reconcileCheck('c1', { policy: defaultPolicy() });
    expect(m.getDirectoryEntry).not.toHaveBeenCalled();
  });
});
