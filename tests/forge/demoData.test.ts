// D68: step 12's setup and removal on the server, every boundary mocked. Mutation-checked: a
// row written for an account the setup doesn't own, a snapshot skipped or retaken, the demo list
// written after assess, or a removal that leaves rows unrestored, fails here.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  kv: {
    people: {} as Record<string, string>,
    issues: [] as { issueId: string; issueKey: string; scenario: string }[],
    snapshots: {} as Record<string, unknown>,
    seat: null as string | null,
  },
  order: [] as string[],
  writeLedgeredRow: vi.fn(),
  removeWhileLocked: vi.fn(),
  getStoredDirectoryRow: vi.fn(),
  createCustomerAsUser: vi.fn(),
  postAddCustomer: vi.fn(),
  raiseDemoRequest: vi.fn(),
  setDescriptionAsUser: vi.fn(),
  deleteIssueAsUser: vi.fn(),
  assessRequest: vi.fn(),
  markCheckDemo: vi.fn(),
  listDemoChecks: vi.fn(),
  deleteDemoChecks: vi.fn(),
  startDemoOwnerCheck: vi.fn(),
  takeImportLock: vi.fn(),
  releaseImportLock: vi.fn(),
  strayRow: false,
  ledger: [] as { eventType: string; data: Record<string, unknown> }[],
}));

vi.mock('../../src/forge/kvs/demo', () => ({
  getDemoPeople: () => Promise.resolve({ ...m.kv.people }),
  putDemoPeople: (p: Record<string, string>) => {
    m.kv.people = p;
    return Promise.resolve();
  },
  getDemoIssues: () => Promise.resolve([...m.kv.issues]),
  addDemoIssue: (i: (typeof m.kv.issues)[number]) => {
    m.order.push('list');
    m.kv.issues.push(i);
    return Promise.resolve();
  },
  keepDemoIssues: (issues: typeof m.kv.issues) => {
    m.kv.issues = [...issues];
    return Promise.resolve();
  },
  getSnapshots: () => Promise.resolve({ ...m.kv.snapshots }),
  putSnapshots: (s: Record<string, unknown>) => {
    m.kv.snapshots = s;
    return Promise.resolve();
  },
  clearSnapshots: () => {
    m.kv.snapshots = {};
    return Promise.resolve();
  },
  getDemoSeat: () => Promise.resolve(m.kv.seat),
  putDemoSeat: (s: string | null) => {
    m.kv.seat = s;
    return Promise.resolve();
  },
}));
vi.mock('../../src/core/demoData', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/demoData')>();
  return {
    ...actual,
    demoDirectoryRows: (input: Parameters<typeof actual.demoDirectoryRows>[0]) => [
      ...actual.demoDirectoryRows(input),
      ...(m.strayRow
        ? [
            {
              accountId: 'someone-else',
              managerAccountId: null,
              phone: '+1 202 555 0110',
              privileged: false,
              phoneSetAtMs: null,
            },
          ]
        : []),
    ],
  };
});
vi.mock('../../src/forge/directory', () => ({
  writeLedgeredRow: m.writeLedgeredRow,
  removeWhileLocked: m.removeWhileLocked,
}));
vi.mock('../../src/forge/sql/directory', () => ({
  getStoredDirectoryRow: m.getStoredDirectoryRow,
}));
vi.mock('../../src/forge/jira', () => ({
  createCustomerAsUser: m.createCustomerAsUser,
  postAddCustomer: m.postAddCustomer,
  raiseDemoRequest: m.raiseDemoRequest,
  setDescriptionAsUser: m.setDescriptionAsUser,
  deleteIssueAsUser: m.deleteIssueAsUser,
}));
vi.mock('../../src/forge/assess', () => ({ assessRequest: m.assessRequest }));
vi.mock('../../src/forge/sql/demo', () => ({
  markCheckDemo: m.markCheckDemo,
  listDemoChecks: m.listDemoChecks,
  deleteDemoChecks: m.deleteDemoChecks,
}));
vi.mock('../../src/forge/ownerCheck', () => ({ startDemoOwnerCheck: m.startDemoOwnerCheck }));
vi.mock('../../src/forge/kvs/directory', () => ({
  takeImportLock: m.takeImportLock,
  releaseImportLock: m.releaseImportLock,
}));
vi.mock('../../src/forge/secrets', () => ({
  isCodeKeyPresent: () => true,
  getPhoneKeys: () => ({ hash: Buffer.alloc(32, 1), encrypt: Buffer.alloc(32, 2) }),
  MISSING_KEY_MESSAGE: 'no key',
}));
vi.mock('../../src/forge/sql/db', () => ({ describeError: (e: unknown) => String(e) }));
vi.mock('../../src/forge/sql/ledger', () => ({
  writeLedger: (e: { eventType: string; data: Record<string, unknown> }) => {
    m.ledger.push(e);
    return Promise.resolve();
  },
}));

const demo = await import('../../src/forge/demoData');
const { defaultPolicy } = await import('../../src/core/policy');
const { DEMO_PEOPLE, DEMO_SCENARIOS, DEMO_TEXT, JUDGE_PHONE } =
  await import('../../src/core/demoData');

const JUDGE = 'judge-account';
const NOW = Date.UTC(2026, 11, 14, 12);
const policy = {
  ...defaultPolicy(),
  mappings: {
    '10': {
      requestTypeId: '10',
      serviceDeskId: '1',
      projectId: '100',
      category: 'authentication_reset' as const,
    },
    '30': {
      requestTypeId: '30',
      serviceDeskId: '1',
      projectId: '100',
      category: 'money_movement' as const,
    },
  },
  confirmation: { requestTypeId: '99', serviceDeskId: '1', projectId: '100' },
};
const written = () =>
  m.writeLedgeredRow.mock.calls.map(
    (c) =>
      c[0] as {
        accountId: string;
        managerAccountId: string | null;
        privileged: boolean;
        phoneMasked: string;
      },
  );

beforeEach(() => {
  vi.clearAllMocks();
  m.kv = { people: {}, issues: [], snapshots: {}, seat: null };
  m.order = [];
  m.ledger = [];
  m.strayRow = false;
  let n = 0;
  m.createCustomerAsUser.mockImplementation(() => {
    n += 1;
    return Promise.resolve({ kind: 'created', accountId: `person-${n}` });
  });
  m.postAddCustomer.mockResolvedValue({ status: 204, body: '' });
  m.getStoredDirectoryRow.mockResolvedValue(null);
  m.takeImportLock.mockResolvedValue(true);
  m.writeLedgeredRow.mockResolvedValue(undefined);
  m.assessRequest.mockImplementation(() => {
    m.order.push('assess');
    return Promise.resolve('scored');
  });
  m.markCheckDemo.mockResolvedValue(true);
  m.startDemoOwnerCheck.mockResolvedValue({ ok: true, tone: 'success', message: 'sent' });
  m.raiseDemoRequest.mockImplementation((input: { requestTypeId: string }) =>
    Promise.resolve({
      issueId: `i-${input.requestTypeId}-${m.kv.issues.length}`,
      issueKey: `ITH-${m.kv.issues.length + 1}`,
      descriptionSent: true,
    }),
  );
  m.setDescriptionAsUser.mockImplementation(() => {
    m.order.push('describe');
    return Promise.resolve(204);
  });
});

describe('setupDemoPeople', () => {
  it('refuses with nothing mapped', async () => {
    expect(await demo.setupDemoPeople(defaultPolicy(), JUDGE)).toMatchObject({ ok: false });
    expect(m.createCustomerAsUser).not.toHaveBeenCalled();
  });

  it('creates the eight as the admin, adds them to the desk, and reuses them on a second run', async () => {
    await demo.setupDemoPeople(policy, JUDGE);
    expect(m.createCustomerAsUser).toHaveBeenCalledTimes(8);
    expect(
      m.createCustomerAsUser.mock.calls.every((c) => String(c[0]).endsWith('@example.com')),
    ).toBe(true);
    expect(Object.keys(m.kv.people)).toHaveLength(8);
    expect(m.postAddCustomer).toHaveBeenCalledTimes(8);
    m.createCustomerAsUser.mockClear();
    await demo.setupDemoPeople(policy, JUDGE);
    expect(m.createCustomerAsUser).not.toHaveBeenCalled();
  });

  it('an address that already has an account it did not make is skipped, never guessed', async () => {
    m.createCustomerAsUser.mockResolvedValueOnce({ kind: 'exists' });
    const r = await demo.setupDemoPeople(policy, JUDGE);
    expect(r).toMatchObject({ ok: true, tone: 'warning' });
    expect(Object.keys(m.kv.people)).toHaveLength(7);
    expect(JSON.stringify(m.ledger)).not.toMatch(/@|Whitfield/);
  });
});

describe('setupDemoDirectory', () => {
  beforeEach(() => {
    m.kv.people = Object.fromEntries(DEMO_PEOPLE.map((p, i) => [p.key, `person-${i + 1}`]));
  });

  it('writes the people and exactly one row for the judge: not privileged, 555-0100, no manager (M)', async () => {
    await demo.setupDemoDirectory(JUDGE, null, NOW);
    const rows = written();
    expect(rows).toHaveLength(9);
    const judge = rows.filter((r) => r.accountId === JUDGE);
    expect(judge).toHaveLength(1);
    expect(judge[0]).toMatchObject({
      managerAccountId: null,
      privileged: false,
      phoneMasked: '•••• 00',
    });
    expect(JUDGE_PHONE.endsWith('0100')).toBe(true);
    expect(m.writeLedgeredRow.mock.calls.every((c) => c[1] === 'demo')).toBe(true);
  });

  it('never writes an account outside the people, the judge and the picked seat (M)', async () => {
    await demo.setupDemoDirectory(JUDGE, 'seat-account', NOW);
    const allowed = new Set([JUDGE, 'seat-account', ...Object.values(m.kv.people)]);
    expect(written().every((r) => allowed.has(r.accountId))).toBe(true);
    expect(written().find((r) => r.accountId === 'seat-account')?.managerAccountId).toBe(JUDGE);
  });

  it('the server refuses the whole write if any row is for an account it does not own (M)', async () => {
    m.strayRow = true;
    expect(await demo.setupDemoDirectory(JUDGE, null, NOW)).toMatchObject({ ok: false });
    expect(m.writeLedgeredRow).not.toHaveBeenCalled();
  });

  it('snapshots each row before overwriting it, once, as stored (M)', async () => {
    const judgeRow = {
      accountId: JUDGE,
      managerAccountId: 'boss',
      phoneEnc: 'enc',
      phoneMasked: '•••• 99',
      phoneHash: 'h',
      privileged: true,
      source: 'csv',
      managerSetAtMs: null,
      phoneSetAtMs: null,
    };
    m.getStoredDirectoryRow.mockImplementation((id: string) =>
      Promise.resolve(id === JUDGE ? judgeRow : null),
    );
    await demo.setupDemoDirectory(JUDGE, null, NOW);
    expect(m.kv.snapshots[JUDGE]).toEqual(judgeRow);
    expect(m.kv.snapshots['person-1']).toBeNull();
    // A second run must not overwrite the snapshot with the demo row.
    m.getStoredDirectoryRow.mockResolvedValue({ ...judgeRow, source: 'demo', privileged: false });
    await demo.setupDemoDirectory(JUDGE, null, NOW);
    expect(m.kv.snapshots[JUDGE]).toEqual(judgeRow);
  });

  it('waits for a running import', async () => {
    m.takeImportLock.mockResolvedValue(false);
    expect(await demo.setupDemoDirectory(JUDGE, null, NOW)).toMatchObject({ ok: false });
    expect(m.writeLedgeredRow).not.toHaveBeenCalled();
  });
});

describe('setupDemoScenario', () => {
  beforeEach(() => {
    m.kv.people = Object.fromEntries(DEMO_PEOPLE.map((p, i) => [p.key, `person-${i + 1}`]));
  });

  it('raises on behalf of the subject, lists the issue before assess (M), marks it demo', async () => {
    const r = await demo.setupDemoScenario(policy, JUDGE, 'lockout');
    expect(r).toMatchObject({ ok: true });
    expect(m.raiseDemoRequest).toHaveBeenCalledWith(
      expect.objectContaining({ onBehalfOf: 'person-1', requestTypeId: '10' }),
    );
    expect(m.order).toEqual(['list', 'assess']);
    expect(m.markCheckDemo).toHaveBeenCalledWith(m.kv.issues[0]?.issueId);
    expect(m.startDemoOwnerCheck).not.toHaveBeenCalled();
    // The app raises it; the admin who clicked is who it is scored as raised by.
    expect(m.assessRequest).toHaveBeenCalledWith(
      policy,
      expect.objectContaining({ reporterAtCreation: 'person-1', demoRaisedBy: JUDGE }),
    );
  });

  it("a refused raise shows Jira's reason, and lists, assesses and ledgers nothing", async () => {
    m.raiseDemoRequest.mockResolvedValueOnce({
      refused: {
        status: 401,
        i18nKey: 'sd.request.create.error.permission.requestor',
        message: 'They need the customer role.',
      },
    });
    expect(await demo.setupDemoScenario(policy, JUDGE, 'lockout')).toEqual({
      ok: false,
      tone: 'error',
      message:
        `${DEMO_SCENARIOS[0]?.title}: Jira refused to raise this request (HTTP 401, ` +
        "sd.request.create.error.permission.requestor). Jira's reason: They need the customer role.",
    });
    expect(m.kv.issues).toEqual([]);
    expect(m.assessRequest).not.toHaveBeenCalled();
    expect(m.ledger).toEqual([]);
  });

  it('the owner seat is the judge by default, and only that scenario sends the owner check', async () => {
    await demo.setupDemoScenario(policy, JUDGE, 'owner_seat');
    expect(m.raiseDemoRequest).toHaveBeenCalledWith(expect.objectContaining({ onBehalfOf: JUDGE }));
    expect(m.startDemoOwnerCheck).toHaveBeenCalledWith(
      { id: m.kv.issues[0]?.issueId, key: m.kv.issues[0]?.issueKey },
      [m.kv.issues[0]?.issueId],
    );
  });

  it('the bank-details scenario uses the money-movement type', async () => {
    await demo.setupDemoScenario(policy, JUDGE, 'fresh_number');
    expect(m.raiseDemoRequest).toHaveBeenCalledWith(
      expect.objectContaining({ requestTypeId: '30' }),
    );
  });

  it('passes the neutral sentence for required text fields, and edits nothing when the raise carried the text', async () => {
    await demo.setupDemoScenario(policy, JUDGE, 'lockout');
    expect(m.raiseDemoRequest).toHaveBeenCalledWith(
      expect.objectContaining({ field: DEMO_TEXT.requiredField }),
    );
    expect(m.setDescriptionAsUser).not.toHaveBeenCalled();
  });

  it('D76: a type without description gets the text by an edit, after the list and before assess', async () => {
    m.raiseDemoRequest.mockResolvedValueOnce({
      issueId: 'i-10-0',
      issueKey: 'ITH-1',
      descriptionSent: false,
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const r = await demo.setupDemoScenario(policy, JUDGE, 'lockout');
    const lockout = DEMO_SCENARIOS.find((s) => s.key === 'lockout');
    expect(m.setDescriptionAsUser).toHaveBeenCalledWith('ITH-1', [lockout?.description]);
    expect(m.order).toEqual(['list', 'describe', 'assess']);
    expect(r).toMatchObject({ ok: true, tone: 'success' });
    expect(String((r as { message: string }).message)).not.toContain(DEMO_TEXT.textMissing);
    expect(log.mock.calls.map((c) => String(c[0]))).toContain(
      'Demo scenario created scenario=lockout issue=i-10-0 text=edited',
    );
    log.mockRestore();
  });

  it('D76: a failed edit still creates the scenario, and the message says the cues are missing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const failure of [
      () => Promise.resolve(400),
      () => Promise.reject(new Error('Olivia network')),
    ]) {
      m.kv.issues = [];
      m.ledger = [];
      m.order = [];
      m.raiseDemoRequest.mockResolvedValueOnce({
        issueId: 'i-10-0',
        issueKey: 'ITH-1',
        descriptionSent: false,
      });
      m.setDescriptionAsUser.mockImplementationOnce(failure);
      const r = await demo.setupDemoScenario(policy, JUDGE, 'lockout');
      expect(r).toMatchObject({ ok: true, tone: 'warning' });
      expect((r as { message: string }).message).toBe(
        `${DEMO_SCENARIOS[0]?.title}: ITH-1. ${DEMO_TEXT.textMissing}`,
      );
      expect(m.order).toEqual(['list', 'assess']);
      expect(m.markCheckDemo).toHaveBeenLastCalledWith('i-10-0');
      expect(m.ledger.map((e) => e.eventType)).toEqual(['demo.scenario_created']);
    }
    const logged = warn.mock.calls.map((c) => String(c[0]));
    expect(logged).toEqual([
      'Demo description not set status=400',
      'Demo description not set status=error',
    ]);
    warn.mockRestore();
  });

  it('refuses without a mapping, and the owner seat without a confirmation type', async () => {
    expect(await demo.setupDemoScenario(defaultPolicy(), JUDGE, 'lockout')).toMatchObject({
      ok: false,
    });
    expect(
      await demo.setupDemoScenario({ ...policy, confirmation: null }, JUDGE, 'owner_seat'),
    ).toMatchObject({ ok: false });
    expect(m.raiseDemoRequest).not.toHaveBeenCalled();
  });
});

describe('removeDemoData', () => {
  it('deletes the requests and confirmations, the demo checks, restores or removes every row (M)', async () => {
    m.kv.issues = [{ issueId: 'i1', issueKey: 'ITH-1', scenario: 'lockout' }];
    const judgeRow = {
      accountId: JUDGE,
      managerAccountId: 'boss',
      phoneEnc: 'enc',
      phoneMasked: '•••• 99',
      phoneHash: 'h',
      privileged: true,
      source: 'csv',
      managerSetAtMs: null,
      phoneSetAtMs: null,
    };
    m.kv.snapshots = { [JUDGE]: judgeRow, 'person-1': null };
    m.listDemoChecks.mockResolvedValue({
      checkIds: ['c1'],
      issueIds: ['i1'],
      confirmationKeys: ['ITH-2'],
      confirmationsByCheck: { c1: ['ITH-2'] },
    });
    m.deleteDemoChecks.mockResolvedValue(1);
    m.deleteIssueAsUser.mockResolvedValue(true);
    m.getStoredDirectoryRow.mockImplementation((id: string) =>
      Promise.resolve({ ...judgeRow, accountId: id, source: 'demo' }),
    );
    m.removeWhileLocked.mockResolvedValue('removed');
    const r = await demo.removeDemoData(JUDGE);
    expect(r).toMatchObject({ ok: true, tone: 'success' });
    expect(m.deleteIssueAsUser.mock.calls.map((c) => c[0]).sort()).toEqual(['ITH-1', 'ITH-2']);
    expect(m.deleteDemoChecks).toHaveBeenCalled();
    expect(m.writeLedgeredRow).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: JUDGE,
        managerAccountId: 'boss',
        privileged: true,
        phoneEnc: 'enc',
      }),
      'csv',
      expect.any(String),
      JUDGE,
    );
    expect(m.removeWhileLocked).toHaveBeenCalledWith('person-1', JUDGE);
    expect(m.kv.snapshots).toEqual({});
    expect(m.kv.issues).toEqual([]);
    expect(m.ledger.at(-1)).toMatchObject({
      eventType: 'demo.removed',
      data: { issuesDeleted: 2, rowsRestored: 1, rowsRemoved: 1, rowsLeftAsImported: 0 },
    });
    expect(String((r as { message: string }).message)).toContain('stay on the site');
  });

  it('leaves a row a real import has written since, and says so (audit C13, M)', async () => {
    const real = { accountId: JUDGE, managerAccountId: 'new-boss', source: 'csv' };
    m.kv.snapshots = { [JUDGE]: { ...real, managerAccountId: 'old-boss' }, 'person-1': null };
    m.getStoredDirectoryRow.mockImplementation((id: string) =>
      Promise.resolve({ ...real, accountId: id }),
    );
    m.listDemoChecks.mockResolvedValue({ checkIds: [], issueIds: [], confirmationKeys: [] });
    m.deleteDemoChecks.mockResolvedValue(0);
    const r = await demo.removeDemoData(JUDGE);
    expect(m.writeLedgeredRow).not.toHaveBeenCalled();
    expect(m.removeWhileLocked).not.toHaveBeenCalled();
    expect(String((r as { message: string }).message)).toContain('2 rows imported since then');
    expect(m.ledger.at(-1)?.data).toMatchObject({
      rowsRestored: 0,
      rowsRemoved: 0,
      rowsLeftAsImported: 2,
    });
  });

  it('load, import, load again, remove: the imported row comes back (audit C13, M)', async () => {
    m.kv.people = {};
    const table = new Map<string, Record<string, unknown>>();
    m.getStoredDirectoryRow.mockImplementation((id: string) =>
      Promise.resolve(table.get(id) ?? null),
    );
    m.writeLedgeredRow.mockImplementation((row: Record<string, unknown>, source: string) => {
      table.set(String(row.accountId), { ...row, source });
      return Promise.resolve();
    });
    m.listDemoChecks.mockResolvedValue({ checkIds: [], issueIds: [], confirmationKeys: [] });
    m.deleteDemoChecks.mockResolvedValue(0);
    await demo.setupDemoDirectory(JUDGE, null, NOW);
    expect(m.kv.snapshots[JUDGE]).toBeNull();
    table.set(JUDGE, { accountId: JUDGE, managerAccountId: 'boss', source: 'csv' });
    await demo.setupDemoDirectory(JUDGE, null, NOW);
    expect(table.get(JUDGE)?.source).toBe('demo');
    await demo.removeDemoData(JUDGE);
    expect(table.get(JUDGE)).toMatchObject({ managerAccountId: 'boss', source: 'csv' });
  });

  it('refuses before anything changes while an import holds the lock (audit C13, M)', async () => {
    m.kv.issues = [{ issueId: 'i1', issueKey: 'ITH-1', scenario: 'lockout' }];
    m.kv.snapshots = { 'person-1': null };
    m.takeImportLock.mockResolvedValue(false);
    expect(await demo.removeDemoData(JUDGE)).toEqual({
      ok: false,
      tone: 'error',
      message: DEMO_TEXT.importRunning,
    });
    expect(m.deleteIssueAsUser).not.toHaveBeenCalled();
    expect(m.kv.snapshots).toEqual({ 'person-1': null });
  });

  it('gives the lock back before the Jira deletes, and when a row fails', async () => {
    m.kv.issues = [{ issueId: 'i1', issueKey: 'ITH-1', scenario: 'lockout' }];
    m.listDemoChecks.mockResolvedValue({ checkIds: [], issueIds: [], confirmationKeys: [] });
    m.deleteDemoChecks.mockResolvedValue(0);
    m.deleteIssueAsUser.mockImplementation(() => {
      expect(m.releaseImportLock).toHaveBeenCalledTimes(1);
      return Promise.resolve(true);
    });
    await demo.removeDemoData(JUDGE);
    expect(m.deleteIssueAsUser).toHaveBeenCalled();
    m.releaseImportLock.mockClear();
    m.kv.snapshots = { 'person-1': null };
    m.getStoredDirectoryRow.mockRejectedValue(new Error('sql down'));
    await expect(demo.removeDemoData(JUDGE)).rejects.toThrow('sql down');
    expect(m.releaseImportLock).toHaveBeenCalledTimes(1);
  });

  it('lists the requests it could not delete', async () => {
    m.kv.issues = [{ issueId: 'i1', issueKey: 'ITH-1', scenario: 'lockout' }];
    m.listDemoChecks.mockResolvedValue({ checkIds: [], issueIds: [], confirmationKeys: [] });
    m.deleteDemoChecks.mockResolvedValue(0);
    m.deleteIssueAsUser.mockResolvedValue(false);
    const r = await demo.removeDemoData(JUDGE);
    expect(r).toMatchObject({ tone: 'warning' });
    expect(String((r as { message: string }).message)).toContain('ITH-1');
  });

  it('a request it could not delete stays listed, and its check stays demo (M)', async () => {
    m.kv.issues = [
      { issueId: 'i1', issueKey: 'ITH-1', scenario: 'lockout' },
      { issueId: 'i3', issueKey: 'ITH-3', scenario: 'agent' },
    ];
    m.kv.seat = 'seat';
    m.listDemoChecks.mockResolvedValue({
      checkIds: ['c1', 'c3'],
      issueIds: ['i1', 'i3'],
      confirmationKeys: ['ITH-2', 'ITH-4'],
      confirmationsByCheck: { c1: ['ITH-2'], c3: ['ITH-4'] },
    });
    m.deleteDemoChecks.mockResolvedValue(1);
    m.deleteIssueAsUser.mockImplementation((k: string) => Promise.resolve(k !== 'ITH-3'));
    const r = await demo.removeDemoData(JUDGE);
    expect(r).toMatchObject({ tone: 'warning' });
    // The kept request's confirmation is left with it; the deleted one's is removed.
    expect(m.deleteIssueAsUser.mock.calls.map((c) => c[0]).sort()).toEqual([
      'ITH-1',
      'ITH-2',
      'ITH-3',
    ]);
    expect(m.deleteDemoChecks).toHaveBeenCalledWith(
      expect.objectContaining({ checkIds: ['c1'], issueIds: ['i1'] }),
    );
    expect(m.kv.issues).toEqual([{ issueId: 'i3', issueKey: 'ITH-3', scenario: 'agent' }]);
    expect(m.kv.seat).toBe('seat');
    expect(m.ledger.at(-1)).toMatchObject({
      eventType: 'demo.removed',
      data: { issuesDeleted: 2, issuesLeft: 1, scenariosKept: 1 },
    });
    // A second run once it can be deleted finishes the job.
    m.deleteIssueAsUser.mockResolvedValue(true);
    m.listDemoChecks.mockResolvedValue({
      checkIds: ['c3'],
      issueIds: ['i3'],
      confirmationKeys: ['ITH-4'],
      confirmationsByCheck: { c3: ['ITH-4'] },
    });
    await demo.removeDemoData(JUDGE);
    expect(m.deleteDemoChecks).toHaveBeenLastCalledWith(
      expect.objectContaining({ checkIds: ['c3'] }),
    );
    expect(m.kv.issues).toEqual([]);
    expect(m.kv.seat).toBeNull();
  });

  it('removableChecks: a check of an unlisted request is removable; a kept one never is', () => {
    const refs = {
      checkIds: ['c1', 'c2', 'c3'],
      issueIds: ['i1', 'orphan', 'i3'],
      confirmationKeys: ['K1', 'K3'],
      confirmationsByCheck: { c1: ['K1'], c3: ['K3'] },
    };
    expect(demo.removableChecks(refs, new Set(['i3']))).toEqual({
      checkIds: ['c1', 'c2'],
      issueIds: ['i1', 'orphan'],
      confirmationKeys: ['K1'],
      confirmationsByCheck: { c1: ['K1'], c2: [] },
    });
  });
});
