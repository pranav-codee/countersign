// The validator's own wiring (finding 15): what it reads, in which order, and how a failure
// in any read changes the decision. The Forge modules are mocked at their boundaries.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultPolicy, type Policy } from '../../src/core/policy';
import type { GateRow } from '../../src/forge/sql/records';

const mocks = vi.hoisted(() => ({
  getPolicy: vi.fn(),
  readGateRow: vi.fn(),
  readPurgedAt: vi.fn(),
  readPassMarks: vi.fn(),
  getRequestInfo: vi.fn(),
  push: vi.fn(),
}));

vi.mock('../../src/forge/kvs/store', () => ({ getPolicy: mocks.getPolicy }));
vi.mock('../../src/forge/sql/records', () => ({
  readGateRow: mocks.readGateRow,
  readPurgedAt: mocks.readPurgedAt,
  readPassMarks: mocks.readPassMarks,
}));
vi.mock('../../src/forge/jira', () => ({ getRequestInfo: mocks.getRequestInfo }));
vi.mock('../../src/forge/queues', () => ({ gateEventsQueue: { push: mocks.push } }));
vi.mock('@forge/sql', () => ({ sql: {} }));
vi.mock('../../src/forge/sql/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/forge/sql/db')>()),
  describeError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

const { verifiedGate, finishedGate } = await import('../../src/forge/validators');

const mappedPolicy = (mode: Policy['mode']): Policy => ({
  ...defaultPolicy(),
  mode,
  mappings: {
    '10': {
      requestTypeId: '10',
      serviceDeskId: '1',
      projectId: '100',
      category: 'authentication_reset',
    },
  },
});

const args = (issueId: string | null = '1001') => ({
  issue: issueId ? { id: issueId, key: 'ITH-1' } : undefined,
  transition: { from: { id: '1' }, to: { id: '5' } },
  user: { accountId: 'agent-1' },
});

const row = (over: Partial<GateRow> = {}): GateRow => ({
  mapped: null,
  checkId: null,
  status: null,
  tier: null,
  tierValid: false,
  tierFloor: null,
  tierFloorValid: true,
  signalPoints: 0,
  freshRoots: [],
  passedTypes: [],
  hasDeniedFactor: false,
  deniedTypes: [],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  mocks.push.mockResolvedValue(undefined);
  mocks.readPurgedAt.mockResolvedValue(null);
  mocks.readPassMarks.mockImplementation(() =>
    Promise.resolve({ lastPassedAtMs: Date.now(), reporterChanged: false, typeChanged: false }),
  );
});

describe('validator wiring', () => {
  it('blocks in enforce mode when the policy cannot be read (finding 21)', async () => {
    mocks.getPolicy.mockRejectedValue(new Error('kvs down'));
    mocks.readGateRow.mockResolvedValue(row({ mapped: false }));
    const r = await verifiedGate(args());
    expect(r.result).toBe(false);
    expect(mocks.getRequestInfo).not.toHaveBeenCalled();
    expect(mocks.push).toHaveBeenCalledOnce();
  });

  it('with no issue id, uses the policy mode: monitor lets it through but records it', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('monitor'));
    const r = await verifiedGate(args(null));
    expect(r.result).toBe(true);
    expect(mocks.readGateRow).not.toHaveBeenCalled();
  });

  it('with no issue id in enforce mode, blocks', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    expect((await verifiedGate(args(null))).result).toBe(false);
  });

  it('treats an unreadable check row as a storage failure, never as "no check" (finding 6)', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockResolvedValue(
      row({ mapped: false, checkId: 'c1', status: 'open', tierValid: false }),
    );
    const r = await verifiedGate(args());
    expect(r.result).toBe(false);
    expect(mocks.getRequestInfo).not.toHaveBeenCalled();
    expect(mocks.push.mock.calls[0]?.[0].body.reason).toBe('storage_failed');
  });

  it('blocks when the SQL read throws', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockRejectedValue(new Error('sql down'));
    expect((await verifiedGate(args())).result).toBe(false);
    expect(mocks.push.mock.calls[0]?.[0].body.reason).toBe('storage_failed');
  });

  it.each([
    ['a missing table (a fresh install)', "Table 'app.classifications' doesn't exist"],
    ['a missing column (before Run upgrade)', "Unknown column 'ck.tier' in 'field list'"],
  ])('fails closed on %s, and says an upgrade is pending (fix 2)', async (_name, message) => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockRejectedValue(
      Object.assign(new Error(message), { code: 'SQL_EXECUTION_ERROR' }),
    );
    for (const gate of [verifiedGate, finishedGate]) {
      mocks.push.mockClear();
      const r = await gate(args());
      expect(r.result).toBe(false);
      expect(r.errorMessage).toContain('finishing a database upgrade');
      expect(r.errorMessage).toContain('ITH-1');
      expect(r.errorMessage).toContain('Run upgrade now');
      expect(mocks.getRequestInfo).not.toHaveBeenCalled();
      expect(mocks.push.mock.calls[0]?.[0].body.reason).toBe('upgrade_pending');
    }
  });

  it('in monitor mode a pending upgrade still passes, as any storage failure does', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('monitor'));
    mocks.readGateRow.mockRejectedValue(new Error("Table 'app.checks' doesn't exist"));
    expect((await verifiedGate(args())).result).toBe(true);
    expect(mocks.push.mock.calls[0]?.[0].body).toMatchObject({
      decision: 'would_block',
      reason: 'upgrade_pending',
    });
  });

  it('a failed event push does not change the decision', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockResolvedValue(
      row({ mapped: true, checkId: 'c1', status: 'open', tier: 'low', tierValid: true }),
    );
    mocks.push.mockRejectedValue(new Error('queue down'));
    const r = await verifiedGate(args());
    expect(r.result).toBe(false);
    expect(r.errorMessage).toContain('ITH-1');
  });

  it('passes a verified check with its proof, without a lookup, and records the pass (D81)', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockResolvedValue(
      row({
        mapped: true,
        checkId: 'c1',
        status: 'verified',
        tier: 'low',
        tierValid: true,
        passedTypes: ['owner_check'],
      }),
    );
    expect(await verifiedGate(args())).toEqual({ result: true });
    expect(mocks.push).toHaveBeenCalledOnce();
    expect(mocks.push.mock.calls[0]?.[0].body).toMatchObject({
      decision: 'passed',
      reason: 'check_verified',
      checkId: 'c1',
      actorAccountId: 'agent-1',
      atMs: expect.any(Number),
    });
    expect(mocks.getRequestInfo).not.toHaveBeenCalled();
  });

  it('a denied factor blocks resolve and allows cancel', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockResolvedValue(
      row({
        mapped: true,
        checkId: 'c1',
        status: 'open',
        tier: 'low',
        tierValid: true,
        hasDeniedFactor: true,
      }),
    );
    expect((await verifiedGate(args())).result).toBe(false);
    expect((await finishedGate(args())).result).toBe(true);
  });

  it('makes the one request-type lookup only when storage has nothing', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockResolvedValue(row());
    mocks.getRequestInfo.mockResolvedValue({ requestTypeId: '99' });
    expect((await verifiedGate(args())).result).toBe(true);
    expect(mocks.getRequestInfo).toHaveBeenCalledOnce();
  });

  it('a failed lookup blocks', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockResolvedValue(row());
    mocks.getRequestInfo.mockRejectedValue(new Error('jira 503'));
    expect((await verifiedGate(args())).result).toBe(false);
  });
});

describe('audit B: the gate row reaches the decision', () => {
  beforeEach(() => mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce')));
  const verifiedLow = (over: Partial<GateRow> = {}) =>
    row({
      mapped: true,
      checkId: 'c1',
      status: 'verified',
      tier: 'low',
      tierValid: true,
      passedTypes: ['owner_check'],
      ...over,
    });

  it('F2: a verified Low check whose stored signals now make it High is blocked', async () => {
    mocks.readGateRow.mockResolvedValue(verifiedLow({ signalPoints: 60 }));
    const r = await verifiedGate(args());
    expect(r.result).toBe(false);
    expect(r.errorMessage).toContain('High-tier');
    mocks.readGateRow.mockResolvedValue(verifiedLow({ signalPoints: 20 }));
    expect((await verifiedGate(args())).result).toBe(true);
  });

  it('F2: the stored floor raises the tier too', async () => {
    mocks.readGateRow.mockResolvedValue(verifiedLow({ tierFloor: 'critical' }));
    expect((await verifiedGate(args())).result).toBe(false);
  });

  it('an unreadable floor is a storage failure, never a pass', async () => {
    mocks.readGateRow.mockResolvedValue(verifiedLow({ tierFloorValid: false }));
    const r = await verifiedGate(args());
    expect(r.result).toBe(false);
    expect(mocks.push.mock.calls[0]?.[0].body.reason).toBe('storage_failed');
  });

  it('D48: the fresh directory signals reach the proof rule', async () => {
    mocks.readGateRow.mockResolvedValue(
      verifiedLow({
        tier: 'elevated',
        passedTypes: ['callback', 'manager_approval'],
        freshRoots: ['manager_recently_changed', 'number_recently_set'],
      }),
    );
    expect((await verifiedGate(args())).result).toBe(false);
  });
});

describe('Cancel passing a denied or withdrawn check sends one event (audit B, F1)', () => {
  beforeEach(() => mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce')));
  const finishedRow = (status: string, over: Partial<GateRow> = {}) =>
    row({ mapped: true, checkId: 'c1', status, tier: 'critical', tierValid: true, ...over });

  it.each(['denied', 'withdrawn'])(
    'a %s check passes Cancel and the pass is sent',
    async (status) => {
      mocks.readGateRow.mockResolvedValue(finishedRow(status));
      expect((await finishedGate(args())).result).toBe(true);
      expect(mocks.push).toHaveBeenCalledOnce();
      expect(mocks.push.mock.calls[0]?.[0].body).toMatchObject({
        gate: 'finished',
        decision: 'finished_passed',
        checkId: 'c1',
        transition: '1->5',
      });
    },
  );

  it('a denied factor on a row still marked open counts as denied', async () => {
    mocks.readGateRow.mockResolvedValue(finishedRow('open', { hasDeniedFactor: true }));
    expect((await finishedGate(args())).result).toBe(true);
    expect(mocks.push.mock.calls[0]?.[0].body.decision).toBe('finished_passed');
  });

  it('a verified check passing Cancel, or Resolve, is recorded as a plain pass (D81)', async () => {
    mocks.readGateRow.mockResolvedValue(
      finishedRow('verified', { passedTypes: ['owner_check', 'manager_approval'] }),
    );
    expect((await finishedGate(args())).result).toBe(true);
    expect((await verifiedGate(args())).result).toBe(true);
    expect(mocks.push.mock.calls.map((c) => c[0].body.decision)).toEqual(['passed', 'passed']);
  });

  it('a block still sends exactly one event, the block', async () => {
    mocks.readGateRow.mockResolvedValue(finishedRow('locked'));
    expect((await finishedGate(args())).result).toBe(false);
    expect(mocks.push).toHaveBeenCalledOnce();
    expect(mocks.push.mock.calls[0]?.[0].body.decision).toBe('blocked');
  });

  it('a failed push does not change the pass', async () => {
    mocks.readGateRow.mockResolvedValue(finishedRow('withdrawn'));
    mocks.push.mockRejectedValue(new Error('queue down'));
    expect((await finishedGate(args())).result).toBe(true);
  });
});

describe('a request whose check retention purged (D73, amendment 4)', () => {
  const purgedRow = () => row({ mapped: true });

  it('blocks Resolve with the purge message, from app storage only (no Jira call)', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockResolvedValue(purgedRow());
    mocks.readPurgedAt.mockResolvedValue(1_700_000_000_000);
    const r = await verifiedGate(args());
    expect(r.result).toBe(false);
    expect(r.errorMessage).toContain('was purged under the retention policy');
    expect(r.errorMessage).toContain('ITH-1');
    expect(mocks.readPurgedAt).toHaveBeenCalledWith('1001');
    expect(mocks.getRequestInfo).not.toHaveBeenCalled();
  });

  it('lets Cancel pass: the check was finished before it was purged', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockResolvedValue(purgedRow());
    mocks.readPurgedAt.mockResolvedValue(1_700_000_000_000);
    expect(await finishedGate(args())).toEqual({ result: true });
    expect(mocks.getRequestInfo).not.toHaveBeenCalled();
  });

  it('treats a missing column (v010 not run yet) as not purged: still assessing, as before', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockResolvedValue(purgedRow());
    mocks.readPurgedAt.mockRejectedValue(
      new Error("Unknown column 'purged_at_ms' in 'field list'"),
    );
    const r = await verifiedGate(args());
    expect(r.result).toBe(false);
    expect(r.errorMessage).toBe('Countersign is still assessing ITH-1. Try again in a minute.');
    expect(mocks.getRequestInfo).not.toHaveBeenCalled();
  });

  it('fails closed when the purge read fails for any other reason', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockResolvedValue(purgedRow());
    mocks.readPurgedAt.mockRejectedValue(new Error('connection reset'));
    expect((await verifiedGate(args())).result).toBe(false);
    expect(mocks.push.mock.calls[0]?.[0]).toMatchObject({ body: { reason: 'storage_failed' } });
    expect(mocks.getRequestInfo).not.toHaveBeenCalled();
  });

  it('never reads classifications.purged_at_ms for a request that has a check (M)', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    for (const status of ['open', 'verified', 'denied', 'withdrawn', 'locked']) {
      mocks.readGateRow.mockResolvedValue(
        row({
          mapped: true,
          checkId: 'c1',
          status,
          tier: 'low',
          tierValid: true,
          passedTypes: ['owner_check'],
        }),
      );
      await verifiedGate(args());
      await finishedGate(args());
    }
    expect(mocks.readGateRow).toHaveBeenCalledTimes(10);
    expect(mocks.readPurgedAt).not.toHaveBeenCalled();
  });

  it('never reads it for an unmapped request, nor for one with no record (the lookup path)', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockResolvedValue(row({ mapped: false }));
    await verifiedGate(args());
    mocks.readGateRow.mockResolvedValue(row());
    mocks.getRequestInfo.mockResolvedValue({ requestTypeId: '99', serviceDeskId: '1' });
    await verifiedGate(args());
    expect(mocks.readPurgedAt).not.toHaveBeenCalled();
  });
});

describe('a verified check whose proof no longer completes the request (D81, D82)', () => {
  const HOUR = 3_600_000;
  const verified = () =>
    row({
      mapped: true,
      checkId: 'c1',
      status: 'verified',
      tier: 'low',
      tierValid: true,
      passedTypes: ['owner_check'],
    });

  beforeEach(() => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    mocks.readGateRow.mockResolvedValue(verified());
  });

  it("uses the policy's lifetime and the validator's own clock", async () => {
    mocks.readPassMarks.mockImplementation(() =>
      Promise.resolve({
        lastPassedAtMs: Date.now() - 2 * HOUR,
        reporterChanged: false,
        typeChanged: false,
      }),
    );
    expect((await verifiedGate(args())).result).toBe(true);
    mocks.getPolicy.mockResolvedValue({ ...mappedPolicy('enforce'), proofHours: 1 });
    const r = await verifiedGate(args());
    expect(r).toEqual({
      result: false,
      errorMessage:
        'Countersign: the requester of ITH-1 was verified more than 1 hour ago. Raise a new request.',
    });
    expect(mocks.push.mock.calls.at(-1)?.[0].body).toMatchObject({
      decision: 'blocked',
      reason: 'proof_expired',
    });
  });

  it('before v011 has run: a verified check is blocked with the upgrade message', async () => {
    mocks.readPassMarks.mockRejectedValue(
      new Error("Unknown column 'c.reporter_changed_at_ms' in 'field list'"),
    );
    const r = await verifiedGate(args());
    expect(r.result).toBe(false);
    expect(r.errorMessage).toContain('Run upgrade now');
    expect(mocks.push.mock.calls[0]?.[0].body.reason).toBe('upgrade_pending');
  });

  it('before v011 has run: Cancel, open checks and other requests are as they were', async () => {
    mocks.readPassMarks.mockRejectedValue(new Error("Unknown column 'c.type_changed_at_ms'"));
    expect((await finishedGate(args())).result).toBe(true);
    mocks.readGateRow.mockResolvedValue({ ...verified(), status: 'open', passedTypes: [] });
    const open = await verifiedGate(args());
    expect(open.result).toBe(false);
    expect(open.errorMessage).not.toContain('Run upgrade now');
    mocks.readGateRow.mockResolvedValue(row({ mapped: false }));
    expect((await verifiedGate(args())).result).toBe(true);
    expect(mocks.readPassMarks).not.toHaveBeenCalled();
  });

  it('before v011 has run: monitor passes it and records a would-block', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('monitor'));
    mocks.readPassMarks.mockRejectedValue(new Error("Unknown column 'c.type_changed_at_ms'"));
    expect((await verifiedGate(args())).result).toBe(true);
    expect(mocks.push.mock.calls[0]?.[0].body.decision).toBe('would_block');
  });

  it('any other failure to read the marks blocks as a storage failure', async () => {
    mocks.readPassMarks.mockRejectedValue(new Error('sql down'));
    expect((await verifiedGate(args())).result).toBe(false);
    expect(mocks.push.mock.calls[0]?.[0].body.reason).toBe('storage_failed');
  });

  it('never calls Jira, and Cancel never reads the marks', async () => {
    await verifiedGate(args());
    await finishedGate(args());
    expect(mocks.getRequestInfo).not.toHaveBeenCalled();
    expect(mocks.readPassMarks).toHaveBeenCalledOnce();
  });
});

describe('the gate on the Create transition (audit C26)', () => {
  const create = { transition: { to: { id: '1' } }, user: { accountId: 'agent-1' } } as Parameters<
    typeof verifiedGate
  >[0];

  it('refuses with the real cause', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    const r = await verifiedGate(create);
    expect(r.result).toBe(false);
    expect(r.errorMessage).toContain('Create transition');
    expect(r.errorMessage).not.toContain("couldn't read its records");
  });

  it('monitor lets requests be created', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('monitor'));
    expect((await verifiedGate(create)).result).toBe(true);
  });

  it('a missing id on any other transition is still a storage failure', async () => {
    mocks.getPolicy.mockResolvedValue(mappedPolicy('enforce'));
    expect((await verifiedGate(args(null))).errorMessage).toContain("couldn't read its records");
  });
});
