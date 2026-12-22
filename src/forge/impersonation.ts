// The impersonation response (step 6, D56): once per denied check, as the app, and the agent's
// Report impersonation and "Number the caller gave" that feed it. Every step is idempotent by its
// ledger id; a failed step is retried by the hourly sweep, up to 3 tries per check. Logs carry
// check ids, step names and HTTP status only: never a name, a number or the reason an agent gave.
import { randomUUID } from 'crypto';
import type { AsyncEvent } from '@forge/events';
import {
  CALLER_NUMBER_TEXT,
  canReport,
  doneOutcomes,
  IMPERSONATION_LABEL,
  IMPERSONATION_MAX_TRIES,
  impersonationIds,
  MAX_CALLER_NUMBERS,
  noteText,
  planRun,
  readResponse,
  REPORTED_TEXT,
  requiredResolved,
  secLabel,
  securityDescription,
  securitySummary,
  stepEventType,
  type RecordedResponse,
  type SecurityResult,
  type StepName,
  type StepOutcome,
} from '../core/impersonation';
import { UPGRADE_PENDING_ACTION_TEXT } from '../core/panelView';
import { hashPhone, normalisePhone } from '../core/phone';
import { contactMismatchSignal, numberImpersonationSignal, totalScore } from '../core/risk';
import {
  deniedByTypes,
  isDenialEvent,
  REPORT_TYPE,
  TIER_LABELS,
  type DeniedBy,
} from '../core/types';
import {
  fail,
  httpStatusOf,
  NO_WORK_PERMISSION,
  PANEL_ORIGIN,
  raiseAndLedger,
  viaData,
  withReconcile,
  type ActionOrigin,
} from './actions';
import type { ActionResponse } from './contracts';
import {
  addInternalComment,
  addIssueLabel,
  canTransitionIssue,
  getHighestPriorityId,
  getIssueStatus,
  linkRelates,
  setIssuePriority,
} from './jira';
import {
  deleteReportReason,
  getReportReason,
  getSecurityKey,
  impersonationCutover,
  putReportReason,
  releaseLease,
  takeLease,
} from './kvs/impersonation';
import { getPolicy } from './kvs/store';
import { impersonationQueue, type ImpersonationJob } from './queues';
import { isMigrationPending } from './schema';
import { enqueueRadar } from './radar';
import { ensureSecurityRequest } from './securityRequest';
import { getPhoneKeys, MissingCodeKeyError, MISSING_KEY_MESSAGE } from './secrets';
import {
  countCallerNumbers,
  countDeniedElsewhere,
  hasCallerNumber,
  insertCallerNumber,
} from './sql/callerNumbers';
import { describeError, isDuplicateKey } from './sql/db';
import { getPhoneOnFile } from './sql/directory';
import { listLedgerForCheck, storedActor, writeLedger } from './sql/ledger';
import { CALLER_NUMBERS_MIGRATION } from './sql/migrations';
import {
  denyCheck,
  getCheck,
  getCheckByIssue,
  insertFactor,
  listFactors,
  listImpersonationRepairs,
  listSignals,
  type Check,
  type Factor,
} from './sql/records';

// ---------- enqueue ----------

/**
 * Queues the response for a check that was just denied. Fire and forget: a failure is logged
 * and never fails the denial; the hourly sweep enqueues any denied check without a done entry.
 */
export async function enqueueImpersonation(checkId: string): Promise<void> {
  try {
    await impersonationCutover(Date.now());
    await impersonationQueue.push({ body: { checkId } });
  } catch (error) {
    console.warn(`Impersonation response not queued check=${checkId}: ${describeError(error)}`);
  }
}

/** The sweep's repair: denied checks since the cutover with no done entry and tries left. */
export async function repairImpersonations(nowMs: number, limit = 20): Promise<number> {
  const cutover = await impersonationCutover(nowMs);
  const ids = await listImpersonationRepairs(cutover, IMPERSONATION_MAX_TRIES, limit);
  for (const id of ids) await enqueueImpersonation(id);
  return ids.length;
}

// ---------- the consumer ----------

interface RunContext {
  check: Check;
  attempt: number;
  last: boolean;
  recorded: RecordedResponse;
  kind: DeniedBy;
  lockedBefore: boolean;
  denial: { seq: number | null; atMs: number };
  /** Set when a security request was created but its ledger entry wasn't written. */
  keepLease: boolean;
}

async function recordStep(
  ctx: RunContext,
  step: StepName,
  outcome: StepOutcome,
  extra: Record<string, string> = {},
): Promise<void> {
  await writeLedger({
    eventId: impersonationIds.step(ctx.check.id, step),
    checkId: ctx.check.id,
    issueId: ctx.check.issueId,
    eventType: stepEventType(step),
    actorAccountId: null,
    data: { step, outcome, ...extra },
  });
  ctx.recorded.steps.set(step, { outcome, key: extra.key ?? null });
}

async function recordFailure(ctx: RunContext, step: StepName, error: unknown): Promise<void> {
  const status = httpStatusOf(error);
  console.warn(
    `Impersonation step failed check=${ctx.check.id} step=${step} try=${ctx.attempt} status=${status ?? '-'}`,
  );
  try {
    await writeLedger({
      eventId: impersonationIds.failed(ctx.check.id, step, ctx.attempt),
      checkId: ctx.check.id,
      issueId: ctx.check.issueId,
      eventType: 'impersonation.step_failed',
      actorAccountId: null,
      data: { step, try: ctx.attempt, status },
    });
  } catch (e) {
    console.warn(`Impersonation failure not ledgered check=${ctx.check.id}: ${describeError(e)}`);
  }
}

/** Runs one step unless it is recorded; a thrown error is recorded as a failure, not rethrown. */
async function runStep(ctx: RunContext, step: StepName, run: () => Promise<void>): Promise<void> {
  if (ctx.recorded.steps.has(step)) return;
  try {
    await run();
  } catch (error) {
    await recordFailure(ctx, step, error);
  }
}

async function flagStep(ctx: RunContext): Promise<void> {
  await addIssueLabel(ctx.check.issueKey, IMPERSONATION_LABEL);
  await recordStep(ctx, 'flag', 'done');
}

/** Decision 2: best effort. Not editable here is not_available, not a failure. */
async function priorityStep(ctx: RunContext): Promise<void> {
  const highest = await getHighestPriorityId(ctx.check.issueKey);
  if (!highest) {
    await recordStep(ctx, 'priority', 'not_available');
    return;
  }
  await setIssuePriority(ctx.check.issueKey, highest);
  await recordStep(ctx, 'priority', 'done');
}

/**
 * Exactly once (amendment A): the key kept in KVS first, then a search for the request's label
 * (a retry after a lost KVS write), and only then a create. The key goes to KVS right after the
 * create returns, before the ledger entry; if the entry can't be written, the lease is kept so a
 * queue retry can't race the search index. With no destination and no KVS key, the step is
 * not_configured without a search, so a failing search can't hold the note back to the last try.
 */
async function securityStep(ctx: RunContext): Promise<void> {
  const stored = await getSecurityKey(ctx.check.id);
  if (stored) {
    await recordStep(ctx, 'security', 'done', { key: stored });
    return;
  }
  const destination = (await getPolicy()).securityDestination;
  if (!destination) {
    await recordStep(ctx, 'security', 'not_configured');
    return;
  }
  const result = await ensureSecurityRequest({
    ref: ctx.check.id,
    label: secLabel(ctx.check.id),
    destination,
    summary: securitySummary(ctx.check.issueKey),
    description: securityDescription({
      issueKey: ctx.check.issueKey,
      kind: ctx.kind,
      tierLabel: TIER_LABELS[ctx.check.tier],
      atMs: ctx.denial.atMs,
      ledgerSeq: ctx.denial.seq,
    }),
    onCreated: () => {
      ctx.keepLease = true;
    },
  });
  await recordStep(ctx, 'security', 'done', { key: result.key });
  ctx.keepLease = false;
  if (result.created) console.log(`Impersonation security request created check=${ctx.check.id}`);
}

function securityResult(ctx: RunContext): SecurityResult | null {
  const got = ctx.recorded.steps.get('security');
  if (got?.outcome === 'done' && got.key) return { outcome: 'done', key: got.key };
  if (got?.outcome === 'not_configured') return { outcome: 'not_configured' };
  // Not resolved: the note waits for the next try, except on the last, where it says so.
  return ctx.last ? { outcome: 'failed' } : null;
}

async function noteStep(ctx: RunContext): Promise<void> {
  let security = securityResult(ctx);
  if (!security) return;
  // A request created on an earlier try whose ledger entry was never written is still named.
  if (security.outcome === 'failed') {
    const key = await getSecurityKey(ctx.check.id);
    if (key) security = { outcome: 'done', key };
  }
  const reason = ctx.kind === 'report' ? await getReportReason(ctx.check.id) : null;
  await addInternalComment(
    ctx.check.issueKey,
    noteText({ kind: ctx.kind, security, reason, lockedBefore: ctx.lockedBefore }),
  );
  await recordStep(ctx, 'note', 'done');
  if (ctx.kind === 'report') await deleteReportReason(ctx.check.id);
}

/** Best effort: tried once, after the security request exists; never retried. */
async function linkStep(ctx: RunContext): Promise<void> {
  const security = ctx.recorded.steps.get('security');
  if (!security) return;
  if (security.outcome !== 'done' || !security.key) {
    await recordStep(ctx, 'link', 'not_available');
    return;
  }
  try {
    await linkRelates(ctx.check.issueKey, security.key);
    await recordStep(ctx, 'link', 'done');
  } catch (error) {
    console.warn(
      `Impersonation link failed check=${ctx.check.id} status=${httpStatusOf(error) ?? '-'}`,
    );
    await recordStep(ctx, 'link', 'failed');
  }
}

async function numbersRemembered(checkId: string): Promise<number | null> {
  try {
    if (await isMigrationPending(CALLER_NUMBERS_MIGRATION)) return 0;
    return await countCallerNumbers(checkId);
  } catch (error) {
    console.warn(`Caller numbers unreadable check=${checkId}: ${describeError(error)}`);
    return null;
  }
}

async function runResponse(
  checkId: string,
): Promise<'not_found' | 'not_denied' | 'busy' | 'finished' | 'gave_up' | 'ran'> {
  const check = await getCheck(checkId);
  if (!check) return 'not_found';
  // Decision 7: withdrawn and locked checks never get a response; only a denied one.
  if (check.status !== 'denied') return 'not_denied';
  const now = Date.now();
  if (!(await takeLease(checkId, now))) return 'busy';
  const ctx: Partial<RunContext> & { keepLease: boolean } = { keepLease: false };
  try {
    const rows = await listLedgerForCheck(checkId, 500);
    const recorded = readResponse(checkId, rows);
    const plan = planRun(recorded);
    if (plan.kind === 'finished') return 'finished';
    if (plan.kind === 'gave_up') {
      console.warn(`Impersonation response gave up check=${checkId} tries=${plan.tries}`);
      return 'gave_up';
    }
    const factors = await listFactors(checkId);
    const denial = rows.find((r) => isDenialEvent(r.eventType));
    const reported = rows.find((r) => r.eventType === 'impersonation.reported');
    Object.assign(ctx, {
      check,
      attempt: plan.attempt,
      last: plan.last,
      recorded,
      kind: deniedByTypes(factors.filter((f) => f.status === 'denied').map((f) => f.type)),
      lockedBefore: reported?.data.previousStatus === 'locked',
      denial: { seq: denial?.seq ?? null, atMs: denial?.createdAtMs ?? check.updatedAtMs },
    });
    const run = ctx as RunContext;
    await writeLedger({
      eventId: impersonationIds.started(checkId, plan.attempt),
      checkId,
      issueId: check.issueId,
      eventType: 'impersonation.started',
      actorAccountId: null,
      data: { try: plan.attempt },
    });
    await runStep(run, 'flag', () => flagStep(run));
    await runStep(run, 'priority', () => priorityStep(run));
    await runStep(run, 'security', () => securityStep(run));
    await runStep(run, 'note', () => noteStep(run));
    if (!run.recorded.steps.has('link')) await linkStep(run);

    if (requiredResolved(run.recorded.steps) || run.last) {
      await writeLedger({
        eventId: impersonationIds.done(checkId),
        checkId,
        issueId: check.issueId,
        eventType: 'impersonation.done',
        actorAccountId: null,
        data: {
          try: plan.attempt,
          outcomes: doneOutcomes(run.recorded.steps, await numbersRemembered(checkId)),
        },
      });
    }
    return 'ran';
  } finally {
    if (!ctx.keepLease) await releaseLease(checkId, now);
  }
}

/** The queue consumer. It never asks the queue to retry: the sweep repairs a run that stopped. */
export async function runImpersonationJob(event: AsyncEvent<ImpersonationJob>): Promise<void> {
  const checkId = typeof event.body?.checkId === 'string' ? event.body.checkId : null;
  if (!checkId) return;
  try {
    const result = await runResponse(checkId);
    console.log(`Impersonation response check=${checkId} result=${result}`);
    // D63: a denial is what R4 counts. Once per run that did the work; the radar is idempotent.
    if (result === 'ran') await enqueueRadar('denied', checkId);
  } catch (error) {
    console.warn(`Impersonation response stopped check=${checkId}: ${describeError(error)}`);
  }
}

// ---------- Report impersonation (section 2) ----------

async function requestDone(issueKey: string): Promise<boolean> {
  try {
    return (await getIssueStatus(issueKey)).done;
  } catch (error) {
    // Only adds risk: an unreadable status lets the report go ahead.
    console.warn(
      `Request status unreadable for a report issue=${issueKey}: ${describeError(error)}`,
    );
    return false;
  }
}

/**
 * An agent reports the request as a possible impersonation (decisions 3 and 4). Anyone who can
 * work the request may: it only adds risk. A finished factor of type agent_report, denied, is
 * written first (its slot makes a second report a duplicate), then the check is denied at
 * Critical, then the ledger, which keeps the reason's length, never its text. The reason waits in
 * KVS for the internal note. The Rovo action will call this same function.
 */
export async function reportImpersonation(
  issue: { id: string; key: string },
  actorId: string | null,
  reason: unknown,
  origin: ActionOrigin = PANEL_ORIGIN,
): Promise<ActionResponse> {
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail('This request has no Countersign check.');
  const verdict = canReport({
    requestDone: await requestDone(issue.key),
    checkStatus: check.status,
    reason,
  });
  if (!verdict.ok) return fail(verdict.message);
  if (!(await origin.canWork(issue.key))) return fail(NO_WORK_PERMISSION);
  return withReconcile(check, actorId, async () => {
    const now = Date.now();
    const factor: Factor = {
      id: randomUUID(),
      checkId: check.id,
      type: REPORT_TYPE,
      status: 'denied',
      subjectAccountId: check.subjectAccountId ?? '',
      confirmationIssueId: null,
      confirmationIssueKey: null,
      codeHash: null,
      codeExpiresAtMs: null,
      codesIssued: 0,
      attempts: 0,
      sentByAccountId: actorId,
      expiresAtMs: null,
      createdAtMs: now,
      updatedAtMs: now,
      finishedAtMs: now,
      approverAccountId: null,
      slot: 1,
    };
    try {
      await insertFactor(factor);
    } catch (error) {
      if (isDuplicateKey(error))
        return fail('This request is already reported as a possible impersonation.');
      throw error;
    }
    const score = Math.max(totalScore(await listSignals(check.id)), check.score);
    await denyCheck(check.id, score, now);
    await putReportReason(check.id, verdict.reason);
    await writeLedger({
      eventId: impersonationIds.reported(check.id),
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'impersonation.reported',
      actorAccountId: actorId,
      data: {
        factorId: factor.id,
        type: REPORT_TYPE,
        reasonLength: verdict.reason.length,
        previousStatus: check.status,
        previousTier: check.tier,
        tier: 'critical',
        ...viaData(origin),
      },
    });
    console.warn(`Impersonation reported check=${check.id} via=${origin.via}`);
    await enqueueImpersonation(check.id);
    return { ok: true, tone: 'error', message: REPORTED_TEXT };
  });
}

// ---------- the number the caller gave (section 4) ----------

/**
 * Records the number a caller gave, as hashPhone under the directory's hash key (D37), so it
 * compares with the number on file and across checks. The number is never stored, logged or
 * ledgered. Then the two signals, raised and ledgered once each (signals only rise).
 */
export async function recordCallerNumber(
  issue: { id: string; key: string },
  actorId: string | null,
  input: unknown,
): Promise<ActionResponse> {
  if (await isMigrationPending(CALLER_NUMBERS_MIGRATION)) {
    console.warn(`Caller number refused: database upgrade pending: ${CALLER_NUMBERS_MIGRATION}`);
    return { error: UPGRADE_PENDING_ACTION_TEXT };
  }
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail('This request has no Countersign check.');
  if (check.status !== 'open') return fail(CALLER_NUMBER_TEXT.notOpen);
  if (!(await canTransitionIssue(issue.key))) {
    return fail('You need permission to work on this request to do that.');
  }
  const parsed = normalisePhone(typeof input === 'string' ? input : '');
  if (!parsed.ok) return fail(parsed.reason);
  let hashKey: Buffer;
  try {
    hashKey = getPhoneKeys().hash;
  } catch (error) {
    if (error instanceof MissingCodeKeyError) return fail(MISSING_KEY_MESSAGE);
    throw error;
  }
  const numberHash = hashPhone(hashKey, parsed.e164);
  return withReconcile(check, actorId, async () => {
    if (await hasCallerNumber(check.id, numberHash)) {
      return { ok: true, tone: 'information', message: CALLER_NUMBER_TEXT.duplicate };
    }
    if ((await countCallerNumbers(check.id)) >= MAX_CALLER_NUMBERS) {
      return fail(CALLER_NUMBER_TEXT.cap);
    }
    const now = Date.now();
    await insertCallerNumber({
      id: randomUUID(),
      checkId: check.id,
      numberHash,
      recordedByRef: await storedActor(actorId),
      createdAtMs: now,
    });
    await writeLedger({
      eventId: impersonationIds.callerNumber(check.id, now),
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'caller_number.recorded',
      actorAccountId: actorId,
      data: {},
    });
    console.log(`Caller number recorded check=${check.id}`);
    const subject = check.subjectAccountId;
    const onFile = subject ? await getPhoneOnFile(subject) : null;
    for (const signal of [
      contactMismatchSignal(numberHash, onFile?.phoneHash ?? null),
      numberImpersonationSignal(await countDeniedElsewhere(numberHash, check.id)),
    ]) {
      if (signal) await raiseAndLedger(check, signal, actorId, now);
    }
    // D63 (Q2): R2 counts numbers callers gave, so a new one runs the radar.
    await enqueueRadar('caller_number', check.id);
    return { ok: true, tone: 'success', message: CALLER_NUMBER_TEXT.saved };
  });
}
