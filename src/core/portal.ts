// What the portal panel shows (D3). The viewer is compared with the check's stored subject,
// never the request's current reporter. Only the subject ever sees a code.
import { MAX_CODES_PER_FACTOR } from './codes';
import { isActiveFactor, type CheckStatus, type FactorStatus } from './types';

export type PortalView =
  | 'ask' // subject: "Did you ask for this?"
  | 'code_issued' // subject: a code was shown; may ask for a new one
  | 'code_expired' // subject: the code expired; may ask for a new one
  | 'waiting' // anyone else, while the check is active
  | 'done_confirmed'
  | 'done_denied'
  | 'locked'
  | 'expired'
  | 'void'
  | 'closed'; // anyone else after the check ends, or the check was withdrawn

export interface PortalFacts {
  viewerAccountId: string | null | undefined;
  /** Null once the account was closed and erased (D72): nobody is then the subject. */
  subjectAccountId: string | null;
  factorStatus: FactorStatus;
  checkStatus: CheckStatus;
  codeExpiresAtMs: number | null;
  codesIssued: number;
  nowMs: number;
  /**
   * The factor's own deadline (D26). Past it, the owner check is over even before reconcile has
   * marked it expired, so nothing is offered (audit finding 8). Absent on old callers.
   */
  expiresAtMs?: number | null;
}

/** For an owner check only: the portal resolver sends approvals to approvalView (step 4). */
export function portalView(f: PortalFacts): PortalView {
  const isSubject = !!f.viewerAccountId && f.viewerAccountId === f.subjectAccountId;
  const checkOpen = f.checkStatus === 'open';

  if (!isSubject) {
    return isActiveFactor(f.factorStatus) && checkOpen ? 'waiting' : 'closed';
  }
  if (isActiveFactor(f.factorStatus) && !checkOpen) return 'closed';
  if (
    isActiveFactor(f.factorStatus) &&
    f.expiresAtMs !== undefined &&
    f.expiresAtMs !== null &&
    f.nowMs > f.expiresAtMs
  ) {
    return 'expired';
  }

  switch (f.factorStatus) {
    case 'awaiting_owner':
      return 'ask';
    case 'code_issued':
      if (f.codeExpiresAtMs !== null && f.nowMs > f.codeExpiresAtMs) {
        return f.codesIssued < MAX_CODES_PER_FACTOR ? 'code_expired' : 'expired';
      }
      return 'code_issued';
    case 'passed':
      return 'done_confirmed';
    case 'denied':
      return 'done_denied';
    case 'locked':
      return 'locked';
    case 'expired':
      return 'expired';
    case 'void':
      return 'void';
    case 'awaiting_approver':
    case 'not_reached':
      // Never an owner check's state; shown as closed so no owner action is offered.
      return 'closed';
  }
}

export interface PortalActions {
  canConfirm: boolean;
  canDeny: boolean;
  canGetNewCode: boolean;
}

/** Views where the owner check is over, but the owner may still need to say no (D90). */
const LATE_DENY_VIEWS: readonly PortalView[] = [
  'done_confirmed',
  'expired',
  'void',
  'locked',
  'closed',
];

/**
 * D90: an override was asked for on this check, so the help desk may act, or has acted, without
 * the owner's answer. Then "This wasn't me" stays open to the owner, and only to them, after the
 * owner check is over and after the request is done.
 */
export function ownerMayStillDeny(f: {
  viewerAccountId: string | null | undefined;
  subjectAccountId: string | null;
  checkStatus: CheckStatus;
  overrideAsked: boolean;
}): boolean {
  return (
    f.overrideAsked &&
    f.checkStatus !== 'denied' &&
    !!f.viewerAccountId &&
    f.viewerAccountId === f.subjectAccountId
  );
}

/** `mayStillDeny`: ownerMayStillDeny's answer. */
export function portalActions(
  view: PortalView,
  codesIssued: number,
  mayStillDeny = false,
): PortalActions {
  return {
    canConfirm: view === 'ask',
    canDeny:
      view === 'ask' ||
      view === 'code_issued' ||
      view === 'code_expired' ||
      (mayStillDeny && LATE_DENY_VIEWS.includes(view)),
    canGetNewCode:
      (view === 'code_issued' || view === 'code_expired') && codesIssued < MAX_CODES_PER_FACTOR,
  };
}
