// Triggers and consumers (finding 15): what the trigger queues, and the backfill page
// records that make a duplicate delivery harmless (D30).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AsyncEvent, InvocationError } from '@forge/events';
import { defaultPolicy } from '../../src/core/policy';
import type { BackfillJob, GateEvent, RequestJob } from '../../src/forge/queues';

const m = vi.hoisted(() => ({
  assessRequest: vi.fn(),
  jira: {
    DONE_SEARCH_BATCH: 50,
    getChangeHistory: vi.fn(),
    getRequestInfo: vi.fn(),
    searchDoneIssues: vi.fn(),
    getRequestTypeFieldId: vi.fn(),
    getStatusName: vi.fn(),
    isDoneStatusId: vi.fn(),
    searchOpenRequests: vi.fn(),
  },
  records: {
    getCheck: vi.fn(),
    getClassification: vi.fn(),
    listActiveConfirmationFactors: vi.fn(),
    listChecksToReconcile: vi.fn(),
    listMappedWithoutCheck: vi.fn(),
    listWatchedChecks: vi.fn(),
    readReporterMark: vi.fn(),
  },
  listGateTransitions: vi.fn(),
  ledgerEventExists: vi.fn(),
  reconcileQuietly: vi.fn(),
  store: {
    getBackfillState: vi.fn(),
    getCachedTypeFieldId: vi.fn(),
    getKey: vi.fn(),
    getPolicy: vi.fn(),
    getSweepCursor: vi.fn(),
    putBackfillState: vi.fn(),
    putSweepCursor: vi.fn(),
    putSweepPart: vi.fn(),
    putGateSeen: vi.fn(),
    setIfAbsent: vi.fn(),
  },
  onRequestReporterChanged: vi.fn(),
  recordWithoutCheck: vi.fn(),
  onConfirmationReporterChanged: vi.fn(),
  requestsPush: vi.fn(),
  backfillPush: vi.fn(),
  sweepPush: vi.fn(),
  writeLedger: vi.fn(),
  lockdownOn: vi.fn(),
  endExpiredLockdown: vi.fn(),
  raiseOpenChecks: vi.fn(),
  runRollup: vi.fn(),
  runPrivacy: vi.fn(),
  runRetention: vi.fn(),
  listOverrideUses: vi.fn(),
  recordOverrideUse: vi.fn(),
  sweepOverrides: vi.fn(),
  voidOverridesOfIssue: vi.fn(),
}));

vi.mock('../../src/forge/assess', () => ({ assessRequest: m.assessRequest }));
vi.mock('../../src/forge/jira', () => m.jira);
vi.mock('../../src/forge/kvs/store', () => m.store);
vi.mock('../../src/forge/ownerCheck', () => ({
  onConfirmationReporterChanged: m.onConfirmationReporterChanged,
}));
vi.mock('../../src/forge/requestChanges', () => ({
  onRequestReporterChanged: m.onRequestReporterChanged,
  recordWithoutCheck: m.recordWithoutCheck,
}));
vi.mock('../../src/forge/queues', () => ({
  requestsQueue: { push: m.requestsPush },
  backfillQueue: { push: m.backfillPush },
  sweepQueue: { push: m.sweepPush },
}));
vi.mock('../../src/forge/reconcile', () => ({ reconcileQuietly: m.reconcileQuietly }));
vi.mock('../../src/forge/sql/db', () => ({
  describeError: (e: unknown) => String(e),
  isMissingTable: (e: unknown) => /doesn't exist/.test(String(e)),
  isSchemaError: () => false,
}));
vi.mock('../../src/forge/sql/overrides', () => ({ listOverrideUses: m.listOverrideUses }));
vi.mock('../../src/forge/override', () => ({
  recordOverrideUse: m.recordOverrideUse,
  sweepOverrides: m.sweepOverrides,
}));
vi.mock('../../src/forge/overrideEnd', () => ({
  voidOverridesOfIssue: m.voidOverridesOfIssue,
}));
vi.mock('../../src/forge/sql/ledger', () => ({
  writeLedger: m.writeLedger,
  listGateTransitions: m.listGateTransitions,
  ledgerEventExists: m.ledgerEventExists,
}));
vi.mock('../../src/forge/sql/records', () => m.records);
vi.mock('../../src/forge/directory', () => ({
  resumeStalledImport: vi.fn(),
  completePendingRemoval: vi.fn(),
}));

vi.mock('../../src/forge/lockdown', () => ({ lockdownOn: m.lockdownOn }));
vi.mock('../../src/forge/radar', () => ({
  endExpiredLockdown: m.endExpiredLockdown,
  raiseOpenChecks: m.raiseOpenChecks,
}));
vi.mock('../../src/forge/metrics', () => ({ runRollup: m.runRollup }));
vi.mock('../../src/forge/privacy', () => ({ runPrivacy: m.runPrivacy }));
vi.mock('../../src/forge/retention', () => ({ runRetention: m.runRetention }));

const events = await import('../../src/forge/events');

const asEvent = <T>(body: T) => ({ body }) as unknown as AsyncEvent<T & Record<string, unknown>>;

beforeEach(() => {
  vi.clearAllMocks();
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
  m.store.getCachedTypeFieldId.mockResolvedValue('customfield_10010');
  m.store.getSweepCursor.mockResolvedValue(null);
  m.store.putSweepCursor.mockResolvedValue(undefined);
  m.records.listMappedWithoutCheck.mockResolvedValue([]);
  m.records.listWatchedChecks.mockResolvedValue([]);
  m.records.listChecksToReconcile.mockResolvedValue([]);
  m.records.readReporterMark.mockResolvedValue(null);
  m.onRequestReporterChanged.mockResolvedValue(true);
  m.ledgerEventExists.mockResolvedValue(false);
  m.lockdownOn.mockResolvedValue(false);
  m.listOverrideUses.mockResolvedValue([]);
  m.sweepOverrides.mockResolvedValue(0);
  m.endExpiredLockdown.mockResolvedValue(false);
  m.raiseOpenChecks.mockResolvedValue({ handled: 0, left: 0 });
  m.runRollup.mockResolvedValue({
    ran: true,
    daily: false,
    dailyDone: false,
    days: 2,
    rows: 40,
  });
  m.runPrivacy.mockResolvedValue({
    state: 'not_due',
    calls: 0,
    reported: 0,
    closed: 0,
    updated: 0,
    erased: 0,
  });
  m.runRetention.mockResolvedValue({
    state: 'off',
    batches: 0,
    counts: { checks: 0, signals: 0, factors: 0, callerNumbers: 0, cues: 0, skipped: 0 },
  });
  m.store.getPolicy.mockResolvedValue({
    ...defaultPolicy(),
    mappings: {
      '10': {
        requestTypeId: '10',
        serviceDeskId: '1',
        projectId: '100',
        category: 'authentication_reset',
      },
    },
  });
});

const updated = (items: unknown[]) => ({
  eventType: 'avi:jira:updated:issue',
  atlassianId: 'mallory',
  issue: { id: '2001', key: 'ITH-2', fields: { project: { projectTypeKey: 'service_desk' } } },
  changelog: { id: '777', items },
});

describe('onRequest', () => {
  it('queues a reporter change with who made it and the changelog id (finding 10)', async () => {
    await events.onRequest(
      updated([{ field: 'reporter', fieldId: 'reporter', from: 'a', to: 'b' }]),
    );
    expect(m.requestsPush).toHaveBeenCalledWith({
      body: expect.objectContaining({
        issueId: '2001',
        kind: 'updated',
        changed: ['reporter'],
        actorAccountId: 'mallory',
        changelogId: '777',
        reporterTo: 'b',
      }),
    });
  });

  it('ignores a Reporter item whose value does not change (the ITH-23 follow-up changelogs)', async () => {
    await events.onRequest(
      updated([{ field: 'reporter', fieldId: 'reporter', from: 'b', to: 'b' }]),
    );
    await events.onRequest(
      updated([
        {
          field: 'reporter',
          fieldId: 'reporter',
          from: null,
          to: null,
          fromString: 'Mallory',
          toString: 'Mallory',
        },
      ]),
    );
    expect(m.requestsPush).not.toHaveBeenCalled();
  });

  it('reads the new reporter from tmpToAccountId when "to" is empty', async () => {
    await events.onRequest(
      updated([
        { field: 'reporter', fieldId: 'reporter', tmpFromAccountId: 'a', tmpToAccountId: 'b' },
      ]),
    );
    expect(m.requestsPush.mock.calls[0]?.[0].body).toMatchObject({
      changed: ['reporter'],
      reporterTo: 'b',
    });
  });

  it('never logs account ids, only the changelog id and item count', async () => {
    await events.onRequest(
      updated([{ field: 'reporter', fieldId: 'reporter', from: 'olivia-id', to: 'mallory-id' }]),
    );
    const logged = vi
      .mocked(console.log)
      .mock.calls.map((c) => String(c[0]))
      .join(' | ');
    expect(logged).toContain('changelog=777 items=1');
    expect(logged).not.toMatch(/olivia-id|mallory-id/);
  });

  it('detects a request type change by field id', async () => {
    await events.onRequest(
      updated([{ field: 'Customer Request Type', fieldId: 'customfield_10010' }]),
    );
    expect(m.requestsPush.mock.calls[0]?.[0].body.changed).toEqual(['request_type']);
  });

  it('ignores other changes and non-service projects', async () => {
    await events.onRequest(updated([{ field: 'summary', fieldId: 'summary' }]));
    const other = updated([{ field: 'reporter' }]);
    other.issue.fields.project.projectTypeKey = 'software';
    await events.onRequest(other);
    expect(m.requestsPush).not.toHaveBeenCalled();
  });

  it('queues a created request with the reporter at creation', async () => {
    await events.onRequest({
      eventType: 'avi:jira:created:issue',
      issue: {
        id: '1001',
        key: 'ITH-1',
        fields: {
          project: { id: '100', projectTypeKey: 'service_desk' },
          reporter: { accountId: 'olivia' },
        },
      },
    });
    expect(m.requestsPush.mock.calls[0]?.[0].body).toMatchObject({
      kind: 'created',
      reporterAtCreation: 'olivia',
      // Audit B, F3: for the classification written before any Jira read.
      projectId: '100',
    });
  });
});

describe('runRequestJob', () => {
  it('passes the actor, changelog id and new reporter to the tamper handler, then assesses', async () => {
    m.onConfirmationReporterChanged.mockResolvedValue(true);
    m.assessRequest.mockResolvedValue('confirmation');
    const job: RequestJob = {
      issueId: '2001',
      issueKey: 'ITH-2',
      kind: 'updated',
      reporterAtCreation: null,
      changed: ['reporter'],
      actorAccountId: 'mallory',
      changelogId: '777',
      reporterTo: 'b',
    };
    await events.runRequestJob(asEvent(job));
    expect(m.onConfirmationReporterChanged).toHaveBeenCalledWith('2001', 'mallory', '777', 'b');
    expect(m.assessRequest).toHaveBeenCalledOnce();
  });
});

describe('backfill pages (D30, finding 11)', () => {
  const state = {
    runId: 'r1',
    v: 2 as const,
    reason: 'install' as const,
    typeIds: [],
    projectIds: ['100'],
    nextPageToken: null,
    pages: 0,
    classified: 0,
    queued: 0,
    done: false,
    startedAtMs: 1,
    updatedAtMs: 1,
    lastError: null,
  };

  beforeEach(() => {
    m.store.getBackfillState.mockResolvedValue(state);
    m.jira.getRequestTypeFieldId.mockResolvedValue('customfield_10010');
    m.jira.searchOpenRequests.mockResolvedValue({
      issues: [{ issueId: '1001', issueKey: 'ITH-1', requestTypeId: '10' }],
      nextPageToken: 'tok-2',
    });
    m.assessRequest.mockResolvedValue('scored');
  });

  it('the first delivery records the page and moves the run on', async () => {
    m.store.setIfAbsent.mockResolvedValue(true);
    await events.runBackfillPage(asEvent<BackfillJob>({ runId: 'r1', page: 0 }));
    expect(m.store.setIfAbsent).toHaveBeenCalledWith('backfill:r1:page:0', expect.anything(), 30);
    expect(m.store.putBackfillState).toHaveBeenCalledWith(
      expect.objectContaining({ pages: 1, nextPageToken: 'tok-2', done: false }),
    );
    expect(m.backfillPush).toHaveBeenCalledWith({ body: { runId: 'r1', page: 1 } });
  });

  it('a duplicate delivery of the same page does not move the run again', async () => {
    m.store.setIfAbsent.mockResolvedValue(false);
    await events.runBackfillPage(asEvent<BackfillJob>({ runId: 'r1', page: 0 }));
    expect(m.store.putBackfillState).not.toHaveBeenCalled();
    expect(m.backfillPush).not.toHaveBeenCalled();
    expect(m.writeLedger).not.toHaveBeenCalled();
  });

  it('a stale job for an earlier page is dropped before any work', async () => {
    m.store.getBackfillState.mockResolvedValue({ ...state, pages: 2 });
    await events.runBackfillPage(asEvent<BackfillJob>({ runId: 'r1', page: 1 }));
    expect(m.jira.searchOpenRequests).not.toHaveBeenCalled();
  });

  it('a stalled run whose page was recorded moves on from the record', async () => {
    m.store.getBackfillState.mockResolvedValue({ ...state, updatedAtMs: 0 });
    m.store.getKey.mockResolvedValue({ nextPageToken: null, requests: 3, scored: 1, failed: 0 });
    await events.resumeStaleBackfill();
    expect(m.store.putBackfillState).toHaveBeenCalledWith(
      expect.objectContaining({ pages: 1, done: true }),
    );
    expect(m.backfillPush).not.toHaveBeenCalled();
  });
});

describe('runGateEvent: status names in the ledger (1.1.3)', () => {
  const gateEvent = (transition: string): GateEvent => ({
    eventId: 'e1',
    gate: 'verified',
    decision: 'blocked',
    reason: 'check_open',
    path: 'storage',
    issueId: '10001',
    issueKey: 'ITH-1',
    checkId: 'c1',
    actorAccountId: 'agent-1',
    transition,
  });

  it('stores both names and keeps the ids', async () => {
    m.jira.getStatusName.mockImplementation((id: string) =>
      Promise.resolve(id === '10004' ? 'Waiting for support' : 'Resolved'),
    );
    await events.runGateEvent(asEvent(gateEvent('10004->5')));
    expect(m.writeLedger).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'gate:e1',
        eventType: 'gate.blocked',
        data: expect.objectContaining({
          transition: '10004->5',
          fromStatus: 'Waiting for support',
          toStatus: 'Resolved',
        }) as unknown,
      }),
    );
  });

  it('still writes the entry, with ids only, when a lookup fails', async () => {
    m.jira.getStatusName.mockRejectedValue(new Error('HTTP 500'));
    await events.runGateEvent(asEvent(gateEvent('10004->5')));
    expect(m.writeLedger).toHaveBeenCalledTimes(1);
    const data = (m.writeLedger.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
    expect(data.transition).toBe('10004->5');
    expect(data).not.toHaveProperty('fromStatus');
    expect(data).not.toHaveProperty('toStatus');
  });

  it('Cancel passing a denied or withdrawn check is recorded once per check (audit B, F1)', async () => {
    m.jira.getStatusName.mockResolvedValue('Canceled');
    const finished = {
      ...gateEvent('3->6'),
      gate: 'finished' as const,
      decision: 'finished_passed' as const,
      reason: 'check_finished',
    };
    await events.runGateEvent(asEvent(finished));
    expect(m.writeLedger).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'gate.finished_passed:c1',
        eventType: 'gate.finished_passed',
        checkId: 'c1',
      }),
    );
  });

  it('looks up no "from" status on the create transition', async () => {
    m.jira.getStatusName.mockResolvedValue('Open');
    await events.runGateEvent(asEvent(gateEvent('create->1')));
    expect(m.jira.getStatusName).toHaveBeenCalledTimes(1);
    expect(m.jira.getStatusName).toHaveBeenCalledWith('1');
  });
});

describe('a lost trigger is recovered (audit finding 2)', () => {
  const created = (extra: Record<string, unknown> = {}) => ({
    eventType: 'avi:jira:created:issue',
    issue: {
      id: '1001',
      key: 'ITH-1',
      fields: { project: { projectTypeKey: 'service_desk' }, reporter: { accountId: 'olivia' } },
    },
    ...extra,
  });

  it('a failed queue push asks Jira to retry the trigger instead of throwing', async () => {
    m.requestsPush.mockRejectedValue(new Error('queue down'));
    const result = await events.onRequest(created());
    // InvocationError's constructor returns the plain { _retry, retryOptions } Forge reads.
    const json = result as unknown as {
      _retry: boolean;
      retryOptions: InvocationError['retryOptions'];
    };
    expect(json._retry).toBe(true);
    expect(json.retryOptions).toMatchObject({ retryReason: 'FUNCTION_RETRY_REQUEST' });
    expect(json.retryOptions.retryAfter).toBeGreaterThan(0);
  });

  it('a failed field-id read asks for a retry too', async () => {
    m.store.getCachedTypeFieldId.mockRejectedValue(new Error('kvs down'));
    const result = await events.onRequest(created());
    expect(result).toMatchObject({ _retry: true });
  });

  it('a queued event returns nothing', async () => {
    m.requestsPush.mockResolvedValue(undefined);
    expect(await events.onRequest(created())).toBeUndefined();
  });

  it('carries the type at creation when the event includes custom fields (finding 1)', async () => {
    m.requestsPush.mockResolvedValue(undefined);
    await events.onRequest(
      created({
        customFieldsStatus: 'INCLUDED',
        customFields: { customfield_10010: { requestType: { id: '10' } } },
      }),
    );
    expect(m.requestsPush.mock.calls[0]?.[0].body).toMatchObject({ typeAtCreation: '10' });
    m.requestsPush.mockClear();
    await events.onRequest(created());
    expect(m.requestsPush.mock.calls[0]?.[0].body).not.toHaveProperty('typeAtCreation');
  });

  it('the job hands the type at creation to the assessment', async () => {
    m.assessRequest.mockResolvedValue('scored');
    await events.runRequestJob(
      asEvent<RequestJob>({
        issueId: '1001',
        issueKey: 'ITH-1',
        kind: 'created',
        reporterAtCreation: 'olivia',
        typeAtCreation: '10',
        changed: [],
      }),
    );
    expect(m.assessRequest.mock.calls[0]?.[1]).toMatchObject({ typeAtCreation: '10' });
  });

  describe('the sweep', () => {
    beforeEach(() => {
      m.jira.getRequestTypeFieldId.mockResolvedValue('customfield_10010');
      m.records.listActiveConfirmationFactors.mockResolvedValue([]);
      m.store.getBackfillState.mockResolvedValue(null);
      m.assessRequest.mockResolvedValue('scored');
    });

    const sweep = () => events.runSweep(asEvent({ reason: 'hourly' as const }));

    it('ends an expired lockdown before reconciling, then passes the lockdown to each check (D64)', async () => {
      m.jira.searchOpenRequests.mockResolvedValue({ issues: [], nextPageToken: null });
      m.records.listChecksToReconcile.mockResolvedValue([{ id: 'c1', createdAtMs: 1 }]);
      const order: string[] = [];
      m.endExpiredLockdown.mockImplementation(() => {
        order.push('end');
        return Promise.resolve(true);
      });
      m.reconcileQuietly.mockImplementation(() => {
        order.push('reconcile');
        return Promise.resolve(null);
      });
      m.lockdownOn.mockResolvedValue(true);
      await sweep();
      expect(order).toEqual(['end', 'reconcile']);
      expect(m.reconcileQuietly).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({ lockdown: true }),
      );
      expect(m.raiseOpenChecks).toHaveBeenCalledTimes(1);
    });

    it('without a lockdown, nothing is raised and the rollup still runs', async () => {
      m.jira.searchOpenRequests.mockResolvedValue({ issues: [], nextPageToken: null });
      m.records.listChecksToReconcile.mockResolvedValue([{ id: 'c1', createdAtMs: 1 }]);
      await sweep();
      expect(m.reconcileQuietly).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({ lockdown: false }),
      );
      expect(m.raiseOpenChecks).not.toHaveBeenCalled();
      expect(m.runRollup).toHaveBeenCalledTimes(1);
    });

    it('runs reporting, then retention, after the rollup; a failure in one never stops the other (D67 amended)', async () => {
      m.jira.searchOpenRequests.mockResolvedValue({ issues: [], nextPageToken: null });
      const order: string[] = [];
      m.runRollup.mockImplementation(() => {
        order.push('rollup');
        return Promise.resolve({ ran: true, daily: false, dailyDone: false, days: 2, rows: 0 });
      });
      m.runPrivacy.mockImplementation(() => {
        order.push('privacy');
        return Promise.reject(new Error('KVS unavailable'));
      });
      m.runRetention.mockImplementation(() => {
        order.push('retention');
        return Promise.resolve({
          state: 'done',
          batches: 1,
          counts: { checks: 3, signals: 0, factors: 0, callerNumbers: 0, cues: 0, skipped: 0 },
        });
      });
      await sweep();
      expect(order).toEqual(['rollup', 'privacy', 'retention']);
      expect(m.runRetention.mock.calls[0]?.[0]).toMatchObject({ mappings: expect.anything() });
      const line = vi
        .mocked(console.log)
        .mock.calls.map((c) => String(c[0]))
        .find((l) => l.startsWith('Sweep job='));
      expect(line).toContain('privacy=- reported=0 erased=0 retention=done purged=3');
    });

    it('re-assesses a request stored as unmapped whose type is now sensitive', async () => {
      m.jira.searchOpenRequests.mockResolvedValue({
        issues: [{ issueId: '1001', issueKey: 'ITH-1', requestTypeId: '10' }],
        nextPageToken: null,
      });
      m.records.getClassification.mockResolvedValue({ mapped: false, requestTypeId: '20' });
      await sweep();
      expect(m.assessRequest).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ issueId: '1001', typeChanged: true, source: 'sweep' }),
      );
    });

    it('leaves stored classifications alone otherwise', async () => {
      m.jira.searchOpenRequests.mockResolvedValue({
        issues: [
          { issueId: '1001', issueKey: 'ITH-1', requestTypeId: '20' },
          { issueId: '1002', issueKey: 'ITH-2', requestTypeId: '10', reporterId: null },
        ],
        nextPageToken: null,
      });
      m.records.getClassification.mockImplementation((id: string) =>
        Promise.resolve(id === '1001' ? { mapped: false } : { mapped: true, requestTypeId: '10' }),
      );
      await sweep();
      expect(m.assessRequest).not.toHaveBeenCalled();
    });

    it('assesses mapped requests that never got a check, whatever their status (audit B, F4)', async () => {
      m.jira.searchOpenRequests.mockResolvedValue({ issues: [], nextPageToken: null });
      m.records.listMappedWithoutCheck.mockResolvedValue([
        { issueId: '1001', issueKey: 'ITH-1', classifiedAtMs: 5 },
        { issueId: '1002', issueKey: 'ITH-2', classifiedAtMs: 6 },
      ]);
      m.assessRequest.mockRejectedValueOnce(new Error('HTTP 503'));
      await sweep();
      expect(m.assessRequest).toHaveBeenCalledTimes(2);
      expect(m.assessRequest).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ issueId: '1002', source: 'sweep', reporterAtCreation: null }),
      );
      // A short page read to its end: the next sweep starts again from the oldest.
      expect(m.store.putSweepCursor).toHaveBeenCalledWith('unchecked', null);
    });

    it('reconciles from where the last sweep stopped, and moves the cursor on (audit B, F5)', async () => {
      m.jira.searchOpenRequests.mockResolvedValue({ issues: [], nextPageToken: null });
      m.store.getSweepCursor.mockImplementation((name: string) =>
        Promise.resolve(name === 'reconcile' ? { atMs: 7, id: 'c0' } : null),
      );
      const page = Array.from({ length: 200 }, (_, i) => ({ id: `c${i + 1}`, createdAtMs: 8 + i }));
      m.records.listChecksToReconcile.mockResolvedValue(page);
      await sweep();
      expect(m.records.listChecksToReconcile).toHaveBeenCalledWith(
        expect.any(Number),
        { atMs: 7, id: 'c0' },
        200,
      );
      expect(m.reconcileQuietly).toHaveBeenCalledTimes(200);
      expect(m.store.putSweepCursor).toHaveBeenCalledWith('reconcile', {
        atMs: 207,
        id: 'c200',
      });
    });

    it('handles a confirmation request whose reporter changed while the event was lost', async () => {
      m.jira.searchOpenRequests.mockResolvedValue({ issues: [], nextPageToken: null });
      m.records.listActiveConfirmationFactors.mockResolvedValue([
        {
          id: 'f1',
          type: 'owner_check',
          subjectAccountId: 'olivia',
          approverAccountId: null,
          confirmationIssueId: '3001',
          confirmationIssueKey: 'ITH-3',
        },
        {
          id: 'f2',
          type: 'manager_approval',
          subjectAccountId: 'olivia',
          approverAccountId: 'max',
          confirmationIssueId: '3002',
          confirmationIssueKey: 'ITH-4',
        },
      ]);
      m.jira.getRequestInfo.mockImplementation((key: string) =>
        Promise.resolve({ reporterId: key === 'ITH-3' ? 'mallory' : 'max' }),
      );
      m.onConfirmationReporterChanged.mockResolvedValue(true);
      await sweep();
      expect(m.onConfirmationReporterChanged).toHaveBeenCalledTimes(1);
      expect(m.onConfirmationReporterChanged).toHaveBeenCalledWith('3001', null, null, 'mallory');
    });

    it('a failed reporter read is logged and the sweep carries on', async () => {
      m.jira.searchOpenRequests.mockResolvedValue({ issues: [], nextPageToken: null });
      m.records.listActiveConfirmationFactors.mockResolvedValue([
        {
          id: 'f1',
          type: 'owner_check',
          subjectAccountId: 'olivia',
          approverAccountId: null,
          confirmationIssueId: '3001',
          confirmationIssueKey: 'ITH-3',
        },
        {
          id: 'f2',
          type: 'owner_check',
          subjectAccountId: 'sam',
          approverAccountId: null,
          confirmationIssueId: '3002',
          confirmationIssueKey: 'ITH-4',
        },
      ]);
      m.jira.getRequestInfo.mockImplementation((key: string) =>
        key === 'ITH-3'
          ? Promise.reject(new Error('HTTP 500'))
          : Promise.resolve({ reporterId: 'mallory' }),
      );
      await sweep();
      expect(m.onConfirmationReporterChanged).toHaveBeenCalledWith('3002', null, null, 'mallory');
    });
  });
});

describe('a request completed without passing the gate (D43; audit B, F1, F5, F15)', () => {
  // The ledger as a map of entries, and the watched-checks query as the SQL runs it (the
  // statement itself is run in records.test.ts): open, locked, denied and withdrawn checks with
  // no bypass or monitored entry, minus denied or withdrawn ones Cancel passed.
  const HOUR = 60 * 60 * 1000;
  let ledger: Map<string, { eventType: string; data: Record<string, unknown> }>;
  let checks: {
    id: string;
    issueId: string;
    issueKey: string;
    status: string;
    createdAtMs: number;
  }[];
  let enteredAt: number;
  let kvsStore: Map<string, unknown>;
  const sweep = () => events.runSweep(asEvent({ reason: 'hourly' as const }));
  const of = (type: string) => [...ledger.entries()].filter(([, e]) => e.eventType === type);
  const bypasses = () => of('gate.bypassed');
  /** The first check, with a new status. */
  const firstAs = (status: string) => {
    const first = checks[0];
    if (!first) throw new Error('no checks');
    checks[0] = { ...first, status };
    return checks[0];
  };

  beforeEach(() => {
    ledger = new Map();
    enteredAt = Date.now() - 2 * HOUR;
    // KVS, for the cutover: written only if absent. Set before these requests reached Done.
    kvsStore = new Map([['sweep:bypass-cutover', Date.now() - 30 * 24 * HOUR]]);
    m.store.setIfAbsent.mockImplementation((key: string, value: unknown) => {
      if (kvsStore.has(key)) return Promise.resolve(false);
      kvsStore.set(key, value);
      return Promise.resolve(true);
    });
    m.store.getKey.mockImplementation((key: string) => Promise.resolve(kvsStore.get(key) ?? null));
    checks = [
      { id: 'c-open', issueId: '1001', issueKey: 'ITH-1', status: 'open', createdAtMs: 1 },
      { id: 'c-verified', issueId: '1002', issueKey: 'ITH-2', status: 'verified', createdAtMs: 2 },
      { id: 'c-locked', issueId: '1003', issueKey: 'ITH-3', status: 'locked', createdAtMs: 3 },
    ];
    m.jira.getRequestTypeFieldId.mockResolvedValue('customfield_10010');
    m.jira.searchOpenRequests.mockResolvedValue({ issues: [], nextPageToken: null });
    m.records.listActiveConfirmationFactors.mockResolvedValue([]);
    m.store.getBackfillState.mockResolvedValue(null);
    m.records.listWatchedChecks.mockImplementation(() =>
      Promise.resolve(
        checks.filter(
          (c) =>
            ['open', 'locked', 'denied', 'withdrawn'].includes(c.status) &&
            !ledger.has(`gate.bypassed:${c.id}`) &&
            !ledger.has(`gate.monitored:${c.id}`) &&
            !(
              ['denied', 'withdrawn'].includes(c.status) &&
              ledger.has(`gate.finished_passed:${c.id}`)
            ),
        ),
      ),
    );
    m.records.getCheck.mockImplementation((id: string) =>
      Promise.resolve(checks.find((c) => c.id === id) ?? null),
    );
    m.writeLedger.mockImplementation(
      (e: { eventId: string; eventType: string; data: Record<string, unknown> }) => {
        if (!ledger.has(e.eventId)) ledger.set(e.eventId, e);
        return Promise.resolve();
      },
    );
    m.ledgerEventExists.mockImplementation((id: string) => Promise.resolve(ledger.has(id)));
    m.listGateTransitions.mockResolvedValue([]);
    // The request entered Resolved (status 5) two hours ago.
    m.jira.getChangeHistory.mockImplementation(() =>
      Promise.resolve({
        histories: [
          {
            created: new Date(enteredAt).toISOString(),
            items: [{ field: 'status', fieldId: 'status', from: '3', to: '5' }],
          },
        ],
        complete: true,
      }),
    );
    // Jira: ITH-1 and ITH-2 are Done (Resolved, status 5); ITH-3 is still open.
    m.jira.searchDoneIssues.mockImplementation((ids: string[]) =>
      Promise.resolve(
        ids
          .filter((id) => id === '1001' || id === '1002')
          .map((issueId) => ({ issueId, statusId: '5', statusName: 'Resolved' })),
      ),
    );
  });

  it('records exactly one bypass across two sweeps, and none for a verified check', async () => {
    await sweep();
    await sweep();
    expect(bypasses().map(([id]) => id)).toEqual(['gate.bypassed:c-open']);
    expect(bypasses()[0]?.[1].data).toMatchObject({
      issueKey: 'ITH-1',
      checkStatus: 'open',
      statusId: '5',
      statusName: 'Resolved',
    });
  });

  it('only asks Jira about the watched checks', async () => {
    await sweep();
    expect(m.jira.searchDoneIssues).toHaveBeenCalledWith(['1001', '1003']);
  });

  it('a withdrawn check completed outside Cancel is a bypass (F1)', async () => {
    firstAs('withdrawn');
    await sweep();
    expect(bypasses().map(([id]) => id)).toEqual(['gate.bypassed:c-open']);
    expect(bypasses()[0]?.[1].data).toMatchObject({ checkStatus: 'withdrawn' });
  });

  it('a denied check ("This wasn\'t me") completed outside Cancel is a bypass (F1)', async () => {
    firstAs('denied');
    await sweep();
    expect(bypasses()).toHaveLength(1);
  });

  // Open item 17: the cutover.
  it('the first sweep stores the cutover once; later sweeps keep it', async () => {
    kvsStore.clear();
    const before = Date.now();
    await sweep();
    const first = kvsStore.get('sweep:bypass-cutover');
    expect(typeof first).toBe('number');
    expect(first as number).toBeGreaterThanOrEqual(before);
    await sweep();
    expect(kvsStore.get('sweep:bypass-cutover')).toBe(first);
  });

  it('an old denied check whose request was cancelled before the cutover is not flagged', async () => {
    firstAs('denied');
    kvsStore.set('sweep:bypass-cutover', enteredAt + HOUR);
    await sweep();
    await sweep();
    expect(bypasses()).toEqual([]);
  });

  it('a new denied check whose request reached Done after the cutover is flagged', async () => {
    firstAs('denied');
    kvsStore.set('sweep:bypass-cutover', enteredAt - HOUR);
    await sweep();
    expect(bypasses().map(([id]) => id)).toEqual(['gate.bypassed:c-open']);
  });

  it('a first sweep after the deploy flags no old cancelled denied check, and an open one still is', async () => {
    kvsStore.clear();
    firstAs('denied');
    checks[2] = {
      id: 'c-locked',
      issueId: '1002',
      issueKey: 'ITH-3',
      status: 'open',
      createdAtMs: 3,
    };
    await sweep();
    expect(bypasses().map(([id]) => id)).toEqual(['gate.bypassed:c-locked']);
  });

  it('an unreadable cutover leaves denied checks for later and still flags open ones', async () => {
    firstAs('denied');
    checks[2] = {
      id: 'c-locked',
      issueId: '1002',
      issueKey: 'ITH-3',
      status: 'open',
      createdAtMs: 3,
    };
    m.store.getKey.mockRejectedValue(new Error('KVS down'));
    await sweep();
    expect(bypasses().map(([id]) => id)).toEqual(['gate.bypassed:c-locked']);
  });

  it('a denied or withdrawn check that Cancel passed is not a bypass, even listed before the entry landed', async () => {
    m.records.listWatchedChecks.mockResolvedValue([firstAs('withdrawn')]);
    ledger.set('gate.finished_passed:c-open', { eventType: 'gate.finished_passed', data: {} });
    await sweep();
    expect(bypasses()).toEqual([]);
  });

  it('monitor mode letting the gated transition into that status through is recorded once as monitored (F5)', async () => {
    m.listGateTransitions.mockResolvedValue([
      { transition: '10004->5', createdAtMs: enteredAt + 3_000 },
    ]);
    await sweep();
    await sweep();
    expect(bypasses()).toEqual([]);
    expect(of('gate.monitored').map(([id]) => id)).toEqual(['gate.monitored:c-open']);
    // The second sweep no longer asks about it.
    expect(m.jira.searchDoneIssues).toHaveBeenLastCalledWith(['1003']);
  });

  it('a monitored transition into another status does not excuse this one', async () => {
    m.listGateTransitions.mockResolvedValue([
      { transition: '10004->3', createdAtMs: enteredAt + 3_000 },
    ]);
    await sweep();
    expect(bypasses()).toHaveLength(1);
  });

  it('an old would-block entry for the same status does not excuse a later bypass (F15)', async () => {
    m.listGateTransitions.mockResolvedValue([
      { transition: '10004->5', createdAtMs: enteredAt - 3 * 24 * HOUR },
    ]);
    await sweep();
    expect(bypasses()).toHaveLength(1);
  });

  it('a request that reached Done minutes ago is judged by a later sweep, not this one', async () => {
    enteredAt = Date.now() - 5 * 60 * 1000;
    await sweep();
    expect(bypasses()).toEqual([]);
    enteredAt = Date.now() - HOUR;
    await sweep();
    expect(bypasses()).toHaveLength(1);
  });

  it('a check verified since the list was read is not a bypass', async () => {
    m.records.getCheck.mockImplementation((id: string) =>
      Promise.resolve({ ...checks.find((c) => c.id === id), status: 'verified' }),
    );
    await sweep();
    expect(bypasses()).toEqual([]);
  });

  it('a history that cannot be read records nothing this time', async () => {
    m.jira.getChangeHistory.mockRejectedValue(new Error('HTTP 500'));
    await expect(sweep()).resolves.toBeUndefined();
    expect(bypasses()).toEqual([]);
  });

  it('a failed search is logged and the sweep finishes', async () => {
    m.jira.searchDoneIssues.mockRejectedValue(new Error('HTTP 500'));
    await expect(sweep()).resolves.toBeUndefined();
    expect(bypasses()).toEqual([]);
  });

  it('pages the watched list with a cursor (F5)', async () => {
    m.store.getSweepCursor.mockImplementation((name: string) =>
      Promise.resolve(name === 'watched' ? { atMs: 0, id: 'start' } : null),
    );
    await sweep();
    expect(m.records.listWatchedChecks).toHaveBeenCalledWith({ atMs: 0, id: 'start' }, 200);
    // Two rows, under the limit, all handled: the list was read to its end.
    expect(m.store.putSweepCursor).toHaveBeenCalledWith('watched', null);
    const full = Array.from({ length: 200 }, (_, i) => ({
      id: `c${i}`,
      issueId: `${5000 + i}`,
      issueKey: `ITH-${5000 + i}`,
      status: 'open',
      createdAtMs: 10 + i,
    }));
    m.records.listWatchedChecks.mockResolvedValue(full);
    m.store.putSweepCursor.mockClear();
    await sweep();
    expect(m.store.putSweepCursor).toHaveBeenCalledWith('watched', { atMs: 209, id: 'c199' });
  });
});
