// D60: the teammate vouch on the server: the shortlist read as the agent, the send that builds it
// again and refuses a pick not on it, step 4's delivery with type teammate_vouch, and the
// teammate's answer (guarded by approver = viewer; Reject denies and starts the response). SQL,
// the ledger, Jira, the graph and KVS are mocked at their module boundaries. Mutation-checked:
// trusting the client's pick, or a Reject that doesn't deny or queue the response, fails here.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GRAPH_UNAVAILABLE_TEXT } from '../../src/core/graph';
import { defaultPolicy } from '../../src/core/policy';
import type { Check, Factor } from '../../src/forge/sql/records';

const m = vi.hoisted(() => ({
  enqueueImpersonation: vi.fn(),
  records: {
    answerManagerApproval: vi.fn(),
    answerTeammateVouch: vi.fn(),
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
    canTransitionIssue: vi.fn(),
    getDisplayName: vi.fn(),
    getIssueFacts: vi.fn(),
    getAppAccountId: vi.fn(),
    postAddCustomer: vi.fn(),
    postConfirmationRequest: vi.fn(),
    setConfirmationProperty: vi.fn(),
  },
  graph: { teamsOfUser: vi.fn(), membersOfTeam: vi.fn() },
  directory: { getDirectoryEntry: vi.fn(), getDirectoryTimes: vi.fn() },
  getPolicy: vi.fn(),
  reconcileQuietly: vi.fn(),
  closeOne: vi.fn(),
  isMigrationPending: vi.fn(),
}));

vi.mock('../../src/forge/sql/records', () => m.records);
vi.mock('../../src/forge/sql/ledger', () => ({
  writeLedger: m.writeLedger,
  storedActor: (id: string | null) => Promise.resolve(id ? `ref:${id}` : null),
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
vi.mock('../../src/forge/graph', () => m.graph);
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

const vouch = await import('../../src/forge/vouch');
const ap = await import('../../src/forge/approval');

const ISSUE = { id: '1001', key: 'ITH-52' };
const SUBJECT = 'olivia';
const MANAGER = 'max';
const AGENT = 'agent';
const TESS = 'tess';
const TEAM = 'ari:cloud:identity::team/t1';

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

function factor(over: Partial<Factor> = {}): Factor {
  return {
    id: 'v1',
    checkId: 'c1',
    type: 'teammate_vouch',
    status: 'awaiting_approver',
    subjectAccountId: SUBJECT,
    confirmationIssueId: '2001',
    confirmationIssueKey: 'ITH-61',
    codeHash: null,
    codeExpiresAtMs: null,
    codesIssued: 0,
    attempts: 0,
    sentByAccountId: AGENT,
    expiresAtMs: Date.now() + 30 * 60_000,
    createdAtMs: 1,
    updatedAtMs: 1,
    finishedAtMs: null,
    approverAccountId: TESS,
    slot: 1,
    ...over,
  };
}

type Entry = { eventId: string; eventType: string; actorAccountId: string | null; data: object };
const entries = () => m.writeLedger.mock.calls.map((c) => c[0] as Entry);
let logs: string[];

function teamOf(members: string[]) {
  m.graph.teamsOfUser.mockResolvedValue({
    ok: true,
    value: [{ ari: TEAM, name: 'Payroll' }],
    ms: 5,
  });
  m.graph.membersOfTeam.mockResolvedValue({ ok: true, value: members, ms: 5 });
}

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
  m.jira.getIssueFacts.mockResolvedValue({ creatorId: SUBJECT });
  m.jira.getAppAccountId.mockResolvedValue('countersign-app');
  m.jira.postConfirmationRequest.mockResolvedValue({
    status: 201,
    body: JSON.stringify({ issueId: '2002', issueKey: 'ITH-61' }),
  });
  m.jira.postAddCustomer.mockResolvedValue({ status: 204, body: '' });
  m.jira.setConfirmationProperty.mockResolvedValue(undefined);
  m.directory.getDirectoryEntry.mockResolvedValue({
    accountId: SUBJECT,
    managerAccountId: MANAGER,
    phoneHash: null,
  });
  m.records.getCheckByIssue.mockResolvedValue(check());
  m.records.getCheck.mockResolvedValue(check());
  m.records.listFactors.mockResolvedValue([]);
  m.records.listSignals.mockResolvedValue([]);
  m.records.insertFactor.mockResolvedValue(undefined);
  m.records.finishFactor.mockResolvedValue(true);
  m.records.answerTeammateVouch.mockResolvedValue(true);
  m.records.denyCheck.mockResolvedValue(true);
  m.reconcileQuietly.mockResolvedValue(null);
  m.isMigrationPending.mockResolvedValue(false);
  teamOf([SUBJECT, AGENT, MANAGER, 'countersign-app', TESS, 'tom']);
});

describe('the shortlist', () => {
  it('lists the teammates this agent can see, minus the excluded', async () => {
    const r = await vouch.getVouchShortlist(ISSUE, AGENT);
    expect(r).toEqual({
      state: 'ready',
      teams: 1,
      candidates: [
        { accountId: TESS, teamName: 'Payroll', sharedTeams: 1 },
        { accountId: 'tom', teamName: 'Payroll', sharedTeams: 1 },
      ],
    });
    expect(m.graph.teamsOfUser).toHaveBeenCalledWith(SUBJECT);
    expect(logs.join('\n')).not.toMatch(/tess|tom|olivia|Payroll/);
  });

  it('has an empty state and an error state', async () => {
    m.graph.teamsOfUser.mockResolvedValue({ ok: true, value: [], ms: 1 });
    expect(await vouch.getVouchShortlist(ISSUE, AGENT)).toEqual({ state: 'no_teams' });
    teamOf([SUBJECT, AGENT]);
    expect(await vouch.getVouchShortlist(ISSUE, AGENT)).toEqual({ state: 'empty', teams: 1 });
    m.graph.teamsOfUser.mockResolvedValue({ ok: false, code: 'forbidden', status: 403, ms: 1 });
    expect(await vouch.getVouchShortlist(ISSUE, AGENT)).toEqual({
      state: 'unavailable',
      code: 'forbidden',
    });
  });
});

describe('sending a vouch', () => {
  it('raises the request for the teammate and ledgers counts, never names', async () => {
    const r = await vouch.sendTeammateVouch(ISSUE, AGENT, TESS);
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('Vouch request sent') });
    expect(m.records.insertFactor).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'teammate_vouch', approverAccountId: TESS, slot: 1 }),
    );
    expect(m.jira.postConfirmationRequest).toHaveBeenCalledWith(
      expect.objectContaining({ onBehalfOf: TESS }),
    );
    const sent = entries().find((e) => e.eventType === 'teammate_vouch.sent');
    expect(sent).toMatchObject({
      actorAccountId: AGENT,
      data: { type: 'teammate_vouch', approver: 'ref:tess', sharedTeams: 1, shortlistSize: 2 },
    });
    expect(JSON.stringify(sent)).not.toContain('Payroll');
  });

  it("refuses a pick that isn't on the shortlist the server builds now (M)", async () => {
    teamOf([SUBJECT, AGENT, 'tom']);
    const r = await vouch.sendTeammateVouch(ISSUE, AGENT, TESS);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('shortlist') });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
    expect(entries()[0]).toMatchObject({
      eventType: 'approval.refused',
      data: { type: 'teammate_vouch', reason: 'not_on_shortlist' },
    });
  });

  it('refuses the manager on file, even when they are in the team (M)', async () => {
    const r = await vouch.sendTeammateVouch(ISSUE, AGENT, MANAGER);
    expect(r).toMatchObject({ ok: false });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
  });

  it('refuses when the graph cannot be read (F4)', async () => {
    m.graph.membersOfTeam.mockResolvedValue({ ok: false, code: 'no_scope', status: 401, ms: 1 });
    expect(await vouch.sendTeammateVouch(ISSUE, AGENT, TESS)).toMatchObject({
      ok: false,
      message: GRAPH_UNAVAILABLE_TEXT,
    });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
  });

  it('D23: the requester sending is refused before the graph is read', async () => {
    expect(await vouch.sendTeammateVouch(ISSUE, SUBJECT, TESS)).toMatchObject({ ok: false });
    expect(m.graph.teamsOfUser).not.toHaveBeenCalled();
  });

  it('refuses a second while one waits', async () => {
    m.records.listFactors.mockResolvedValue([factor()]);
    expect(await vouch.sendTeammateVouch(ISSUE, AGENT, 'tom')).toMatchObject({
      ok: false,
      message: 'A vouch request is already waiting for a teammate.',
    });
  });
});

describe("the teammate's answer", () => {
  beforeEach(() => {
    m.records.getFactorByConfirmationKey.mockResolvedValue(factor());
    m.records.listFactors.mockResolvedValue([factor()]);
  });

  it('approves as the teammate through the guarded vouch write', async () => {
    const r = await ap.approveAsApprover('ITH-61', TESS, {
      spokeDirectly: true,
      subjectAsked: true,
    });
    expect(r).toMatchObject({ ok: true });
    expect(m.records.answerTeammateVouch).toHaveBeenCalledWith(
      'v1',
      TESS,
      'passed',
      expect.any(Number),
    );
    expect(m.records.answerManagerApproval).not.toHaveBeenCalled();
    expect(entries()[0]).toMatchObject({
      eventId: 'teammate.approved:v1',
      eventType: 'teammate.approved',
      actorAccountId: TESS,
    });
  });

  it('a changed manager on file does not touch a vouch', async () => {
    m.directory.getDirectoryEntry.mockResolvedValue({
      accountId: SUBJECT,
      managerAccountId: 'nina',
    });
    expect(
      await ap.approveAsApprover('ITH-61', TESS, { spokeDirectly: true, subjectAsked: true }),
    ).toMatchObject({ ok: true });
  });

  it('refuses anyone but the teammate it was sent to (M)', async () => {
    expect(await ap.rejectAsApprover('ITH-61', 'eve')).toHaveProperty('error');
    expect(m.records.answerTeammateVouch).not.toHaveBeenCalled();
    expect(m.records.denyCheck).not.toHaveBeenCalled();
  });

  it('Reject denies the check at Critical and starts the impersonation response (M)', async () => {
    const r = await ap.rejectAsApprover('ITH-61', TESS);
    expect(r).toMatchObject({ ok: true });
    expect(m.records.answerTeammateVouch).toHaveBeenCalledWith(
      'v1',
      TESS,
      'denied',
      expect.any(Number),
    );
    expect(m.records.denyCheck).toHaveBeenCalledWith('c1', expect.any(Number), expect.any(Number));
    expect(entries()[0]).toMatchObject({
      eventId: 'teammate.rejected:v1',
      eventType: 'teammate.rejected',
      data: { type: 'teammate_vouch', tier: 'critical' },
    });
    expect(m.enqueueImpersonation).toHaveBeenCalledWith('c1');
  });

  it('a write the database refused is a race, never "manager changed"', async () => {
    m.records.answerTeammateVouch.mockResolvedValue(false);
    const r = await ap.rejectAsApprover('ITH-61', TESS);
    expect(r).toEqual({ error: 'This approval was already answered. Reload the page.' });
    expect(entries().map((e) => e.eventType)).not.toContain('approval.refused');
  });

  it('the portal view words the wait for a teammate', async () => {
    const v = await ap.getApprovalView('ITH-61', 'someone');
    expect(v).toMatchObject({ kind: 'approval', type: 'teammate_vouch', view: 'waiting' });
  });

  it('the teammate is asked to vouch, not to approve as a manager', async () => {
    const v = await ap.getApprovalView('ITH-61', TESS);
    expect(v).toMatchObject({ kind: 'approval', type: 'teammate_vouch', view: 'approve' });
    expect(v?.question?.body).toMatch(
      /^You're on a team with .+, so the help desk asked you to vouch for them\. /,
    );
    expect(v?.question?.body).toContain("Don't use a number the caller gave you.");
  });
});
