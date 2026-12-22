// Rules for sending owner checks, for lockouts (D17) and for the owner response window (D26).
import { MAX_CODES_PER_FACTOR } from './codes';
import { lockoutSignal } from './risk';
import {
  isActiveFactor,
  TIER_LABELS,
  type CheckStatus,
  type DeniedBy,
  type FactorStatus,
  type Signal,
  type Tier,
} from './types';

/** One owner check, plus one more after a lockout or an expiry: two in total per request. */
export const MAX_OWNER_CHECKS = 2;

export type Eligibility = { ok: true } | { ok: false; message: string };
export type StartEligibility = Eligibility;

export const DENIED_MESSAGE = "The owner said this wasn't them. The request can only be cancelled.";
export const MANAGER_REJECTED_MESSAGE =
  'The manager rejected this request. The request can only be cancelled.';

export const CALLBACK_DENIED_MESSAGE =
  "On a callback to their number on file, the person said they didn't ask for this. The request can only be cancelled.";

export const REPORTED_MESSAGE =
  'An agent reported this request as a possible impersonation. The request can only be cancelled.';

export const TEAMMATE_REJECTED_MESSAGE =
  'A teammate asked to vouch for the requester rejected this request. The request can only be cancelled.';

/** The refusal for a denied check, worded by who denied it. */
export function deniedMessage(by: DeniedBy): string {
  switch (by) {
    case 'manager':
      return MANAGER_REJECTED_MESSAGE;
    case 'teammate':
      return TEAMMATE_REJECTED_MESSAGE;
    case 'callback':
      return CALLBACK_DENIED_MESSAGE;
    case 'report':
      return REPORTED_MESSAGE;
    case 'owner':
      return DENIED_MESSAGE;
  }
}

/**
 * The wording of an owner check's confirmation request: its summary, and the sentence put in
 * any other required text field. The code never appears in either.
 */
export function ownerCheckRequestText(sourceIssueKey: string): { summary: string; field: string } {
  return {
    summary: `Confirm your help desk request ${sourceIssueKey}`,
    field: `Countersign asks you to confirm help desk request ${sourceIssueKey}. Open this request in the help center to answer.`,
  };
}

/** What to do with a locked check (1.1.3: no promise of anything not yet built). */
export const LOCKED_NEXT_STEP = 'Withdraw the check with a reason, then cancel the request.';

/**
 * The code result when 3 wrong codes lock an owner check. It names the tier and score the
 * check has after the lockout, whatever they are: a portal request locked twice can be
 * Elevated (40), not Critical.
 */
export function lockoutMessage(input: { checkLocked: boolean; tier: Tier; score: number }): string {
  const now = `${TIER_LABELS[input.tier]} (${input.score})`;
  return input.checkLocked
    ? `3 wrong codes: the owner check is locked, and so is the whole check (second lockout). It is now ${now}. ${LOCKED_NEXT_STEP}`
    : `3 wrong codes: this owner check is locked. +20 risk points; the request is now ${now}. You may send one more owner check.`;
}

export function canStartOwnerCheck(input: {
  checkStatus: CheckStatus;
  ownerChecksSent: number;
  ownerFactorStatuses: readonly FactorStatus[];
  /** Who denied the check, for the wording only; the owner when not given. */
  deniedBy?: DeniedBy;
}): StartEligibility {
  const statuses = input.ownerFactorStatuses;
  // Any denied factor means the check is denied, even if the check row has not caught up yet
  // (review finding 3): an impersonator must never get a second owner check after a denial.
  if (statuses.includes('denied')) return { ok: false, message: DENIED_MESSAGE };
  switch (input.checkStatus) {
    case 'verified':
      return { ok: false, message: 'This request is already verified.' };
    case 'denied':
      return { ok: false, message: deniedMessage(input.deniedBy ?? 'owner') };
    case 'locked':
      return {
        ok: false,
        message: `The check is locked after two lockouts. ${LOCKED_NEXT_STEP}`,
      };
    case 'withdrawn':
      return { ok: false, message: 'The check was withdrawn.' };
    case 'open':
      break;
    default:
      return { ok: false, message: 'This check is in a state this version does not know.' };
  }
  if (statuses.some(isActiveFactor)) {
    return { ok: false, message: 'An owner check is already waiting for the owner.' };
  }
  if (statuses.includes('passed')) {
    return { ok: false, message: 'The owner check has already passed.' };
  }
  if (input.ownerChecksSent >= MAX_OWNER_CHECKS) {
    return {
      ok: false,
      message: `Both owner checks for this request have been used (${MAX_OWNER_CHECKS} in total).`,
    };
  }
  return { ok: true };
}

export const CANCEL_REASON_MIN = 5;
export const CANCEL_REASON_MAX = 500;

/**
 * "Cancel this owner check" (D26): the agent ends an owner check nobody is answering. The
 * factor is voided and still counts as one of the two owner checks.
 */
export function canCancelOwnerCheck(input: {
  checkStatus: CheckStatus;
  ownerFactorStatuses: readonly FactorStatus[];
}): Eligibility {
  if (input.checkStatus !== 'open') {
    return { ok: false, message: `The check is ${input.checkStatus}; there is nothing to cancel.` };
  }
  if (!input.ownerFactorStatuses.some(isActiveFactor)) {
    return { ok: false, message: 'No owner check is waiting.' };
  }
  return { ok: true };
}

/**
 * Audit finding 9: the slot a new owner check takes, the first of 1..MAX_OWNER_CHECKS that no
 * owner check holds. The unique (check, type, slot) index then lets only one of two concurrent
 * sends write its factor. A failed send gives its slot back (NULL); rows written before this
 * change have no slot and never collide.
 */
export function nextOwnerSlot(
  factors: readonly { type: string; slot: number | null }[],
): number | null {
  const used = new Set(
    factors.filter((f) => f.type === 'owner_check' && f.slot !== null).map((f) => f.slot),
  );
  for (let s = 1; s <= MAX_OWNER_CHECKS; s += 1) if (!used.has(s)) return s;
  return null;
}

/** Trimmed reason text, or an error message when it is too short or too long. */
export function checkReason(
  raw: unknown,
): { ok: true; reason: string } | { ok: false; message: string } {
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (reason.length < CANCEL_REASON_MIN) {
    return {
      ok: false,
      message: `Give a reason of at least ${CANCEL_REASON_MIN} characters. It is added to the request as an internal comment.`,
    };
  }
  if (reason.length > CANCEL_REASON_MAX) {
    return { ok: false, message: `Keep the reason under ${CANCEL_REASON_MAX} characters.` };
  }
  return { ok: true, reason };
}

export interface LockoutEffect {
  signal: Signal;
  /** The second lockout locks the whole check. */
  lockCheck: boolean;
}

/** lockoutNumber counts this lockout: 1 for the first, 2 for the second. */
export function lockoutEffect(lockoutNumber: number): LockoutEffect {
  return { signal: lockoutSignal(lockoutNumber), lockCheck: lockoutNumber >= MAX_OWNER_CHECKS };
}

// ---------- the owner response window (D26) ----------

/**
 * The deadline stored on a factor when it waits for the owner. Sent: the window from now.
 * After a code is issued: the code's expiry plus the window to ask for a new code, or just the
 * code's expiry when it was the last code allowed.
 */
export function awaitingDeadline(sentAtMs: number, windowMs: number): number {
  return sentAtMs + windowMs;
}

export function codeIssuedDeadline(
  codeExpiresAtMs: number,
  codesIssued: number,
  windowMs: number,
): number {
  return codesIssued >= MAX_CODES_PER_FACTOR ? codeExpiresAtMs : codeExpiresAtMs + windowMs;
}

export interface DeadlineFacts {
  status: FactorStatus;
  expiresAtMs: number | null;
  createdAtMs: number;
  codeExpiresAtMs: number | null;
  codesIssued: number;
}

/**
 * When an active factor expires; null for a finished one. Factors written before 1.1 have no
 * stored deadline, so it is derived from the same rules. An approval waits one response window
 * from when it was sent (step 4, Q1: the same setting as owner checks).
 */
export function factorDeadline(f: DeadlineFacts, windowMs: number): number | null {
  if (!isActiveFactor(f.status)) return null;
  if (f.expiresAtMs !== null) return f.expiresAtMs;
  if (f.status !== 'code_issued' || f.codeExpiresAtMs === null) {
    return awaitingDeadline(f.createdAtMs, windowMs);
  }
  return codeIssuedDeadline(f.codeExpiresAtMs, f.codesIssued, windowMs);
}
