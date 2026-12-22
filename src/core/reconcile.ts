// Reconciling a check (D25, review finding 5). Forge SQL has no transactions, so an action can
// stop halfway: a factor locked with no +20 signal, a passed factor with no verification, a
// state change with no ledger entry. Everything that follows from the stored rows is derived
// here, as a pure function, and the Forge layer re-applies it idempotently after every action,
// on every panel load and from the hourly sweep.
//
// Two kinds of ledger entry are produced:
// - derived entries, whose only writer is reconcile (factor.expired, check.rescored,
//   check.locked, check.verified, check.reopened). They carry the caller as actor.
// - repairs of an action's own entry that is missing (owner_check.sent, code.wrong, ...). They
//   wait out a grace period, so they never race the action that is still writing them, and
//   they carry no actor and `repaired: true`.
import { MAX_ATTEMPTS } from './codes';
import type { JsonObject } from './ledger';
import { factorDeadline, MAX_OWNER_CHECKS } from './ownerCheck';
import { freshRootKeys, proofStatus } from './proof';
import { campaignSignal, CAMPAIGN_KEY } from './radar';
import { lockoutSignal, maxTier, tierFor, totalScore } from './risk';
import {
  approvalEvents,
  isActiveFactor,
  CALLBACK_TYPE,
  REPORT_TYPE,
  isApprovalType,
  isDenialEvent,
  type CheckStatus,
  type FactorStatus,
  type Signal,
  type Tier,
} from './types';

/** D64: the one rescore entry a lockdown writes for a check. */
export const campaignRescoredEventId = (checkId: string): string =>
  `check.rescored:campaign:${checkId}`;

/** Repairs wait this long after the last change, so the action itself can finish first. */
export const REPAIR_GRACE_MS = 60_000;

export interface ReconcileCheck {
  id: string;
  status: CheckStatus;
  score: number;
  tier: Tier;
  tierFloor: Tier | null;
  category: string;
  createdAtMs: number;
  updatedAtMs: number;
  /** D33: when "Caller can't sign in" was marked; null when it isn't. Absent on old callers. */
  cantSignInAtMs?: number | null;
}

/**
 * D33 (audit B, F10): one entry per mark, keyed on the stored mark time, so a mark whose entry
 * was lost (a failure between the update and the append) is repaired under the same id.
 */
export const cantSignInEventId = (checkId: string, markedAtMs: number): string =>
  `check.cant_sign_in:${checkId}:${markedAtMs}`;
/** A clear is keyed on the mark it cleared. */
export const cantSignInClearedEventId = (checkId: string, markedAtMs: number): string =>
  `check.cant_sign_in_cleared:${checkId}:${markedAtMs}`;

export interface ReconcileFactor {
  id: string;
  type: string;
  status: FactorStatus;
  createdAtMs: number;
  updatedAtMs: number;
  finishedAtMs: number | null;
  expiresAtMs: number | null;
  codeExpiresAtMs: number | null;
  codesIssued: number;
  attempts: number;
  confirmationIssueKey: string | null;
  /** The person an approval was sent to (step 4); absent or null for owner checks. */
  approverAccountId?: string | null;
}

export type FinishReason = 'no_response' | 'code_not_used' | 'check_closed' | 'manager_changed';

export const MANAGER_CHANGED_TEXT = 'The manager on file changed.';

export type StateEffect =
  | {
      kind: 'finish_factor';
      factorId: string;
      from: FactorStatus;
      to: 'expired' | 'void';
      reason: FinishReason;
    }
  | { kind: 'add_signal'; signal: Signal }
  /** D64: an existing signal raised (never lowered), such as the campaign signal in a lockdown. */
  | { kind: 'raise_signal'; signal: Signal }
  | { kind: 'set_score'; score: number; tier: Tier; tierFloor: Tier | null }
  | { kind: 'set_status'; from: CheckStatus; to: CheckStatus; tier: Tier };

export interface PlanInput {
  check: ReconcileCheck;
  factors: readonly ReconcileFactor[];
  signals: readonly Pick<Signal, 'key' | 'points'>[];
  nowMs: number;
  responseWindowMs: number;
  /**
   * The subject's manager in the directory now (step 4, Q3): a waiting manager approval sent to
   * someone else is voided. Null means no manager on file; undefined means it wasn't read, and
   * nothing is voided for it.
   */
  managerOnFile?: string | null;
  /**
   * D64: a campaign lockdown is on. An open check gains the campaign signal (+20) and the
   * Critical floor. Both stay after the lockdown ends: risk only goes up.
   */
  lockdown?: boolean;
  /** Defaults to REPAIR_GRACE_MS. */
  graceMs?: number;
}

/** Locked owner checks in the order they locked: the first is lockout 1, the second lockout 2. */
export function lockedOwnerFactors<T extends ReconcileFactor>(factors: readonly T[]): T[] {
  return factors
    .filter((f) => f.type === 'owner_check' && f.status === 'locked')
    .sort(
      (a, b) =>
        (a.finishedAtMs ?? a.updatedAtMs) - (b.finishedAtMs ?? b.updatedAtMs) ||
        a.createdAtMs - b.createdAtMs ||
        a.id.localeCompare(b.id),
    )
    .slice(0, MAX_OWNER_CHECKS);
}

/** The state changes the stored rows imply, in the order to apply them. */
export function planState(input: PlanInput): StateEffect[] {
  const { check, nowMs } = input;
  const grace = input.graceMs ?? REPAIR_GRACE_MS;
  const effects: StateEffect[] = [];
  const factors = input.factors.map((f) => ({ ...f }));

  // 1. Active factors: void them on a closed check (after the grace period, so a deny that
  //    is still finishing its factor is not overtaken), expire them after their deadline.
  for (const f of factors) {
    if (!isActiveFactor(f.status)) continue;
    if (check.status !== 'open') {
      if (nowMs - check.updatedAtMs >= grace) {
        effects.push({
          kind: 'finish_factor',
          factorId: f.id,
          from: f.status,
          to: 'void',
          reason: 'check_closed',
        });
        f.status = 'void';
      }
      continue;
    }
    if (
      f.type === 'manager_approval' &&
      input.managerOnFile !== undefined &&
      f.approverAccountId !== input.managerOnFile
    ) {
      effects.push({
        kind: 'finish_factor',
        factorId: f.id,
        from: f.status,
        to: 'void',
        reason: 'manager_changed',
      });
      f.status = 'void';
      continue;
    }
    const deadline = factorDeadline(f, input.responseWindowMs);
    if (deadline !== null && nowMs > deadline) {
      effects.push({
        kind: 'finish_factor',
        factorId: f.id,
        from: f.status,
        to: 'expired',
        reason: f.status === 'code_issued' ? 'code_not_used' : 'no_response',
      });
      f.status = 'expired';
    }
  }

  // 2. One lockout signal per locked owner check (D17).
  const locked = lockedOwnerFactors(factors);
  const have = new Set(input.signals.map((s) => s.key));
  const added: Signal[] = [];
  locked.forEach((_, i) => {
    const signal = lockoutSignal(i + 1);
    if (!have.has(signal.key)) added.push(signal);
  });
  for (const signal of added) effects.push({ kind: 'add_signal', signal });

  // 2b. D64: a lockdown raises an open check's campaign signal and floors it at Critical.
  const lockdownApplies = input.lockdown === true && check.status === 'open';
  let signals: readonly Pick<Signal, 'key' | 'points'>[] = input.signals;
  if (lockdownApplies) {
    const campaign = campaignSignal(true);
    const current = input.signals.find((s) => s.key === CAMPAIGN_KEY);
    if (!current || current.points < campaign.points) {
      effects.push({ kind: 'raise_signal', signal: campaign });
      signals = [...input.signals.filter((s) => s.key !== CAMPAIGN_KEY), campaign];
    }
  }

  // 3. Score and tier. Risk only goes up: the stored score and tier are never lowered.
  const denied = check.status === 'denied' || factors.some((f) => f.status === 'denied');
  const tierFloor: Tier | null = denied || lockdownApplies ? 'critical' : check.tierFloor;
  const score = Math.max(totalScore([...signals, ...added]), check.score);
  const tier = maxTier(tierFor(score, tierFloor), check.tier);
  if (score !== check.score || tier !== check.tier || tierFloor !== check.tierFloor) {
    effects.push({ kind: 'set_score', score, tier, tierFloor });
  }

  // 4. Status. A denied factor denies the check; two lockouts lock it; proof that meets the
  //    tier verifies it; a verified check whose proof no longer meets its tier reopens (D24).
  //    D48: of the factors resting on a directory value changed in the last 14 days, one counts.
  const passed = factors.filter((f) => f.status === 'passed').map((f) => f.type);
  const proofMet = proofStatus(tier, passed, freshRootKeys([...signals, ...added])).met;
  let to: CheckStatus | null = null;
  if (denied) {
    if (check.status === 'open' || check.status === 'locked' || check.status === 'verified') {
      to = 'denied';
    }
  } else if (check.status === 'open') {
    if (locked.length >= MAX_OWNER_CHECKS) to = 'locked';
    else if (proofMet) to = 'verified';
  } else if (check.status === 'verified' && !proofMet) {
    to = 'open';
  }
  if (to) effects.push({ kind: 'set_status', from: check.status, to, tier });
  return effects;
}

// ---------- the ledger entries the state implies ----------

export interface RecordedEvent {
  eventId: string;
  eventType: string;
  data: JsonObject;
}

/**
 * The keys already in the ledger for this check. Entries written by Phase 1 used random ids for
 * some events, so those are recognised by type and data instead.
 */
export function recordedKeys(checkId: string, events: readonly RecordedEvent[]): Set<string> {
  const keys = new Set<string>();
  for (const e of events) {
    keys.add(e.eventId);
    if (isDenialEvent(e.eventType)) keys.add(`check.denied:${checkId}`);
    const factorId = typeof e.data.factorId === 'string' ? e.data.factorId : null;
    switch (e.eventType) {
      case 'owner_check.sent':
      case 'owner_check.failed':
        if (factorId) keys.add(`${e.eventType}:${factorId}`);
        break;
      case 'code.wrong':
        if (factorId && typeof e.data.attemptsLeft === 'number') {
          keys.add(`code.wrong:${factorId}:${MAX_ATTEMPTS - e.data.attemptsLeft}`);
        }
        break;
      case 'check.verified':
        if (typeof e.data.tier === 'string') keys.add(`check.verified:${checkId}:${e.data.tier}`);
        break;
      case 'check.created':
        // D64: a check created during a lockdown was born raised; no rescore entry follows.
        if (e.data.lockdown === true) keys.add(campaignRescoredEventId(checkId));
        break;
    }
  }
  return keys;
}

export interface LedgerSpec {
  eventId: string;
  eventType: string;
  data: JsonObject;
  /** Repairs carry no actor; derived entries carry the caller. */
  repair: boolean;
}

export interface LedgerInput {
  check: ReconcileCheck;
  factors: readonly ReconcileFactor[];
  signals: readonly Pick<Signal, 'key' | 'points'>[];
  recorded: readonly RecordedEvent[];
  nowMs: number;
  /** Why factors were finished in this run, keyed by factor id. */
  finishReasons?: ReadonlyMap<string, FinishReason>;
  graceMs?: number;
}

/** The ledger entries the stored state implies that are not in the ledger yet, in order. */
export function missingLedger(input: LedgerInput): LedgerSpec[] {
  const { check, nowMs } = input;
  const grace = input.graceMs ?? REPAIR_GRACE_MS;
  const have = recordedKeys(check.id, input.recorded);
  const out: LedgerSpec[] = [];
  const derive = (eventId: string, eventType: string, data: JsonObject) => {
    if (have.has(eventId)) return;
    have.add(eventId);
    out.push({ eventId, eventType, data, repair: false });
  };
  const repair = (eventId: string, eventType: string, data: JsonObject, sinceMs: number) => {
    if (have.has(eventId) || nowMs - sinceMs < grace) return;
    have.add(eventId);
    out.push({ eventId, eventType, data: { ...data, repaired: true }, repair: true });
  };

  repair(
    `check.created:${check.id}`,
    'check.created',
    { score: check.score, tier: check.tier, category: check.category },
    check.createdAtMs,
  );
  if (typeof check.cantSignInAtMs === 'number') {
    repair(
      cantSignInEventId(check.id, check.cantSignInAtMs),
      'check.cant_sign_in',
      { markedAtMs: check.cantSignInAtMs },
      check.cantSignInAtMs,
    );
  }

  const lockoutNumber = new Map(lockedOwnerFactors(input.factors).map((f, i) => [f.id, i + 1]));
  const ordered = [...input.factors].sort(
    (a, b) => a.createdAtMs - b.createdAtMs || a.id.localeCompare(b.id),
  );
  for (const f of ordered) {
    if (isApprovalType(f.type)) {
      approvalLedger(f, input, { have, derive, repair });
      continue;
    }
    if (f.type === CALLBACK_TYPE) {
      callbackLedger(f, repair);
      continue;
    }
    if (f.type !== 'owner_check') continue;
    const since = f.updatedAtMs;
    const failed = have.has(`owner_check.failed:${f.id}`);
    if (f.confirmationIssueKey && !failed) {
      repair(
        `owner_check.sent:${f.id}`,
        'owner_check.sent',
        { factorId: f.id, confirmationIssueKey: f.confirmationIssueKey },
        since,
      );
    }
    if (f.codesIssued >= 1) {
      repair(`owner.confirmed:${f.id}`, 'owner.confirmed', { factorId: f.id }, since);
    }
    for (let k = 2; k <= f.codesIssued; k += 1) {
      repair(
        `code.reissued:${f.id}:${k}`,
        'code.reissued',
        { factorId: f.id, codeNumber: k },
        since,
      );
    }
    const wrong = f.status === 'locked' ? Math.max(0, f.attempts - 1) : f.attempts;
    for (let i = 1; i <= wrong; i += 1) {
      repair(
        `code.wrong:${f.id}:${i}`,
        'code.wrong',
        { factorId: f.id, attemptsLeft: Math.max(0, MAX_ATTEMPTS - i) },
        since,
      );
    }
    switch (f.status) {
      case 'passed':
        repair(`factor.passed:${f.id}`, 'factor.passed', { factorId: f.id, type: f.type }, since);
        break;
      case 'locked': {
        const n = lockoutNumber.get(f.id) ?? 1;
        repair(
          `factor.locked:${f.id}`,
          'factor.locked',
          { factorId: f.id, lockoutNumber: n },
          since,
        );
        derive(`check.rescored:${f.id}`, 'check.rescored', {
          score: check.score,
          tier: check.tier,
          lockoutNumber: n,
          reason: '3 wrong codes entered',
        });
        break;
      }
      case 'expired': {
        const reason = input.finishReasons?.get(f.id);
        derive(`factor.expired:${f.id}`, 'factor.expired', {
          factorId: f.id,
          reason:
            reason ?? (f.codesIssued === 0 ? 'no_response' : ('code_not_used' as FinishReason)),
        });
        break;
      }
      case 'void':
        if (failed) break;
        if (input.finishReasons?.get(f.id) === 'check_closed') {
          derive(`factor.voided:${f.id}`, 'factor.voided', {
            factorId: f.id,
            reason: 'The check is no longer open.',
          });
        } else {
          repair(`factor.voided:${f.id}`, 'factor.voided', { factorId: f.id }, since);
        }
        break;
      default:
        break;
    }
  }

  // D64: a lockdown raised this check. One entry per check, whichever run applied it.
  if (input.signals.some((s) => s.key === CAMPAIGN_KEY && s.points > 0)) {
    derive(campaignRescoredEventId(check.id), 'check.rescored', {
      score: check.score,
      tier: check.tier,
      reason: 'Campaign lockdown',
    });
  }

  const deniedFactor = input.factors.find((f) => f.status === 'denied');
  switch (check.status) {
    case 'denied':
      if (deniedFactor && deniedFactor.type === REPORT_TYPE) {
        // An agent's report (step 6) has its own id, before the owner fallback.
        repair(
          `impersonation.reported:${check.id}`,
          'impersonation.reported',
          { factorId: deniedFactor.id, type: REPORT_TYPE, tier: check.tier },
          Math.max(check.updatedAtMs, deniedFactor.updatedAtMs),
        );
      } else if (deniedFactor && deniedFactor.type === CALLBACK_TYPE) {
        // "Didn't ask" on a callback has its own id, like the manager's Reject.
        repair(
          `callback.denied:${deniedFactor.id}`,
          'callback.denied',
          { factorId: deniedFactor.id, type: CALLBACK_TYPE, tier: check.tier },
          Math.max(check.updatedAtMs, deniedFactor.updatedAtMs),
        );
      } else if (deniedFactor && isApprovalType(deniedFactor.type)) {
        // An approver's Reject has its own id (a race with "This wasn't me" must keep both):
        // manager.rejected or teammate.rejected, by the factor's type.
        const rejected = approvalEvents(deniedFactor.type).rejected;
        repair(
          `${rejected}:${deniedFactor.id}`,
          rejected,
          { factorId: deniedFactor.id, type: deniedFactor.type, tier: check.tier },
          Math.max(check.updatedAtMs, deniedFactor.updatedAtMs),
        );
      } else if (deniedFactor) {
        repair(
          `check.denied:${check.id}`,
          'owner.denied',
          { factorId: deniedFactor.id, tier: check.tier },
          Math.max(check.updatedAtMs, deniedFactor.updatedAtMs),
        );
      } else {
        derive(`check.denied:${check.id}`, 'check.denied', { tier: check.tier });
      }
      break;
    case 'locked':
      derive(`check.locked:${check.id}`, 'check.locked', { reason: 'Second lockout' });
      break;
    case 'verified': {
      const passed = input.factors.filter((f) => f.status === 'passed').map((f) => f.type);
      derive(`check.verified:${check.id}:${check.tier}`, 'check.verified', {
        tier: check.tier,
        factors: [...new Set(passed)].sort(),
      });
      break;
    }
    case 'withdrawn':
      repair(`check.withdrawn:${check.id}`, 'check.withdrawn', {}, check.updatedAtMs);
      break;
    case 'open': {
      const wasVerified = [...have].some((k) => k.startsWith(`check.verified:${check.id}`));
      if (wasVerified) {
        derive(`check.reopened:${check.id}:${check.tier}`, 'check.reopened', {
          tier: check.tier,
          reason: 'The proof no longer meets the tier.',
        });
      }
      break;
    }
  }
  return out;
}

/**
 * A callback's entries (step 5). It is written finished by the agent's own action, so its
 * outcome is only ever repaired; "didn't ask" is repaired at the check level.
 */
function callbackLedger(
  f: ReconcileFactor,
  repair: (eventId: string, eventType: string, data: JsonObject, sinceMs: number) => void,
): void {
  const data = { factorId: f.id, type: CALLBACK_TYPE };
  if (f.status === 'passed') {
    repair(`callback.confirmed:${f.id}`, 'callback.confirmed', data, f.updatedAtMs);
  } else if (f.status === 'not_reached') {
    repair(`callback.not_reached:${f.id}`, 'callback.not_reached', data, f.updatedAtMs);
  }
}

interface LedgerWriters {
  have: Set<string>;
  derive: (eventId: string, eventType: string, data: JsonObject) => void;
  repair: (eventId: string, eventType: string, data: JsonObject, sinceMs: number) => void;
}

/**
 * An approval factor's entries (step 4). Its own actions (sent, approved) are repaired; expiry
 * and voids that reconcile caused are derived. Its Reject is repaired at the check level.
 */
function approvalLedger(f: ReconcileFactor, input: LedgerInput, w: LedgerWriters): void {
  const since = f.updatedAtMs;
  const failed = w.have.has(`${f.type}.failed:${f.id}`);
  if (f.confirmationIssueKey && !failed) {
    w.repair(
      `${f.type}.sent:${f.id}`,
      `${f.type}.sent`,
      { factorId: f.id, confirmationIssueKey: f.confirmationIssueKey },
      since,
    );
  }
  const reason = input.finishReasons?.get(f.id);
  switch (f.status) {
    case 'passed': {
      const approved = approvalEvents(f.type).approved;
      w.repair(`${approved}:${f.id}`, approved, { factorId: f.id, type: f.type }, since);
      break;
    }
    case 'expired':
      w.derive(`factor.expired:${f.id}`, 'factor.expired', {
        factorId: f.id,
        type: f.type,
        reason: 'no_response',
      });
      break;
    case 'void':
      if (failed) break;
      if (reason === 'check_closed' || reason === 'manager_changed') {
        w.derive(`factor.voided:${f.id}`, 'factor.voided', {
          factorId: f.id,
          type: f.type,
          reason:
            reason === 'manager_changed' ? MANAGER_CHANGED_TEXT : 'The check is no longer open.',
        });
      } else {
        w.repair(`factor.voided:${f.id}`, 'factor.voided', { factorId: f.id, type: f.type }, since);
      }
      break;
    default:
      break;
  }
}

/** Finished factors whose confirmation request should now be closed in Jira. */
export function confirmationsToClose(
  checkId: string,
  factors: readonly ReconcileFactor[],
  recorded: readonly RecordedEvent[],
): { factorId: string; issueKey: string; outcome: 'passed' | 'other' }[] {
  const have = recordedKeys(checkId, recorded);
  return factors
    .filter(
      (f) =>
        f.confirmationIssueKey !== null &&
        !isActiveFactor(f.status) &&
        !have.has(`confirmation.closed:${f.id}`) &&
        !have.has(`confirmation.close_failed:${f.id}`),
    )
    .map((f) => ({
      factorId: f.id,
      issueKey: f.confirmationIssueKey as string,
      outcome: f.status === 'passed' ? ('passed' as const) : ('other' as const),
    }));
}
