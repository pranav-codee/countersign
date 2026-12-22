// Issue triggers and queue consumers. The trigger only enqueues (PLAN.md "What happens on one
// request"); the consumers do the work and throw on failure so the event is retried.
import { randomUUID } from 'crypto';
import { InvocationError, InvocationErrorCode, type AsyncEvent } from '@forge/events';
import { backfillJobAction, backfillPageKey } from '../core/backfill';
import {
  BYPASS_CUTOVER_KEY,
  bypassEventId,
  bypassVerdict,
  enteredStatusAtMs,
  finishedPassedEventId,
  monitoredEventId,
  monitoredTargets,
  statusChanges,
  tooRecentToJudge,
} from '../core/bypass';
import { typeFromCreatedEvent } from '../core/classify';
import { overrideExcuses } from '../core/override';
import { coveredProjectIds, isMapped, type Policy } from '../core/policy';
import { reporterChangeFrom } from '../core/reporterChange';
import { factorRecipient } from '../core/types';
import type { SweepPart } from '../core/sweepParts';
import { asId, pick } from '../core/util';
import { assessRequest } from './assess';
import { completePendingRemoval, resumeStalledImport } from './directory';
import {
  DONE_SEARCH_BATCH,
  getChangeHistory,
  getRequestInfo,
  getRequestTypeFieldId,
  getStatusName,
  isDoneStatusId,
  searchDoneIssues,
  searchOpenRequests,
  type OpenRequest,
} from './jira';
import {
  getBackfillState,
  getCachedTypeFieldId,
  getKey,
  getPolicy,
  getSweepCursor,
  putBackfillState,
  putGateSeen,
  putSweepPart,
  putSweepCursor,
  setIfAbsent,
  type BackfillState,
  type SweepListName,
} from './kvs/store';
import { repairImpersonations } from './impersonation';
import { lockdownOn } from './lockdown';
import { runRollup, type RollupResult } from './metrics';
import { recordOverrideUse, sweepOverrides } from './override';
import { voidOverridesOfIssue } from './overrideEnd';
import { runPrivacy, type PrivacyRun } from './privacy';
import { runRetention, type RetentionRun } from './retention';
import { endExpiredLockdown, raiseOpenChecks } from './radar';
import { onRequestReporterChanged, recordWithoutCheck } from './requestChanges';
import { onConfirmationReporterChanged } from './ownerCheck';
import {
  backfillQueue,
  requestsQueue,
  sweepQueue,
  type BackfillJob,
  type GateEvent,
  type RequestJob,
  type SweepJob,
} from './queues';
import { reconcileQuietly } from './reconcile';
import { describeError, isMissingTable, isSchemaError } from './sql/db';
import { ledgerEventExists, listGateTransitions, writeLedger } from './sql/ledger';
import { listOverrideUses } from './sql/overrides';
import {
  getCheck,
  getClassification,
  listActiveConfirmationFactors,
  listChecksToReconcile,
  listMappedWithoutCheck,
  listWatchedChecks,
  readReporterMark,
  type SweepCursor,
} from './sql/records';

// ---------- trigger: avi:jira:created:issue and avi:jira:updated:issue ----------

/**
 * The trigger only queues. A trigger is retried for an app-level error only when it returns an
 * InvocationError (Jira events reference, "Retry app level errors"; at most four times), so a
 * failure to queue asks for one instead of throwing, which would lose the event (audit finding 2).
 */
export async function onRequest(event: unknown): Promise<InvocationError | undefined> {
  try {
    await queueRequest(event);
    return undefined;
  } catch (error) {
    console.error(
      `Trigger could not queue issue=${asId(pick(event, 'issue', 'id')) ?? '-'}: ${describeError(error)}; retry requested`,
    );
    return new InvocationError({
      retryAfter: TRIGGER_RETRY_AFTER_S,
      retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST,
    });
  }
}

const TRIGGER_RETRY_AFTER_S = 60;

async function queueRequest(event: unknown): Promise<void> {
  const issueId = asId(pick(event, 'issue', 'id'));
  const issueKey = asId(pick(event, 'issue', 'key'));
  if (!issueId || !issueKey) return;
  // The manifest filter already limits events to service projects; this is a second check.
  if (pick(event, 'issue', 'fields', 'project', 'projectTypeKey') !== 'service_desk') return;

  const eventType = pick(event, 'eventType');
  const typeFieldId = await getCachedTypeFieldId();
  if (eventType === 'avi:jira:created:issue') {
    // Audit finding 1: the request type at creation, when the event carries it.
    const typeAtCreation = typeFromCreatedEvent(event, typeFieldId);
    await requestsQueue.push({
      body: {
        issueId,
        issueKey,
        kind: 'created',
        reporterAtCreation: asId(pick(event, 'issue', 'fields', 'reporter', 'accountId')),
        ...(typeAtCreation !== undefined ? { typeAtCreation } : {}),
        projectId: asId(pick(event, 'issue', 'fields', 'project', 'id')),
        changed: [],
      },
    });
    console.log(
      `Queued created issue=${issueId} typeAtCreation=${typeAtCreation === undefined ? 'unknown' : 'known'}`,
    );
    return;
  }

  const items = pick(event, 'changelog', 'items');
  if (!Array.isArray(items)) return;
  const changelogId = asId(pick(event, 'changelog', 'id'));
  const changed = new Set<RequestJob['changed'][number]>();
  // Only a Reporter item whose value really changes counts: Jira and JSM can write follow-up
  // changelogs after one reporter edit (seen on ITH-23).
  const reporter = reporterChangeFrom(items);
  if (reporter) changed.add('reporter');
  const reporterItems = items.filter(
    (item) => pick(item, 'field') === 'reporter' || pick(item, 'fieldId') === 'reporter',
  ).length;
  for (const item of items) {
    const field = String(pick(item, 'field') ?? '');
    const fieldId = String(pick(item, 'fieldId') ?? '');
    if ((typeFieldId && fieldId === typeFieldId) || /request type/i.test(field)) {
      changed.add('request_type');
    }
  }
  if (changed.size === 0) {
    if (reporterItems > 0) {
      console.log(
        `Ignored unchanged reporter item issue=${issueId} changelog=${changelogId ?? '-'} items=${items.length}`,
      );
    }
    return;
  }
  await requestsQueue.push({
    body: {
      issueId,
      issueKey,
      kind: 'updated',
      reporterAtCreation: null,
      changed: [...changed],
      actorAccountId: asId(pick(event, 'atlassianId')),
      changelogId,
      reporterTo: reporter?.to ?? null,
    },
  });
  console.log(
    `Queued updated issue=${issueId} changed=${[...changed].join(',')} changelog=${changelogId ?? '-'} items=${items.length}`,
  );
}

// ---------- consumer: requests ----------

export async function runRequestJob(event: AsyncEvent<RequestJob>): Promise<void> {
  const job = event.body;
  const started = Date.now();
  if (job.changed.includes('reporter')) {
    const handled = await onConfirmationReporterChanged(
      job.issueId,
      job.actorAccountId ?? null,
      job.changelogId ?? null,
      job.reporterTo ?? null,
    );
    if (handled) console.log(`Confirmation request reporter changed, issue=${job.issueId}`);
  }
  // D82: before the assessment when there is a check, so a failed Jira read there can't hold back
  // the block. Without one yet, after it.
  const change = {
    issueId: job.issueId,
    issueKey: job.issueKey,
    changelogId: job.changelogId ?? `job-${event.jobId}`,
    actorAccountId: job.actorAccountId ?? null,
    reporterTo: job.reporterTo ?? null,
  };
  // D88: any change of request type ends a live override for good, whatever the new type is and
  // even if it is changed back. First, so a failed Jira read can't hold it back.
  if (job.changed.includes('request_type')) {
    await voidOverridesOfIssue(job.issueId, 'type_changed', change.actorAccountId);
  }
  const reporterChanged = job.changed.includes('reporter');
  const recorded = reporterChanged && (await onRequestReporterChanged(change));
  const policy = await getPolicy();
  if (Object.keys(policy.mappings).length > 0)
    await assessJob(policy, job, change.changelogId, started);
  if (reporterChanged && !recorded && !(await onRequestReporterChanged(change))) {
    await recordWithoutCheck(change);
  }
}

async function assessJob(
  policy: Policy,
  job: RequestJob,
  changelogId: string,
  started: number,
): Promise<void> {
  let outcome: Awaited<ReturnType<typeof assessRequest>>;
  try {
    outcome = await assessRequest(policy, {
      issueId: job.issueId,
      issueKey: job.issueKey,
      source: 'trigger',
      reporterAtCreation: job.reporterAtCreation,
      ...(job.typeAtCreation !== undefined ? { typeAtCreation: job.typeAtCreation } : {}),
      projectId: job.projectId ?? null,
      typeChanged: job.changed.includes('request_type'),
      changelogId,
      actorAccountId: job.actorAccountId ?? null,
      removedTypeIds: [],
    });
  } catch (error) {
    // Fix 2: before the database upgrade has run, assessment can't write the check. Throwing
    // hands the event back to the async events API, which retries it with backoff for up to
    // 24 hours; the upgrade runs well within that (the hourly fallback at the latest).
    if (isSchemaError(error)) {
      console.warn(`Assessment waits for the database upgrade issue=${job.issueId}; retried`);
    }
    throw error;
  }
  console.log(`Assessed issue=${job.issueId} outcome=${outcome} ms=${Date.now() - started}`);
}

// ---------- backfill: install, upgrade and mapping changes (D14, D30) ----------

const BACKFILL_PAGE = 50;
const STALE_MS = 20 * 60 * 1000;
const PAGE_RECORD_TTL_DAYS = 30;

interface PageRecord {
  nextPageToken: string | null;
  requests: number;
  scored: number;
  failed: number;
}

/**
 * Starts (or widens) a backfill run. An unfinished run is replaced by one that covers both
 * runs' projects and removed types, starting again from the first page; it is idempotent.
 */
export async function startBackfill(
  policy: Policy,
  reason: BackfillState['reason'],
  removedTypeIds: readonly string[],
  removedProjectIds: readonly string[],
): Promise<BackfillState | null> {
  const previous = await getBackfillState();
  const carry = previous && !previous.done ? previous : null;
  const projectIds = [
    ...new Set([...coveredProjectIds(policy), ...removedProjectIds, ...(carry?.projectIds ?? [])]),
  ].sort();
  if (projectIds.length === 0) return null;
  const now = Date.now();
  const state: BackfillState = {
    runId: randomUUID(),
    v: 2,
    reason: carry ? 'mapping' : reason,
    typeIds: [...new Set([...removedTypeIds, ...(carry?.typeIds ?? [])])].sort(),
    projectIds,
    nextPageToken: null,
    pages: 0,
    classified: 0,
    queued: 0,
    done: false,
    startedAtMs: now,
    updatedAtMs: now,
    lastError: null,
  };
  await putBackfillState(state);
  await backfillQueue.push({ body: { runId: state.runId, page: 0 } });
  await writeLedger({
    eventId: `backfill.started:${state.runId}`,
    checkId: null,
    issueId: null,
    eventType: 'backfill.started',
    actorAccountId: null,
    data: { runId: state.runId, reason: state.reason, projects: state.projectIds.length },
  });
  console.log(`Backfill started run=${state.runId} reason=${state.reason}`);
  return state;
}

/** Moves the run past a recorded page, then queues the next page unless it was the last. */
async function advanceBackfill(
  state: BackfillState,
  page: number,
  record: PageRecord,
  mappedTypes: number,
): Promise<void> {
  const next: BackfillState = {
    ...state,
    nextPageToken: record.nextPageToken,
    pages: page + 1,
    classified: state.classified + record.requests,
    queued: state.queued + record.scored,
    done: record.nextPageToken === null,
    updatedAtMs: Date.now(),
    lastError:
      record.failed > 0
        ? `${record.failed} request(s) on page ${page + 1} could not be assessed`
        : null,
  };
  await putBackfillState(next);
  await writeLedger({
    eventId: `backfill.progress:${state.runId}:${next.pages}`,
    checkId: null,
    issueId: null,
    eventType: next.done ? 'backfill.done' : 'backfill.progress',
    actorAccountId: null,
    data: {
      runId: state.runId,
      page: next.pages,
      requests: record.requests,
      scored: record.scored,
      failed: record.failed,
      mappedTypes,
    },
  });
  console.log(
    `Backfill run=${state.runId} page=${next.pages} requests=${record.requests} scored=${record.scored} failed=${record.failed} done=${next.done}`,
  );
  if (!next.done) {
    await backfillQueue.push({ body: { runId: state.runId, page: next.pages } });
  }
}

/**
 * Called hourly: restarts a run whose events stopped (D14). If the stalled page was already
 * recorded (the worker stopped between recording it and moving on), the run moves on from the
 * record instead of processing the page again.
 */
export async function resumeStaleBackfill(): Promise<void> {
  const state = await getBackfillState();
  if (!state || state.done || Date.now() - state.updatedAtMs < STALE_MS) return;
  const record = await getKey<PageRecord>(backfillPageKey(state.runId, state.pages));
  if (record) {
    const policy = await getPolicy();
    await advanceBackfill(state, state.pages, record, Object.keys(policy.mappings).length);
    console.log(`Backfill moved on from a recorded page run=${state.runId} page=${state.pages}`);
    return;
  }
  await backfillQueue.push({ body: { runId: state.runId, page: state.pages } });
  console.log(`Backfill resumed run=${state.runId} page=${state.pages}`);
}

export async function runBackfillPage(event: AsyncEvent<BackfillJob>): Promise<void> {
  const job = event.body;
  const state = await getBackfillState();
  const action = backfillJobAction(state, job);
  if (action !== 'run' || !state) {
    console.log(`Backfill job dropped run=${job.runId} page=${job.page ?? '-'} why=${action}`);
    return;
  }
  const pageIndex = typeof job.page === 'number' ? job.page : state.pages;
  const policy = await getPolicy();
  const typeFieldId = await getRequestTypeFieldId();
  if (!typeFieldId) throw new Error('The JSM request type field was not found');

  const page = await searchOpenRequests(
    state.projectIds,
    typeFieldId,
    state.nextPageToken,
    BACKFILL_PAGE,
  );
  let scored = 0;
  let failed = 0;
  for (const issue of page.issues) {
    try {
      const outcome = await assessRequest(policy, {
        issueId: issue.issueId,
        issueKey: issue.issueKey,
        source: state.reason === 'install' ? 'backfill' : 'mapping',
        reporterAtCreation: null,
        typeChanged: false,
        removedTypeIds: state.typeIds,
        knownTypeId: issue.requestTypeId,
      });
      if (outcome === 'scored') scored += 1;
    } catch (error) {
      failed += 1;
      console.warn(`Backfill could not assess issue=${issue.issueId}: ${describeError(error)}`);
    }
  }

  // D30: only the first copy of this job to record the page moves the run on. A duplicate
  // delivery processed the same requests (assessing is idempotent) and stops here.
  const record: PageRecord = {
    nextPageToken: page.nextPageToken,
    requests: page.issues.length,
    scored,
    failed,
  };
  if (!(await setIfAbsent(backfillPageKey(state.runId, pageIndex), record, PAGE_RECORD_TTL_DAYS))) {
    console.log(`Backfill page already recorded run=${state.runId} page=${pageIndex}; duplicate`);
    return;
  }
  await advanceBackfill(state, pageIndex, record, Object.keys(policy.mappings).length);
}

// ---------- the hourly sweep (D25, finding 4) ----------

const SWEEP_DAYS = 7;
const SWEEP_PAGES = 3;
const SWEEP_RECONCILE_DAYS = 14;
const SWEEP_RECONCILE_LIMIT = 200;
const SWEEP_BUDGET_MS = 10 * 60 * 1000;

/** The hourly scheduled trigger only queues the sweep, which then has 15 minutes to run. */
export async function enqueueSweep(): Promise<void> {
  const { jobId } = await sweepQueue.push({ body: { reason: 'hourly' } });
  console.log(`Sweep queued, job ${jobId}`);
}

/**
 * 1. Assess open requests from the last 7 days in covered spaces that have no classification
 *    (a lost or failed trigger job, finding 4).
 * 2. Assess mapped requests that have no check, whatever their status (audit B, F4).
 * 3. Reconcile checks with a waiting factor or a recent change: expiry, repairs and closing
 *    finished confirmation requests (D25, D26).
 * 4. Re-check confirmation reporters (finding 2) and look for bypasses (D43).
 * 5. Resume a stalled backfill, and a stalled directory import (D40).
 *
 * The SQL lists are paged oldest first with a cursor in KVS (audit B, F5): each sweep goes on
 * from where the last one stopped, so no row is starved by a fixed limit.
 */
export async function runSweep(event: AsyncEvent<SweepJob>): Promise<void> {
  const started = Date.now();
  const overBudget = () => Date.now() - started > SWEEP_BUDGET_MS;
  const policy = await getPolicy();
  const projects = coveredProjectIds(policy);
  // Short parts that run even when the sweep is out of time, as they always have.
  const always = () => false;

  // New, missed and changed requests, one project at a time.
  const open: OpenCounts = { unclassified: 0, assessed: 0, retyped: 0, reporters: 0 };
  if (projects.length > 0) {
    await part('open_requests', overBudget, () =>
      checkOpenRequests(policy, projects, overBudget, open),
    );
  }
  const unchecked =
    projects.length > 0
      ? await part('unchecked', overBudget, () => assessUnchecked(policy, overBudget))
      : null;

  // D64: end a lockdown whose time is up before the reconcile pass, then read it once for the
  // pass. The signal and floor a lockdown gave stay: risk only goes up.
  const lockdown =
    (await part('lockdown', always, async () => {
      await endExpiredLockdown(Date.now());
      return lockdownOn(Date.now());
    })) === true;
  let reconciled = 0;
  let changed = 0;
  await part('reconcile', overBudget, async () => {
    const toReconcile = await listChecksToReconcile(
      Date.now() - SWEEP_RECONCILE_DAYS * 24 * 60 * 60 * 1000,
      await readCursor('reconcile'),
      SWEEP_RECONCILE_LIMIT,
    );
    for (const row of toReconcile) {
      if (overBudget()) break;
      const result = await reconcileQuietly(row.id, { closeConfirmations: true, policy, lockdown });
      reconciled += 1;
      if (result?.changed) changed += 1;
    }
    await saveCursor('reconcile', toReconcile, reconciled, SWEEP_RECONCILE_LIMIT, (r) => ({
      atMs: r.createdAtMs,
      id: r.id,
    }));
  });

  // D86: before the bypass part, which reads what an override excuses.
  const overrides = await part('overrides', overBudget, () => sweepOverrides(overBudget));

  // D64 (amendment 8): open checks the radar's own raise left for the sweep.
  const raised = lockdown
    ? await part(
        'lockdown_raise',
        overBudget,
        async () => (await raiseOpenChecks(policy, overBudget)).handled,
      )
    : null;

  // Step 6: denied checks whose impersonation response never finished (D56).
  const impersonation = await part('impersonation', overBudget, () =>
    repairImpersonations(Date.now()),
  );
  const tampered = await part('confirmation_reporters', overBudget, () =>
    recheckConfirmationReporters(overBudget),
  );
  const bypassed = await part('bypasses', overBudget, async () =>
    detectBypasses(policy, overBudget, await readBypassCutover(started)),
  );
  await part('backfill', always, resumeStaleBackfill);
  await part('directory', always, async () => {
    await runAll([resumeStalledImport, completePendingRemoval]);
  });
  // Phase 3 (D61, D67): the dashboard's rollup, and the once-a-day slot.
  const rollup: RollupResult | null = await part('metrics', overBudget, () =>
    runRollup(policy, Date.now(), overBudget),
  );
  // Phase 3.1 (D67 amended): the once-a-day slot's other two jobs, each with its own mark, so a
  // backlog in one never holds back the others. Reporting first: it is the one with a contract.
  const privacyRun: PrivacyRun | null = await part('privacy', overBudget, () =>
    runPrivacy(Date.now(), overBudget),
  );
  const retention: RetentionRun | null = await part('retention', overBudget, () =>
    runRetention(policy, Date.now(), overBudget),
  );
  console.log(
    `Sweep job=${event.jobId} unclassified=${open.unclassified} assessed=${open.assessed} retyped=${open.retyped} reporters=${open.reporters} unchecked=${unchecked ?? 0} reconciled=${reconciled} changed=${changed} overrides=${overrides ?? 0} tampered=${tampered ?? 0} bypassed=${bypassed ?? 0} impersonation=${impersonation ?? 0} lockdown=${lockdown} raised=${raised ?? 0} rollupDays=${rollup?.days ?? 0} rollupRows=${rollup?.rows ?? 0} daily=${rollup?.daily ?? false} dailyDone=${rollup?.dailyDone ?? false} privacy=${privacyRun?.state ?? '-'} reported=${privacyRun?.reported ?? 0} erased=${privacyRun?.erased ?? 0} retention=${retention?.state ?? '-'} purged=${retention?.counts.checks ?? 0} ms=${Date.now() - started}`,
  );
}

/**
 * Audit C8 (D83): one part of the sweep on its own try/catch, so a search that keeps failing can't
 * stop the others. The setup page shows when each part last ran and whether it failed. A part
 * skipped because the sweep is out of time keeps its old time.
 */
async function part<T>(
  name: SweepPart,
  overBudget: () => boolean,
  run: () => Promise<T>,
): Promise<T | null> {
  if (overBudget()) return null;
  const atMs = Date.now();
  let result: T | null = null;
  let failed = false;
  try {
    result = await run();
  } catch (error) {
    failed = true;
    console.warn(`Sweep part=${name} failed: ${describeError(error)}`);
  }
  try {
    await putSweepPart(name, { atMs, failed });
  } catch (error) {
    console.warn(`Sweep part=${name} time not saved: ${describeError(error)}`);
  }
  return result;
}

/** Runs every step even if one throws, then throws the first error so its part is marked failed. */
async function runAll(steps: readonly (() => Promise<unknown>)[]): Promise<void> {
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw errors[0];
}

interface OpenCounts {
  unclassified: number;
  assessed: number;
  retyped: number;
  reporters: number;
}

/**
 * The covered projects' open requests from the last week. Each project is searched on its own,
 * because Jira refuses a whole search that names a project it can't find (audit C8).
 */
async function checkOpenRequests(
  policy: Policy,
  projects: readonly string[],
  overBudget: () => boolean,
  counts: OpenCounts,
): Promise<void> {
  const typeFieldId = await getRequestTypeFieldId();
  if (!typeFieldId) throw new Error('The JSM request type field was not found');
  await runAll(
    projects.map((projectId) => async () => {
      let token: string | null = null;
      for (let p = 0; p < SWEEP_PAGES && !overBudget(); p += 1) {
        const page = await searchOpenRequests([projectId], typeFieldId, token, 100, SWEEP_DAYS);
        for (const issue of page.issues) {
          if (overBudget()) return;
          await checkOpenRequest(policy, issue, counts);
        }
        token = page.nextPageToken;
        if (!token) return;
      }
    }),
  );
}

/** One open request: classify it if nobody has, and catch a change whose event was lost. */
async function checkOpenRequest(
  policy: Policy,
  issue: OpenRequest,
  counts: OpenCounts,
): Promise<void> {
  try {
    const stored = await getClassification(issue.issueId);
    // Audit finding 2 and D82: a change to a sensitive type, from a harmless one or from another
    // sensitive one. A change away from a sensitive type keeps the gate anyway.
    const changedType =
      !!stored &&
      isMapped(policy, issue.requestTypeId) &&
      (!stored.mapped || stored.requestTypeId !== issue.requestTypeId);
    if (!stored) counts.unclassified += 1;
    if (changedType) counts.retyped += 1;
    if (!stored || changedType) {
      const outcome = await assessRequest(policy, {
        issueId: issue.issueId,
        issueKey: issue.issueKey,
        source: 'sweep',
        reporterAtCreation: null,
        typeChanged: changedType,
        removedTypeIds: [],
        knownTypeId: issue.requestTypeId,
      });
      if (!stored && outcome === 'scored') counts.assessed += 1;
    }
    if (!stored?.mapped || issue.reporterId === null) return;
    const check = await readReporterMark(issue.issueId);
    if (!check || (issue.reporterId !== check.subjectAccountId) === check.marked) return;
    counts.reporters += 1;
    await onRequestReporterChanged({
      issueId: issue.issueId,
      issueKey: issue.issueKey,
      changelogId: null,
      actorAccountId: null,
      reporterTo: null,
    });
  } catch (error) {
    console.warn(`Sweep could not check issue=${issue.issueId}: ${describeError(error)}`);
  }
}

const SWEEP_CONFIRMATION_LIMIT = 100;
const SWEEP_BYPASS_LIMIT = 200;
const SWEEP_UNCHECKED_LIMIT = 50;

/** Audit B, F5: where a list stopped. Unreadable means start from the oldest row. */
async function readCursor(name: SweepListName): Promise<SweepCursor | null> {
  try {
    return await getSweepCursor(name);
  } catch (error) {
    console.warn(`Sweep cursor unreadable list=${name}: ${describeError(error)}`);
    return null;
  }
}

/**
 * Moves the cursor past the rows handled. A short page that was handled in full means the list
 * was read to its end, so the next sweep starts again from the oldest row.
 */
async function saveCursor<T>(
  name: SweepListName,
  rows: readonly T[],
  handled: number,
  limit: number,
  key: (row: T) => SweepCursor,
): Promise<void> {
  try {
    if (handled >= rows.length && rows.length < limit) {
      await putSweepCursor(name, null);
    } else if (handled > 0) {
      const last = rows[Math.min(handled, rows.length) - 1];
      if (last) await putSweepCursor(name, key(last));
    }
  } catch (error) {
    console.warn(`Sweep cursor not saved list=${name}: ${describeError(error)}`);
  }
}

/**
 * Audit B, F4: a mapped request whose check was never created (scoring kept failing until the
 * queue gave up). The gate blocks it as "assessing", but nothing else would ever finish it, and
 * without a check D43 can't see it. Assessing it creates the check; a Done request then shows up
 * in D43 like any other.
 */
async function assessUnchecked(policy: Policy, overBudget: () => boolean): Promise<number> {
  const rows = await listMappedWithoutCheck(await readCursor('unchecked'), SWEEP_UNCHECKED_LIMIT);
  let handled = 0;
  let scored = 0;
  for (const row of rows) {
    if (overBudget()) break;
    handled += 1;
    try {
      const outcome = await assessRequest(policy, {
        issueId: row.issueId,
        issueKey: row.issueKey,
        source: 'sweep',
        reporterAtCreation: null,
        typeChanged: false,
        removedTypeIds: [],
      });
      if (outcome === 'scored') scored += 1;
    } catch (error) {
      console.warn(
        `Sweep could not create the check issue=${row.issueId}: ${describeError(error)}`,
      );
    }
  }
  await saveCursor('unchecked', rows, handled, SWEEP_UNCHECKED_LIMIT, (r) => ({
    atMs: r.classifiedAtMs,
    id: r.issueId,
  }));
  return scored;
}

/**
 * D43 cutover: the first sweep after the audit B deploy stores its start time, only if the key is
 * absent; later sweeps read it back. Denied and withdrawn checks count as bypassed only if their
 * request reached Done after it. Unreadable: null, and those checks wait for a later sweep.
 */
async function readBypassCutover(nowMs: number): Promise<number | null> {
  try {
    await setIfAbsent(BYPASS_CUTOVER_KEY, nowMs);
    const stored = await getKey<unknown>(BYPASS_CUTOVER_KEY);
    return typeof stored === 'number' && Number.isFinite(stored) ? stored : null;
  } catch (error) {
    console.warn(`Sweep could not read the bypass cutover: ${describeError(error)}`);
    return null;
  }
}

type WatchedCheck = Awaited<ReturnType<typeof listWatchedChecks>>[number];

/**
 * D43 (audit finding 3; audit B, F1, F5, F15): a watched check whose request is Done. No gate
 * saw the request get there, so it is recorded once, as gate.bypassed, and the panel and admin
 * page show it. Monitor mode letting it through is recorded once as gate.monitored instead, so
 * the check stops being watched. Nothing on the request changes.
 */
async function detectBypasses(
  policy: Policy,
  overBudget: () => boolean,
  cutoverAtMs: number | null,
): Promise<number> {
  const checks = await listWatchedChecks(await readCursor('watched'), SWEEP_BYPASS_LIMIT);
  let failed: unknown = null;
  let bypassed = 0;
  let handled = 0;
  for (let i = 0; i < checks.length && !overBudget(); i += DONE_SEARCH_BATCH) {
    const batch = checks.slice(i, i + DONE_SEARCH_BATCH);
    handled = i + batch.length;
    let done: Awaited<ReturnType<typeof searchDoneIssues>>;
    try {
      done = await searchDoneIssues(batch.map((c) => c.issueId));
    } catch (error) {
      console.warn(`Sweep could not search for done requests: ${describeError(error)}`);
      failed = error;
      continue;
    }
    for (const issue of done) {
      const check = batch.find((c) => c.issueId === issue.issueId);
      if (!check) continue;
      try {
        if (await judgeDoneRequest(policy, check, issue, cutoverAtMs)) bypassed += 1;
      } catch (error) {
        console.warn(`Sweep could not record a bypass check=${check.id}: ${describeError(error)}`);
      }
    }
  }
  await saveCursor('watched', checks, handled, SWEEP_BYPASS_LIMIT, (c) => ({
    atMs: c.createdAtMs,
    id: c.id,
  }));
  // The cursor has moved on, but the setup page must not say "none found" about requests it
  // couldn't look at (audit C10).
  if (failed !== null) throw failed instanceof Error ? failed : new Error('Search failed');
  return bypassed;
}

/** One watched check whose request is Done. True when a bypass was recorded. */
async function judgeDoneRequest(
  policy: Policy,
  listed: WatchedCheck,
  issue: Awaited<ReturnType<typeof searchDoneIssues>>[number],
  cutoverAtMs: number | null,
): Promise<boolean> {
  // F15: when the request entered its status, from its history. Unreadable: judge it next time.
  let histories: Awaited<ReturnType<typeof getChangeHistory>>['histories'];
  let enteredAt: number | null;
  try {
    histories = (await getChangeHistory(listed.issueKey)).histories;
    enteredAt = enteredStatusAtMs(histories, issue.statusId);
  } catch (error) {
    console.warn(`Sweep could not read the history check=${listed.id}: ${describeError(error)}`);
    return false;
  }
  // The gate-events consumer may still be writing the entry this transition caused.
  if (tooRecentToJudge(enteredAt, Date.now())) return false;
  // The status may have moved on since the list was read (verified, then resolved).
  const check = await getCheck(listed.id);
  if (!check) return false;
  // D89: an override let it through. Any check status, because the owner may have said no since.
  // Nothing is recorded here, so the sweep goes on watching and judges a later completion afresh.
  if (await completedByOverride(check.id, statusChanges(histories))) return false;
  const verdict = bypassVerdict({
    checkStatus: check.status,
    requestDone: true,
    requestStatusId: issue.statusId,
    monitoredTargetIds: monitoredTargets(
      await listGateTransitions(check.issueId, 'gate.would_block'),
      enteredAt,
    ),
    finishedPassed: await ledgerEventExists(finishedPassedEventId(check.id)),
    finishedCutoverAtMs: cutoverAtMs,
    enteredStatusAtMs: enteredAt,
  });
  const data = {
    issueKey: check.issueKey,
    checkStatus: check.status,
    statusId: issue.statusId,
    statusName: issue.statusName,
    mode: policy.mode,
  };
  if (verdict === 'monitored') {
    await writeLedger({
      eventId: monitoredEventId(check.id),
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'gate.monitored',
      actorAccountId: null,
      data,
    });
    return false;
  }
  if (verdict !== 'bypassed') return false;
  await writeLedger({
    eventId: bypassEventId(check.id),
    checkId: check.id,
    issueId: check.issueId,
    eventType: 'gate.bypassed',
    actorAccountId: null,
    data,
  });
  console.warn(`Bypass recorded check=${check.id} status=${issue.statusId ?? '-'}`);
  return true;
}

/**
 * D89: whether an override explains that this request is Done. Costs nothing on a check without a
 * used one. A failed read throws, so the request is judged by the next sweep.
 */
async function completedByOverride(
  checkId: string,
  changes: ReturnType<typeof statusChanges>,
): Promise<boolean> {
  let uses: Awaited<ReturnType<typeof listOverrideUses>>;
  try {
    uses = await listOverrideUses(checkId);
  } catch (error) {
    // Before v012 has run there are none.
    if (isMissingTable(error)) return false;
    throw error;
  }
  if (uses.length === 0) return false;
  const doneStatusIds = new Set<string>();
  for (const id of new Set(changes.map((c) => c.toStatusId))) {
    if (await isDoneStatusId(id)) doneStatusIds.add(id);
  }
  return overrideExcuses({ uses, changes, doneStatusIds });
}

/**
 * Audit finding 2: a confirmation request whose reporter was changed while the event was lost.
 * Each waiting factor's request is read again; a reporter who isn't the person it was raised
 * for is handled exactly as the event would have been (D21, D29), with no actor known.
 */
async function recheckConfirmationReporters(overBudget: () => boolean): Promise<number> {
  let tampered = 0;
  const factors = await listActiveConfirmationFactors(SWEEP_CONFIRMATION_LIMIT);
  for (const f of factors) {
    if (overBudget()) break;
    if (!f.confirmationIssueId || !f.confirmationIssueKey) continue;
    try {
      const { reporterId } = await getRequestInfo(f.confirmationIssueKey);
      if (reporterId && reporterId !== factorRecipient(f)) {
        await onConfirmationReporterChanged(f.confirmationIssueId, null, null, reporterId);
        tampered += 1;
      }
    } catch (error) {
      console.warn(`Sweep could not check the reporter factor=${f.id}: ${describeError(error)}`);
    }
  }
  return tampered;
}

// ---------- consumer: gate events (D6) ----------

/** A status name for the ledger, or null. A failed lookup never stops the entry (1.1.3). */
async function statusNameOrNull(statusId: string | undefined): Promise<string | null> {
  if (!statusId || !/^\d+$/.test(statusId)) return null;
  try {
    return await getStatusName(statusId);
  } catch (error) {
    console.warn(`Status name lookup failed status=${statusId}: ${describeError(error)}`);
    return null;
  }
}

/**
 * Writes the ledger entry for a blocked or would-be-blocked transition, for Cancel passing a
 * denied or withdrawn check (audit B, F1), or for any other pass on a sensitive request (D81). The validator only gets
 * status ids, so the names are looked up here, off the gate's path (1.1.3). The ids stay in
 * `transition`; the names are added when found.
 */
export async function runGateEvent(event: AsyncEvent<GateEvent>): Promise<void> {
  const e = event.body;
  const [fromId, toId] = e.transition.split('->');
  const [fromStatus, toStatus] = await Promise.all([
    statusNameOrNull(fromId),
    statusNameOrNull(toId),
  ]);
  // F1: one finished-pass entry per check; D43 only needs to know that Cancel passed it.
  const finished = e.decision === 'finished_passed' && e.checkId;
  await writeLedger({
    eventId: finished ? finishedPassedEventId(e.checkId as string) : `gate:${e.eventId}`,
    checkId: e.checkId,
    issueId: e.issueId,
    eventType:
      e.decision === 'finished_passed'
        ? 'gate.finished_passed'
        : e.decision === 'passed'
          ? 'gate.passed'
          : e.decision === 'blocked'
            ? 'gate.blocked'
            : 'gate.would_block',
    actorAccountId: e.actorAccountId,
    data: {
      gate: e.gate,
      reason: e.reason,
      path: e.path,
      transition: e.transition,
      ...(fromStatus ? { fromStatus } : {}),
      ...(toStatus ? { toStatus } : {}),
      issueKey: e.issueKey,
      ...(typeof e.atMs === 'number' ? { gateAtMs: e.atMs } : {}),
    },
  });
  await recordOverrideUse(e);
  await noteGateSeen(e);
}

/**
 * Audit C10 (D83): when the verified gate last asked about this request type, for the setup page.
 * Only the verified gate: Cancel being guarded says nothing about Resolve. A failure costs only
 * the time shown.
 */
async function noteGateSeen(e: GateEvent): Promise<void> {
  if (e.gate !== 'verified') return;
  try {
    const typeId = (await getClassification(e.issueId))?.requestTypeId;
    if (typeId) await putGateSeen(typeId, e.atMs ?? Date.now());
  } catch (error) {
    console.warn(`Gate time not saved issue=${e.issueId}: ${describeError(error)}`);
  }
}
