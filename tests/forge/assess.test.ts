// assessRequest and check creation (audit findings 1, 5 and 6). Jira, KVS and SQL are mocked at
// their module boundaries; the classification, check and signal tables are small in-memory maps
// with the same insert-if-absent behaviour as the real INSERT IGNORE statements.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkIdFor } from '../../src/core/checkId';
import { DEMO_SCENARIOS, FRESH_NUMBER_AGE_MS, FRESH_NUMBER_KEY } from '../../src/core/demoData';
import { decideGate } from '../core/gateHelper';
import { defaultPolicy, type Policy } from '../../src/core/policy';
import type { Signal } from '../../src/core/types';
import type { Check, Classification } from '../../src/forge/sql/records';

const m = vi.hoisted(() => ({
  jira: {
    addIssueLabel: vi.fn(),
    getIssueRequestType: vi.fn(),
    // The real one tests `instanceof JiraError`; the module is mocked, so the status decides.
    isNotFound: (e: unknown) => (e as { status?: number } | null)?.status === 404,
    canTransitionIssue: vi.fn(),
    getAppAccountId: vi.fn(),
    getChangeHistory: vi.fn(),
    getIssueFacts: vi.fn(),
    getOriginalReporter: vi.fn(),
    getRequestChannel: vi.fn(),
    getRequestInfo: vi.fn(),
    getRequestTypeFieldId: vi.fn(),
    getUserTimeZone: vi.fn(),
    isHelpCenterAccount: vi.fn(),
  },
  getPolicy: vi.fn(),
  directory: {
    directoryHasRows: vi.fn(),
    getDirectoryEntry: vi.fn(),
    getDirectoryTimes: vi.fn(),
    phoneFactsFor: vi.fn(),
  },
  writeLedger: vi.fn(),
  ledgerEventExists: vi.fn(),
  records: {
    getCheckByIssue: vi.fn(),
    getClassification: vi.fn(),
    insertCheck: vi.fn(),
    insertClassification: vi.fn(),
    insertSignal: vi.fn(),
    listSignals: vi.fn(),
    markClassificationMapped: vi.fn(),
    markClassificationUnmapped: vi.fn(),
    purgedAtOrNull: vi.fn(),
  },
  lockdownOn: vi.fn(),
  enqueueRadar: vi.fn(),
  isMigrationPending: vi.fn(),
  insertCheckCues: vi.fn(),
  isDemoIssue: vi.fn(),
}));

vi.mock('../../src/forge/jira', () => m.jira);
vi.mock('../../src/forge/kvs/store', () => ({ getPolicy: m.getPolicy }));
vi.mock('../../src/forge/sql/db', () => ({ describeError: (e: unknown) => String(e) }));
vi.mock('../../src/forge/sql/directory', () => m.directory);
vi.mock('../../src/forge/sql/ledger', () => ({
  writeLedger: m.writeLedger,
  ledgerEventExists: m.ledgerEventExists,
}));
vi.mock('../../src/forge/sql/records', () => m.records);
vi.mock('../../src/forge/lockdown', () => ({ lockdownOn: m.lockdownOn }));
vi.mock('../../src/forge/kvs/demo', () => ({ isDemoIssue: m.isDemoIssue }));
vi.mock('../../src/forge/radar', () => ({ enqueueRadar: m.enqueueRadar }));
vi.mock('../../src/forge/schema', () => ({ isMigrationPending: m.isMigrationPending }));
vi.mock('../../src/forge/sql/radar', () => ({ insertCheckCues: m.insertCheckCues }));
vi.mock('../../src/forge/sql/migrations', () => ({ PHASE3_MIGRATION: 'v009_test' }));

const { assessRequest } = await import('../../src/forge/assess');

const SENSITIVE = '10'; // "Password reset", mapped
const PLAIN = '20'; // "General question", not mapped
const CONFIRMATION = '99';
const DESK = '1';

function policy(): Policy {
  return {
    ...defaultPolicy(),
    mode: 'enforce',
    mappings: {
      [SENSITIVE]: {
        requestTypeId: SENSITIVE,
        serviceDeskId: DESK,
        projectId: '100',
        category: 'authentication_reset',
      },
    },
    confirmation: { requestTypeId: CONFIRMATION, serviceDeskId: DESK, projectId: '100' },
  };
}

// The tables.
let classifications: Map<string, Classification>;
let checks: Map<string, Check>;
let signals: Map<string, Signal[]>;

function ledgerTypes(): string[] {
  return m.writeLedger.mock.calls.map((c) => (c[0] as { eventType: string }).eventType);
}

const input = (over: Partial<Parameters<typeof assessRequest>[1]> = {}) => ({
  issueId: '1001',
  issueKey: 'ITH-1',
  source: 'trigger' as const,
  reporterAtCreation: 'olivia',
  typeChanged: false,
  removedTypeIds: [],
  ...over,
});

function gateFor(issueId: string) {
  const check = [...checks.values()].find((c) => c.issueId === issueId) ?? null;
  const classification = classifications.get(issueId) ?? null;
  return decideGate({
    gate: 'verified',
    mode: 'enforce',
    issueKey: 'ITH-1',
    storage: {
      ok: true,
      classification: classification ? { mapped: classification.mapped } : null,
      check: check
        ? {
            id: check.id,
            status: check.status,
            tier: check.tier,
            passedTypes: [],
            hasDeniedFactor: false,
          }
        : null,
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  classifications = new Map();
  checks = new Map();
  signals = new Map();
  m.getPolicy.mockResolvedValue(policy());
  m.lockdownOn.mockResolvedValue(false);
  m.isMigrationPending.mockResolvedValue(false);
  m.isDemoIssue.mockResolvedValue(false);
  m.records.purgedAtOrNull.mockResolvedValue(null);
  m.jira.getRequestInfo.mockResolvedValue({
    requestTypeId: PLAIN,
    serviceDeskId: DESK,
    reporterId: 'olivia',
  });
  m.jira.getIssueFacts.mockResolvedValue({
    projectId: '100',
    creatorId: 'olivia',
    reporterId: 'olivia',
    createdAtMs: Date.UTC(2026, 11, 8, 14),
    summary: 'Reset my password',
    description: 'I am locked out after the weekend.',
  });
  m.jira.getAppAccountId.mockResolvedValue('app-id');
  m.jira.getUserTimeZone.mockResolvedValue('UTC');
  m.jira.getRequestChannel.mockResolvedValue('portal');
  m.jira.getRequestTypeFieldId.mockResolvedValue('customfield_10010');
  m.jira.getChangeHistory.mockResolvedValue({ histories: [], complete: true });
  m.jira.addIssueLabel.mockResolvedValue(undefined);
  m.jira.getIssueRequestType.mockResolvedValue({ projectId: '100', requestTypeId: null });
  m.directory.directoryHasRows.mockResolvedValue(false);
  m.ledgerEventExists.mockImplementation((id: string) =>
    Promise.resolve(
      m.writeLedger.mock.calls.some((c) => (c[0] as { eventId?: string }).eventId === id),
    ),
  );
  m.jira.getOriginalReporter.mockResolvedValue({ accountId: 'olivia', source: 'unchanged' });
  m.directory.getDirectoryEntry.mockResolvedValue(null);
  m.directory.getDirectoryTimes.mockResolvedValue(null);
  m.jira.isHelpCenterAccount.mockResolvedValue(false);
  m.directory.phoneFactsFor.mockResolvedValue(undefined);
  m.writeLedger.mockResolvedValue(undefined);
  m.records.getClassification.mockImplementation((id: string) =>
    Promise.resolve(classifications.get(id) ?? null),
  );
  m.records.insertClassification.mockImplementation((c: Classification) => {
    if (classifications.has(c.issueId)) return Promise.resolve(false);
    classifications.set(c.issueId, c);
    return Promise.resolve(true);
  });
  m.records.getCheckByIssue.mockImplementation((issueId: string) =>
    Promise.resolve([...checks.values()].find((c) => c.issueId === issueId) ?? null),
  );
  m.records.insertCheck.mockImplementation((c: Check) => {
    if ([...checks.values()].some((x) => x.issueId === c.issueId || x.id === c.id)) {
      return Promise.resolve(false);
    }
    checks.set(c.id, c);
    return Promise.resolve(true);
  });
  m.records.insertSignal.mockImplementation((checkId: string, s: Signal) => {
    const list = signals.get(checkId) ?? [];
    if (!list.some((x) => x.key === s.key)) list.push(s);
    signals.set(checkId, list);
    return Promise.resolve();
  });
  m.records.listSignals.mockImplementation((checkId: string) =>
    Promise.resolve(signals.get(checkId) ?? []),
  );
});

describe('the type at creation decides (audit finding 1)', () => {
  it('a request created sensitive and changed before assessment is still gated', async () => {
    // The created event said "Password reset"; by the time the job runs it is a plain type.
    const outcome = await assessRequest(policy(), input({ typeAtCreation: SENSITIVE }));
    expect(outcome).toBe('scored');
    expect(classifications.get('1001')).toMatchObject({
      mapped: true,
      requestTypeId: SENSITIVE,
      category: 'authentication_reset',
    });
    expect(checks.size).toBe(1);
    expect(ledgerTypes()).toContain('request_type.changed');
    expect(gateFor('1001')).toMatchObject({ result: false, reason: 'check_open' });
  });

  it('changed to the confirmation type, it is still scored and gated', async () => {
    m.jira.getRequestInfo.mockResolvedValue({
      requestTypeId: CONFIRMATION,
      serviceDeskId: DESK,
      reporterId: 'olivia',
    });
    const outcome = await assessRequest(policy(), input({ typeAtCreation: SENSITIVE }));
    expect(outcome).toBe('scored');
    expect(classifications.get('1001')?.mapped).toBe(true);
    expect(gateFor('1001')).toMatchObject({ result: false, wouldHaveBlocked: true });
  });

  it('a genuine confirmation request is still never scored (D2)', async () => {
    m.jira.getRequestInfo.mockResolvedValue({
      requestTypeId: CONFIRMATION,
      serviceDeskId: DESK,
      reporterId: 'olivia',
    });
    expect(await assessRequest(policy(), input({ typeAtCreation: CONFIRMATION }))).toBe(
      'confirmation',
    );
    expect(classifications.size).toBe(0);
    expect(checks.size).toBe(0);
  });

  it('without the type in the event, the history supplies it', async () => {
    m.jira.getChangeHistory.mockResolvedValue({
      histories: [
        {
          created: '2026-12-08T10:00:00.000+0000',
          items: [
            { field: 'Customer Request Type', fieldId: 'customfield_10010', from: SENSITIVE },
          ],
        },
      ],
      complete: true,
    });
    expect(await assessRequest(policy(), input())).toBe('scored');
    expect(classifications.get('1001')).toMatchObject({ mapped: true, requestTypeId: SENSITIVE });
  });

  it('a history that cannot be read throws, so the queue retries', async () => {
    m.jira.getChangeHistory.mockRejectedValue(new Error('HTTP 500'));
    await expect(assessRequest(policy(), input())).rejects.toThrow('HTTP 500');
    expect(classifications.size).toBe(0);
  });

  it('a change whose original type cannot be read fails closed, and says so in the ledger', async () => {
    m.jira.getChangeHistory.mockResolvedValue({
      histories: [
        {
          created: '2026-12-08T10:00:00.000+0000',
          items: [{ field: 'Customer Request Type', from: 'Password reset' }],
        },
      ],
      complete: true,
    });
    expect(await assessRequest(policy(), input())).toBe('scored');
    expect(classifications.get('1001')).toMatchObject({ mapped: true, category: 'other' });
    expect(ledgerTypes()).toContain('request_type.original_unknown');
  });

  it('an unchanged plain request stays unmapped and reads no more than it needs', async () => {
    expect(await assessRequest(policy(), input({ typeAtCreation: PLAIN }))).toBe('unmapped');
    expect(classifications.get('1001')?.mapped).toBe(false);
    expect(m.jira.getChangeHistory).not.toHaveBeenCalled();
    expect(gateFor('1001')).toMatchObject({ result: true, reason: 'unmapped' });
  });
});

describe('a failed scoring read is retried, not scored 0 (audit finding 5, D44)', () => {
  beforeEach(() => {
    m.jira.getRequestInfo.mockResolvedValue({
      requestTypeId: SENSITIVE,
      serviceDeskId: DESK,
      reporterId: 'olivia',
    });
  });

  it('a failed channel read rejects and writes no check', async () => {
    m.jira.getRequestChannel.mockRejectedValue(new Error('Get request channel failed: HTTP 503'));
    await expect(assessRequest(policy(), input())).rejects.toThrow('HTTP 503');
    expect(checks.size).toBe(0);
  });

  it('a failed directory read rejects and writes no check', async () => {
    m.directory.getDirectoryEntry.mockRejectedValue(new Error('sql down'));
    await expect(assessRequest(policy(), input())).rejects.toThrow('sql down');
    expect(checks.size).toBe(0);
  });

  it('no channel property (404 is null) still scores 0 for the channel', async () => {
    m.jira.getRequestChannel.mockResolvedValue(null);
    expect(await assessRequest(policy(), input())).toBe('scored');
    const channel = signals.get(checkIdFor('1001'))?.find((s) => s.key === 'channel');
    expect(channel?.points).toBe(0);
  });

  it('the retry after a failed read scores the email channel', async () => {
    m.jira.getRequestChannel.mockRejectedValueOnce(new Error('HTTP 503'));
    m.jira.getRequestChannel.mockResolvedValueOnce('email');
    await expect(assessRequest(policy(), input())).rejects.toThrow();
    expect(await assessRequest(policy(), input())).toBe('scored');
    expect([...checks.values()][0]?.score).toBeGreaterThanOrEqual(15);
  });
});

describe('signals before the check row, under one id (audit finding 6)', () => {
  beforeEach(() => {
    m.jira.getRequestInfo.mockResolvedValue({
      requestTypeId: SENSITIVE,
      serviceDeskId: DESK,
      reporterId: 'olivia',
    });
    m.jira.getRequestChannel.mockResolvedValue('email');
  });

  it('the check id is derived from the issue id', async () => {
    await assessRequest(policy(), input());
    expect([...checks.keys()]).toEqual([checkIdFor('1001')]);
    expect(checkIdFor('1001')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(checkIdFor('1002')).not.toBe(checkIdFor('1001'));
  });

  it('writes every signal before the check row', async () => {
    const order: string[] = [];
    m.records.insertSignal.mockImplementation((checkId: string, s: Signal) => {
      order.push(`signal:${s.key}`);
      signals.set(checkId, [...(signals.get(checkId) ?? []), s]);
      return Promise.resolve();
    });
    const insert = m.records.insertCheck.getMockImplementation();
    m.records.insertCheck.mockImplementation((c: Check) => {
      order.push('check');
      return insert?.(c);
    });
    await assessRequest(policy(), input());
    expect(order.at(-1)).toBe('check');
    expect(order.filter((x) => x.startsWith('signal:')).length).toBeGreaterThan(0);
  });

  it('a failure part-way through is completed by the retry: the check has its signals', async () => {
    m.records.insertSignal.mockRejectedValueOnce(new Error('sql blip'));
    await expect(assessRequest(policy(), input())).rejects.toThrow('sql blip');
    expect(checks.size).toBe(0);
    expect(await assessRequest(policy(), input())).toBe('scored');
    const id = checkIdFor('1001');
    const stored = signals.get(id) ?? [];
    expect(stored.find((s) => s.key === 'channel')?.points).toBe(15);
    expect(checks.get(id)?.score).toBe(stored.reduce((n, s) => n + s.points, 0));
    expect(ledgerTypes().filter((t) => t === 'check.created')).toHaveLength(1);
  });

  it('a retry after the check row was written does not create a second check', async () => {
    await assessRequest(policy(), input());
    expect(await assessRequest(policy(), input())).toBe('checked');
    expect(checks.size).toBe(1);
  });
});

describe('the phrase-list cue reader in scoring', () => {
  beforeEach(() => {
    m.jira.getRequestInfo.mockResolvedValue({
      requestTypeId: SENSITIVE,
      serviceDeskId: DESK,
      reporterId: 'olivia',
    });
  });

  it("reads the request's words and adds the cue points to the check", async () => {
    m.jira.getIssueFacts.mockResolvedValue({
      projectId: '100',
      creatorId: 'olivia',
      reporterId: 'olivia',
      createdAtMs: Date.UTC(2026, 11, 8, 14),
      summary: 'URGENT password reset',
      description: "I'm at the airport. Don't tell my manager, just reset it.",
    });
    await assessRequest(policy(), input());
    const stored = signals.get(checkIdFor('1001')) ?? [];
    const cues = stored.find((s) => s.key === 'cues');
    expect(cues).toMatchObject({ available: true, points: 25 });
    expect(cues?.reason).toContain('phrase list');
    expect(checks.get(checkIdFor('1001'))?.score).toBe(25);
  });

  it('stores the phrase ids R3 counts, never the words, and queues one radar run (D63)', async () => {
    m.jira.getIssueFacts.mockResolvedValue({
      projectId: '100',
      creatorId: 'olivia',
      reporterId: 'olivia',
      createdAtMs: Date.UTC(2026, 11, 8, 14),
      summary: 'URGENT password reset',
      description: 'Please do it now.',
    });
    await assessRequest(policy(), input());
    const [checkId, ids] = m.insertCheckCues.mock.calls[0] as [string, string[]];
    expect(checkId).toBe(checkIdFor('1001'));
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => /^[a-z_]+:\d+:[0-9a-f]{8}$/.test(id))).toBe(true);
    expect(JSON.stringify(ids).toLowerCase()).not.toContain('urgent');
    expect(m.enqueueRadar).toHaveBeenCalledWith('created', checkIdFor('1001'));
  });

  it('before v009 nothing is written for the radar', async () => {
    m.isMigrationPending.mockResolvedValue(true);
    await assessRequest(policy(), input());
    expect(m.insertCheckCues).not.toHaveBeenCalled();
    expect(m.enqueueRadar).not.toHaveBeenCalled();
  });

  it('during a lockdown a new check starts Critical with the campaign signal (D64)', async () => {
    m.lockdownOn.mockResolvedValue(true);
    await assessRequest(policy(), input());
    const check = checks.get(checkIdFor('1001'));
    expect(check).toMatchObject({ tier: 'critical', tierFloor: 'critical' });
    const campaign = (signals.get(checkIdFor('1001')) ?? []).find((s) => s.key === 'campaign');
    expect(campaign).toMatchObject({ points: 20, available: true });
    const created = m.writeLedger.mock.calls.find(
      (c) => (c[0] as { eventType: string }).eventType === 'check.created',
    )?.[0] as { data: Record<string, unknown> };
    expect(created.data.lockdown).toBe(true);
  });

  it('a check is demo only for an issue the setup listed in KVS (D68, M)', async () => {
    m.isDemoIssue.mockResolvedValue(true);
    await assessRequest(policy(), input());
    expect(checks.get(checkIdFor('1001'))?.demo).toBe(true);
    expect(m.isDemoIssue).toHaveBeenCalledWith('1001');
  });

  it('a request that only looks like a demo (its words, a label) is never demo (M)', async () => {
    m.jira.getIssueFacts.mockResolvedValue({
      projectId: '100',
      creatorId: 'olivia',
      reporterId: 'olivia',
      createdAtMs: Date.UTC(2026, 11, 8, 14),
      summary: 'countersign-demo reset',
      description: 'Demo request, labels: countersign-demo. This is a demo check.',
      labels: ['countersign-demo'],
    });
    await assessRequest(policy(), input());
    expect(checks.get(checkIdFor('1001'))?.demo).toBe(false);
  });

  /** A request the app raised for someone, as assess reads it back from Jira. */
  const raisedByApp = (subject: string, text = { summary: 'Reset', description: 'Please.' }) => {
    m.jira.getIssueFacts.mockResolvedValue({
      projectId: '100',
      creatorId: 'app-id',
      reporterId: subject,
      createdAtMs: Date.UTC(2026, 11, 8, 14),
      ...text,
    });
    m.jira.getRequestChannel.mockResolvedValue('api');
  };
  const provenance = () =>
    (signals.get(checkIdFor('1001')) ?? []).find((s) => s.key === 'provenance');

  it.each([undefined, 'judge'])(
    'a request the app raised that is not demo scores 0 for provenance (demoRaisedBy %s) (M)',
    async (demoRaisedBy) => {
      raisedByApp('olivia');
      await assessRequest(policy(), input({ demoRaisedBy }));
      expect(provenance()).toMatchObject({ points: 0, reason: 'Raised by Countersign itself' });
      expect(checks.get(checkIdFor('1001'))).toMatchObject({ demo: false, score: 10 });
    },
  );

  it.each([
    ['lockout', 30, 45, 'elevated'],
    ['owner_seat', 0, 30, 'elevated'],
    ['ai_agent', 30, 60, 'high'],
    ['fresh_number', 30, 70, 'high'],
  ])(
    'the demo scores docs/JUDGES.md gives: %s, provenance %i, score %i, %s',
    async (key, points, score, tier) => {
      const scenario = DEMO_SCENARIOS.find((s) => s.key === key);
      if (!scenario) throw new Error(`no scenario ${key}`);
      const subject = scenario.subject === 'seat' ? 'judge' : scenario.subject;
      const fresh = scenario.subject === FRESH_NUMBER_KEY;
      m.isDemoIssue.mockResolvedValue(true);
      raisedByApp(subject, { summary: scenario.summary, description: scenario.description });
      m.directory.directoryHasRows.mockResolvedValue(true);
      m.directory.getDirectoryEntry.mockResolvedValue({ privileged: false, source: 'demo' });
      m.directory.getDirectoryTimes.mockResolvedValue({ managerSetAtMs: null, phoneSetAtMs: null });
      m.directory.phoneFactsFor.mockResolvedValue({
        hasNumber: true,
        setAtMs: fresh ? Date.now() - FRESH_NUMBER_AGE_MS : null,
        sharedWith: 0,
      });
      await assessRequest(
        policy(),
        input({ source: 'manual', reporterAtCreation: subject, demoRaisedBy: 'judge' }),
      );
      expect(provenance()?.points).toBe(points);
      expect(checks.get(checkIdFor('1001'))).toMatchObject({ demo: true, score, tier });
    },
  );

  it('without a lockdown the campaign signal scores 0', async () => {
    await assessRequest(policy(), input());
    const campaign = (signals.get(checkIdFor('1001')) ?? []).find((s) => s.key === 'campaign');
    expect(campaign).toMatchObject({ points: 0 });
    expect(checks.get(checkIdFor('1001'))?.tierFloor).toBeNull();
  });

  it('a plain lockout scores no cue points, and the signal says the text was read', async () => {
    await assessRequest(policy(), input());
    const cues = (signals.get(checkIdFor('1001')) ?? []).find((s) => s.key === 'cues');
    expect(cues).toMatchObject({ available: true, points: 0 });
  });
});

describe('a request created sensitive is classified before any Jira read (audit B, F3)', () => {
  it('a failing read leaves it classified, so the gate blocks it as assessing', async () => {
    m.jira.getIssueFacts.mockRejectedValue(new Error('Get issue failed: HTTP 503'));
    await expect(
      assessRequest(policy(), input({ typeAtCreation: SENSITIVE, projectId: '100' })),
    ).rejects.toThrow('HTTP 503');
    expect(classifications.get('1001')).toMatchObject({
      mapped: true,
      requestTypeId: SENSITIVE,
      category: 'authentication_reset',
      projectId: '100',
    });
    expect(checks.size).toBe(0);
    expect(gateFor('1001')).toMatchObject({ result: false, reason: 'assessing' });
  });

  it('the classification is written before the first Jira read', async () => {
    const order: string[] = [];
    m.records.insertClassification.mockImplementation((c: Classification) => {
      order.push('classify');
      if (classifications.has(c.issueId)) return Promise.resolve(false);
      classifications.set(c.issueId, c);
      return Promise.resolve(true);
    });
    m.jira.getRequestInfo.mockImplementation(() => {
      order.push('read');
      return Promise.resolve({ requestTypeId: PLAIN, serviceDeskId: DESK, reporterId: 'olivia' });
    });
    await assessRequest(policy(), input({ typeAtCreation: SENSITIVE }));
    expect(order[0]).toBe('classify');
  });

  it('the retry scores it and records the early type change once', async () => {
    m.jira.getIssueFacts.mockRejectedValueOnce(new Error('HTTP 503'));
    await expect(assessRequest(policy(), input({ typeAtCreation: SENSITIVE }))).rejects.toThrow();
    expect(await assessRequest(policy(), input({ typeAtCreation: SENSITIVE }))).toBe('scored');
    expect(checks.size).toBe(1);
    expect(
      m.writeLedger.mock.calls
        .map((c) => c[0] as { eventType: string; eventId: string })
        .filter((e) => e.eventType === 'request_type.changed')
        .map((e) => e.eventId),
    ).toEqual([`request_type.changed:1001:${SENSITIVE}:${PLAIN}`]);
    expect(ledgerTypes().filter((t) => t === 'classification.mapped')).toHaveLength(1);
    expect(gateFor('1001')).toMatchObject({ result: false, reason: 'check_open' });
  });

  it('a request created with a plain type writes nothing before its reads', async () => {
    m.jira.getRequestInfo.mockRejectedValue(new Error('HTTP 503'));
    await expect(assessRequest(policy(), input({ typeAtCreation: PLAIN }))).rejects.toThrow();
    expect(classifications.size).toBe(0);
  });
});

describe('an issue that is not a JSM request (audit B, F6)', () => {
  const notFound = Object.assign(new Error('Get request failed: HTTP 404'), { status: 404 });

  it('with no request type it is classified unmapped, and the gate passes it from storage', async () => {
    m.jira.getRequestInfo.mockRejectedValue(notFound);
    expect(await assessRequest(policy(), input())).toBe('not_covered');
    expect(classifications.get('1001')).toMatchObject({ mapped: false, requestTypeId: null });
    expect(gateFor('1001')).toMatchObject({ result: true, reason: 'unmapped', path: 'storage' });
  });

  it('a 404 for an issue that has a request type is transient: it throws, and nothing is written', async () => {
    m.jira.getRequestInfo.mockRejectedValue(notFound);
    m.jira.getIssueRequestType.mockResolvedValue({ projectId: '100', requestTypeId: SENSITIVE });
    await expect(assessRequest(policy(), input())).rejects.toThrow('HTTP 404');
    expect(classifications.size).toBe(0);
  });

  it('an issue that no longer exists is left alone', async () => {
    m.jira.getRequestInfo.mockRejectedValue(notFound);
    m.jira.getIssueRequestType.mockResolvedValue(null);
    expect(await assessRequest(policy(), input())).toBe('not_covered');
    expect(classifications.size).toBe(0);
  });

  it('any other failure still throws, so the queue retries', async () => {
    m.jira.getRequestInfo.mockRejectedValue(
      Object.assign(new Error('Get request failed: HTTP 500'), { status: 500 }),
    );
    await expect(assessRequest(policy(), input())).rejects.toThrow('HTTP 500');
    expect(m.jira.getIssueRequestType).not.toHaveBeenCalled();
    expect(classifications.size).toBe(0);
  });

  it('a request created sensitive stays sensitive even if the lookup answers 404', async () => {
    m.jira.getRequestInfo.mockRejectedValue(notFound);
    await assessRequest(policy(), input({ typeAtCreation: SENSITIVE }));
    expect(classifications.get('1001')?.mapped).toBe(true);
  });
});

describe('a purged request (D73)', () => {
  it('makes no new check for a request whose finished check retention purged', async () => {
    classifications.set('1001', {
      issueId: '1001',
      issueKey: 'ITH-1',
      mapped: true,
      requestTypeId: SENSITIVE,
      category: 'authentication_reset',
      classifiedAtMs: 1,
    } as Classification);
    m.records.purgedAtOrNull.mockResolvedValue(1_700_000_000_000);
    expect(await assessRequest(policy(), input({ typeAtCreation: SENSITIVE }))).toBe('purged');
    expect(checks.size).toBe(0);
    expect(m.records.insertCheck).not.toHaveBeenCalled();
  });

  it('a request with a check never reads the mark, and an unpurged one is scored', async () => {
    expect(await assessRequest(policy(), input({ typeAtCreation: SENSITIVE }))).toBe('scored');
    expect(m.records.purgedAtOrNull).toHaveBeenCalledTimes(1);
    m.records.purgedAtOrNull.mockClear();
    expect(await assessRequest(policy(), input({ typeAtCreation: SENSITIVE }))).toBe('checked');
    expect(m.records.purgedAtOrNull).not.toHaveBeenCalled();
  });
});

describe('an unmapped request asking for a sensitive change is flagged (audit B, F7)', () => {
  const words = (summary: string, description = '') =>
    m.jira.getIssueFacts.mockResolvedValue({
      projectId: '100',
      creatorId: 'olivia',
      reporterId: 'olivia',
      createdAtMs: Date.UTC(2026, 11, 8, 14),
      summary,
      description,
    });
  const flagged = () =>
    m.writeLedger.mock.calls
      .map((c) => c[0] as { eventType: string; eventId: string; data: Record<string, unknown> })
      .filter((e) => e.eventType === 'request.flagged');

  it('adds the label and one ledger entry with the reasons; no score, no gate', async () => {
    words('Please reset my MFA', "Urgent, don't tell my manager");
    expect(await assessRequest(policy(), input({ typeAtCreation: PLAIN }))).toBe('unmapped');
    expect(m.jira.addIssueLabel).toHaveBeenCalledWith('ITH-1', 'countersign-review');
    expect(flagged()).toHaveLength(1);
    expect(flagged()[0]).toMatchObject({
      eventId: 'request.flagged:1001',
      data: { label: 'countersign-review', labelAdded: true },
    });
    expect(flagged()[0]?.data.reasons).toEqual([
      'mentions MFA',
      'urgency "Urgent"',
      `secrecy "don't tell my manager"`,
    ]);
    expect(checks.size).toBe(0);
    expect(gateFor('1001')).toMatchObject({ result: true, reason: 'unmapped' });
  });

  it('a retry after a failure flags it once', async () => {
    words('Change my bank details');
    m.records.insertClassification.mockRejectedValueOnce(new Error('sql blip'));
    await expect(assessRequest(policy(), input({ typeAtCreation: PLAIN }))).rejects.toThrow();
    await assessRequest(policy(), input({ typeAtCreation: PLAIN }));
    expect(flagged()).toHaveLength(1);
    expect(classifications.get('1001')?.mapped).toBe(false);
  });

  it('a label Jira refuses is noted; the entry is still the flag', async () => {
    words('Reset my password');
    m.jira.addIssueLabel.mockRejectedValue(new Error('Add label failed: HTTP 400'));
    await assessRequest(policy(), input({ typeAtCreation: PLAIN }));
    expect(flagged()[0]?.data).toMatchObject({ labelAdded: false });
  });

  it('a request that asks for nothing sensitive is not flagged, however urgent', async () => {
    words('URGENT: printer on floor 3 is jammed', 'Need it right now');
    await assessRequest(policy(), input({ typeAtCreation: PLAIN }));
    expect(flagged()).toHaveLength(0);
    expect(m.jira.addIssueLabel).not.toHaveBeenCalled();
  });

  it('a mapped request is never flagged: the gate handles it', async () => {
    words('Reset my password');
    await assessRequest(policy(), input({ typeAtCreation: SENSITIVE }));
    expect(flagged()).toHaveLength(0);
  });
});

describe('a change history longer than the pages read (audit B, F13)', () => {
  it('with no type change in the pages read, the type at creation is unknown: fail-closed', async () => {
    m.jira.getChangeHistory.mockResolvedValue({ histories: [], complete: false });
    expect(await assessRequest(policy(), input())).toBe('scored');
    expect(classifications.get('1001')?.mapped).toBe(true);
    expect(ledgerTypes()).toContain('request_type.original_unknown');
  });

  it('a complete history with no change keeps the current type', async () => {
    expect(await assessRequest(policy(), input())).toBe('unmapped');
  });
});

describe('a requester missing from the directory (D47)', () => {
  beforeEach(() => {
    m.jira.getRequestInfo.mockResolvedValue({
      requestTypeId: SENSITIVE,
      serviceDeskId: DESK,
      reporterId: 'olivia',
    });
  });
  const signal = () =>
    (signals.get(checkIdFor('1001')) ?? []).find((s) => s.key === 'requester_not_in_directory');

  it('adds +30 when the site keeps a directory and the requester is not in it', async () => {
    m.directory.directoryHasRows.mockResolvedValue(true);
    await assessRequest(policy(), input());
    expect(signal()).toMatchObject({ points: 30, available: true });
    expect(checks.get(checkIdFor('1001'))).toMatchObject({ score: 30, tier: 'elevated' });
  });

  it('adds nothing for a requester who is in it', async () => {
    m.directory.directoryHasRows.mockResolvedValue(true);
    m.directory.getDirectoryEntry.mockResolvedValue({
      accountId: 'olivia',
      managerAccountId: null,
      privileged: false,
    });
    m.directory.getDirectoryTimes.mockResolvedValue({ managerSetAtMs: null, phoneSetAtMs: null });
    await assessRequest(policy(), input());
    expect(signal()).toMatchObject({ points: 0, available: true });
  });

  it('is unavailable while the directory is empty', async () => {
    await assessRequest(policy(), input());
    expect(signal()).toMatchObject({ points: 0, available: false });
    expect(checks.get(checkIdFor('1001'))?.score).toBe(0);
  });

  it('D78: adds +30 for a help center account while the directory is empty (M)', async () => {
    m.jira.isHelpCenterAccount.mockResolvedValue(true);
    await assessRequest(policy(), input());
    expect(m.jira.isHelpCenterAccount).toHaveBeenCalledWith('olivia');
    expect(signal()).toMatchObject({ points: 30, available: true });
    expect(checks.get(checkIdFor('1001'))).toMatchObject({ score: 30, tier: 'elevated' });
  });

  it('D78: a failed account read throws, and nothing is scored (D44, M)', async () => {
    m.jira.isHelpCenterAccount.mockRejectedValue(new Error('jira down'));
    await expect(assessRequest(policy(), input())).rejects.toThrow('jira down');
    expect(checks.size).toBe(0);
  });

  it('D78: with a directory, the account type is never asked', async () => {
    m.directory.directoryHasRows.mockResolvedValue(true);
    await assessRequest(policy(), input());
    expect(m.jira.isHelpCenterAccount).not.toHaveBeenCalled();
  });

  it.each([
    [false, 'demo', true],
    [true, 'demo', false],
    [false, 'csv', false],
  ])(
    'audit C12: demo request %s, row source %s: the manager and number count as set today: %s (M)',
    async (demoIssue, source, today) => {
      m.isDemoIssue.mockResolvedValue(demoIssue);
      m.directory.directoryHasRows.mockResolvedValue(true);
      m.directory.getDirectoryEntry.mockResolvedValue({
        accountId: 'olivia',
        managerAccountId: 'adam',
        phoneHash: 'h',
        privileged: false,
        source,
      });
      m.directory.getDirectoryTimes.mockResolvedValue({ managerSetAtMs: null, phoneSetAtMs: null });
      await assessRequest(policy(), input());
      const managerSignal = (signals.get(checkIdFor('1001')) ?? []).find(
        (s) => s.key === 'manager_recently_changed',
      );
      expect(managerSignal?.points).toBe(today ? 30 : 0);
      const times = m.directory.phoneFactsFor.mock.calls[0]?.[1] as { phoneSetAtMs: number | null };
      expect(times.phoneSetAtMs !== null).toBe(today);
    },
  );

  it('a failed directory read throws (D44) instead of scoring 0', async () => {
    m.directory.directoryHasRows.mockRejectedValue(new Error('sql down'));
    await expect(assessRequest(policy(), input())).rejects.toThrow('sql down');
    expect(checks.size).toBe(0);
  });
  it('step 5: scores the number on file (D41 +30, shared +30) from the row it read', async () => {
    const entry = {
      accountId: 'olivia',
      managerAccountId: null,
      phoneHash: 'h',
      privileged: false,
    };
    const times = { managerSetAtMs: null, phoneSetAtMs: Date.now() - 60_000 };
    m.directory.directoryHasRows.mockResolvedValue(true);
    m.directory.getDirectoryEntry.mockResolvedValue(entry);
    m.directory.getDirectoryTimes.mockResolvedValue(times);
    m.directory.phoneFactsFor.mockResolvedValue({
      hasNumber: true,
      setAtMs: times.phoneSetAtMs,
      sharedWith: 1,
    });
    await assessRequest(policy(), input());
    expect(m.directory.phoneFactsFor).toHaveBeenCalledWith(entry, times);
    const all = signals.get(checkIdFor('1001')) ?? [];
    expect(all.find((s) => s.key === 'number_recently_set')).toMatchObject({ points: 30 });
    expect(all.find((s) => s.key === 'callback_reused')).toMatchObject({ points: 30 });
    expect(all.find((s) => s.key === 'callback_not_on_file')).toMatchObject({ points: 0 });
  });

  it('step 5: a failed count throws (D44) instead of scoring 0', async () => {
    m.directory.phoneFactsFor.mockRejectedValue(new Error('sql down'));
    await expect(assessRequest(policy(), input())).rejects.toThrow('sql down');
    expect(checks.size).toBe(0);
  });
});
