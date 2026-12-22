// Applies src/core/reconcile.ts to one check (D25). Every write is idempotent or conditional,
// so concurrent runs (an action's own run, a polling panel, the hourly sweep) converge.
import type { Policy } from '../core/policy';
import { responseWindowMs } from '../core/policy';
import {
  confirmationsToClose,
  missingLedger,
  planState,
  type FinishReason,
  type ReconcileCheck,
  type ReconcileFactor,
} from '../core/reconcile';
import { isActiveFactor, isApprovalType, type Signal } from '../core/types';
import { closeConfirmationRequest } from './jira';
import { getPolicy } from './kvs/store';
import { lockdownOn } from './lockdown';
import { voidOverrides } from './overrideEnd';
import { describeError } from './sql/db';
import { getDirectoryEntry } from './sql/directory';
import { listRecordedForCheck, writeLedger } from './sql/ledger';
import {
  claimConfirmationClose,
  finishFactor,
  getCheck,
  insertSignal,
  listFactors,
  raiseSignal,
  listSignals,
  setCheckScore,
  setCheckStatus,
  setCheckStatusAtTier,
  type Check,
  type Factor,
} from './sql/records';

export interface ReconcileOptions {
  /** The person whose action led to this run; derived ledger entries carry them. */
  actorAccountId?: string | null;
  /**
   * Close every finished confirmation request still open in Jira (actions and the sweep). A run
   * that finishes a factor itself (expiry, for example on a panel load) always closes that
   * factor's request at once, whatever this says (1.1.2).
   */
  closeConfirmations?: boolean;
  policy?: Policy;
  preloaded?: { check: Check; factors: Factor[]; signals: Signal[] };
  /** D64: whether a lockdown runs; read from KVS for an open check when not given. */
  lockdown?: boolean;
}

export interface ReconcileResult {
  check: Check;
  factors: Factor[];
  signals: Signal[];
  /** True when a state change or a ledger entry was written. */
  changed: boolean;
}

export function toReconcileCheck(c: Check): ReconcileCheck {
  return {
    id: c.id,
    status: c.status,
    score: c.score,
    tier: c.tier,
    tierFloor: c.tierFloor,
    category: c.category,
    createdAtMs: c.createdAtMs,
    updatedAtMs: c.updatedAtMs,
    cantSignInAtMs: c.cantSignInAtMs,
  };
}

export function toReconcileFactor(f: Factor): ReconcileFactor {
  return {
    id: f.id,
    type: f.type,
    status: f.status,
    createdAtMs: f.createdAtMs,
    updatedAtMs: f.updatedAtMs,
    finishedAtMs: f.finishedAtMs,
    expiresAtMs: f.expiresAtMs,
    codeExpiresAtMs: f.codeExpiresAtMs,
    codesIssued: f.codesIssued,
    attempts: f.attempts,
    confirmationIssueKey: f.confirmationIssueKey,
    approverAccountId: f.approverAccountId,
  };
}

/**
 * Q3: the subject's manager on file, read only while an approval waits. Undefined when nothing
 * waits or the read fails, so a failed read never voids an approval.
 */
async function managerOnFile(
  check: Check,
  factors: readonly Factor[],
): Promise<string | null | undefined> {
  const waiting = factors.some((f) => isApprovalType(f.type) && isActiveFactor(f.status));
  if (!waiting || !check.subjectAccountId) return undefined;
  try {
    return (await getDirectoryEntry(check.subjectAccountId))?.managerAccountId ?? null;
  } catch (error) {
    console.warn(
      `Reconcile: manager on file unreadable check=${check.id}: ${describeError(error)}`,
    );
    return undefined;
  }
}

export async function reconcileCheck(
  checkId: string,
  options: ReconcileOptions = {},
): Promise<ReconcileResult | null> {
  const now = Date.now();
  let check = options.preloaded?.check ?? (await getCheck(checkId));
  if (!check) return null;
  let [factors, signals] = options.preloaded
    ? [options.preloaded.factors, options.preloaded.signals]
    : await Promise.all([listFactors(check.id), listSignals(check.id)]);
  const policy = options.policy ?? (await getPolicy());
  const actor = options.actorAccountId ?? null;

  const effects = planState({
    check: toReconcileCheck(check),
    factors: factors.map(toReconcileFactor),
    signals,
    nowMs: now,
    responseWindowMs: responseWindowMs(policy),
    managerOnFile: await managerOnFile(check, factors),
    lockdown: options.lockdown ?? (check.status === 'open' && (await lockdownOn(now))),
  });
  const reasons = new Map<string, FinishReason>();
  for (const e of effects) {
    switch (e.kind) {
      case 'finish_factor':
        if (await finishFactor(e.factorId, [e.from], e.to, now)) reasons.set(e.factorId, e.reason);
        break;
      case 'add_signal':
        await insertSignal(check.id, e.signal, now);
        break;
      case 'raise_signal':
        await raiseSignal(check.id, e.signal, now);
        break;
      case 'set_score':
        await setCheckScore(check.id, e.score, e.tier, e.tierFloor, now);
        break;
      case 'set_status':
        if (e.to === 'verified') {
          await setCheckStatusAtTier(check.id, e.from, e.to, e.tier, now);
        } else {
          await setCheckStatus(check.id, [e.from], e.to, now);
        }
        break;
    }
  }
  if (effects.length > 0) {
    const fresh = await getCheck(check.id);
    if (!fresh) return null;
    check = fresh;
    [factors, signals] = await Promise.all([listFactors(check.id), listSignals(check.id)]);
    console.log(
      `Reconciled check=${check.id} effects=${effects.map((e) => e.kind).join(',')} status=${check.status}`,
    );
  }

  // D88: an override is only for an open check. The gate reads the status first, so this is the
  // record, not the control.
  if (check.status !== 'open') await voidOverrides(check, 'check_closed', actor);

  const recorded = await listRecordedForCheck(check.id);
  const missing = missingLedger({
    check: toReconcileCheck(check),
    factors: factors.map(toReconcileFactor),
    signals,
    recorded,
    nowMs: now,
    finishReasons: reasons,
  });
  for (const m of missing) {
    await writeLedger({
      eventId: m.eventId,
      checkId: check.id,
      issueId: check.issueId,
      eventType: m.eventType,
      actorAccountId: m.repair ? null : actor,
      data: m.data,
    });
  }

  // A factor this run finished is closed now, the same as every other way a factor finishes;
  // otherwise an owner check that expired on a panel load waited for the hourly sweep (1.1.2).
  if (options.closeConfirmations || reasons.size > 0) {
    const written = missing.map((m) => ({
      eventId: m.eventId,
      eventType: m.eventType,
      data: m.data,
    }));
    const toClose = confirmationsToClose(check.id, factors.map(toReconcileFactor), [
      ...recorded,
      ...written,
    ]).filter((c) => options.closeConfirmations || reasons.has(c.factorId));
    for (const c of toClose) {
      await closeOne(check, c, actor);
    }
  }
  return { check, factors, signals, changed: effects.length > 0 || missing.length > 0 };
}

/** How long a close claim holds before another worker may take it over. */
export const CLOSE_CLAIM_STALE_MS = 10 * 60 * 1000;

/**
 * Closes one confirmation request and records the outcome either way, so it is tried once.
 * Only the worker that claims the close transitions it; a concurrent one returns quietly.
 */
export async function closeOne(
  check: Pick<Check, 'id' | 'issueId'>,
  c: { factorId: string; issueKey: string; outcome: 'passed' | 'other' },
  actor: string | null,
): Promise<void> {
  try {
    if (!(await claimConfirmationClose(c.factorId, Date.now(), CLOSE_CLAIM_STALE_MS))) {
      console.log(`Confirmation close already claimed check=${check.id} factor=${c.factorId}`);
      return;
    }
  } catch (error) {
    // Before migration v003_2 has run the column is missing: close as before, unclaimed.
    console.warn(`Close claim unavailable check=${check.id}: ${describeError(error)}`);
  }
  let ok = false;
  let status: number | null = null;
  let reason: string | null = null;
  try {
    const result = await closeConfirmationRequest(c.issueKey, c.outcome);
    ok = result.ok;
    if (!result.ok) {
      status = result.status;
      reason = result.reason;
    }
  } catch (error) {
    reason = 'error';
    console.warn(`Closing confirmation request failed check=${check.id}: ${describeError(error)}`);
  }
  await writeLedger({
    eventId: ok ? `confirmation.closed:${c.factorId}` : `confirmation.close_failed:${c.factorId}`,
    checkId: check.id,
    issueId: check.issueId,
    eventType: ok ? 'confirmation.closed' : 'confirmation.close_failed',
    actorAccountId: actor,
    data: ok
      ? { factorId: c.factorId, confirmationIssueKey: c.issueKey }
      : { factorId: c.factorId, confirmationIssueKey: c.issueKey, reason, status },
  });
}

/** Runs reconcile without letting a failure hide the action's own result. */
export async function reconcileQuietly(
  checkId: string,
  options: ReconcileOptions = {},
): Promise<ReconcileResult | null> {
  try {
    return await reconcileCheck(checkId, options);
  } catch (error) {
    console.warn(`Reconcile failed check=${checkId}: ${describeError(error)}`);
    return null;
  }
}
