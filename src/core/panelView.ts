// Display rules for the agent panel (1.1.2, 1.1.3, step 4). Pure, so they are tested without
// rendering.
import { SETUP_PAGE_NAME } from './adminPages';
import { REQUESTER_NOT_IN_DIRECTORY_KEY } from './risk';
import {
  isActiveFactor,
  type CheckStatus,
  type DeniedBy,
  type FactorStatus,
  type FactorType,
} from './types';

/** The factor sections of the agent panel. The callback joined in step 5, the vouch in Phase 3. */
export type FactorSection = 'owner_check' | 'manager_approval' | 'teammate_vouch' | 'callback';

/**
 * D33: when the caller can't sign in, the panel leads with the factors that don't need the
 * caller's account (manager approval, then the callback) and keeps the owner check last, as a
 * tripwire. The mark adds no points and waives nothing; only the order changes.
 */
export function factorOrder(input: { cantSignIn: boolean }): FactorSection[] {
  return input.cantSignIn
    ? ['manager_approval', 'teammate_vouch', 'callback', 'owner_check']
    : ['owner_check', 'manager_approval', 'teammate_vouch', 'callback'];
}

/** Every factor type's name in the factors table. A Record, so a new type needs one. */
export const FACTOR_TYPE_LABELS: Record<FactorType, string> = {
  owner_check: 'Owner check',
  manager_approval: 'Manager approval',
  callback: 'Callback',
  agent_report: 'Impersonation report',
  teammate_vouch: 'Teammate vouch',
};

/** "Owner check", "Manager approval": the factors table's first column. */
export function factorTypeLabel(type: string): string {
  return FACTOR_TYPE_LABELS[type as FactorType] ?? type.replace(/_/g, ' ');
}

/** How a denial reads in the factors table, by factor type. */
const DENIED_LABELS: Record<FactorType, string> = {
  owner_check: "Owner: wasn't me",
  manager_approval: 'Manager rejected',
  callback: "Callback: didn't ask",
  agent_report: 'Reported',
  teammate_vouch: 'Teammate rejected',
};

/** A factor's state in the factors table. A denial reads differently for each type. */
export function factorStatusLabel(status: FactorStatus, type: string): string {
  switch (status) {
    case 'awaiting_owner':
      return 'Waiting for owner';
    case 'awaiting_approver':
      return 'Waiting for approver';
    case 'code_issued':
      return 'Code issued';
    case 'passed':
      if (type === 'manager_approval' || type === 'teammate_vouch') return 'Approved';
      return type === 'callback' ? 'Confirmed' : 'Passed';
    case 'denied':
      return DENIED_LABELS[type as FactorType] ?? DENIED_LABELS.owner_check;
    case 'locked':
      return 'Locked';
    case 'expired':
      return 'Expired';
    case 'void':
      return 'Voided';
    case 'not_reached':
      return 'Not reached';
  }
}

/** The Manager approval section after the last one ended, with one still left. */
export function approvalRetryText(ended: 'expired' | 'cancelled' | null): string {
  return ended === 'expired'
    ? "The manager didn't answer in time. You can send it once more."
    : 'The last manager approval was cancelled. You can send it once more.';
}

export const ALL_APPROVALS_USED_TEXT = 'Both manager approvals for this request have been used.';

/** The Teammate vouch section after the last one ended, with one still left. */
export function vouchRetryText(ended: 'expired' | 'cancelled' | null): string {
  return ended === 'expired'
    ? "The teammate didn't answer in time. You can send a vouch request once more."
    : 'The last vouch request was cancelled. You can send one once more.';
}

export const ALL_VOUCHES_USED_TEXT = 'Both vouch requests for this request have been used.';

export const DEMO_TEXT = 'Demo: in production a different agent must verify.';
/** Audit C12: a demo request in a real account's name keeps the ordinary rules. */
export const DEMO_SEPARATION_TEXT =
  "Demo: this request is in a real account's name, so the usual separation rules apply.";

// The database upgrade window (step 4 review, fix 2): what each screen says while a migration
// this build needs hasn't run yet.
export const UPGRADE_PENDING_TITLE = 'Database upgrade pending';

export const UPGRADE_PENDING_PANEL_TEXT =
  "Countersign's database isn't up to date yet, so this panel can't show the identity check. " +
  'Right after an install this takes about a minute. After an update, a Jira admin can select ' +
  `Run upgrade now on ${SETUP_PAGE_NAME}; otherwise it runs within the hour. Requests ` +
  "aren't verified or unblocked while it waits.";

export const UPGRADE_PENDING_ACTION_TEXT =
  "Countersign's database upgrade hasn't finished, so this can't be done yet. Try again in a few " +
  `minutes, or ask a Jira admin to select Run upgrade now on ${SETUP_PAGE_NAME}.`;

/** For customers in the help center: no admin instructions. */
export const UPGRADE_PENDING_PORTAL_TEXT =
  'Countersign is being updated. Try again in a few minutes.';

/** Shown on the Configure page and on the dashboard, which has no such button: it names the page. */
export const UPGRADE_PENDING_ADMIN_TEXT =
  "The database upgrade hasn't run yet. Wait a few minutes, or select Run upgrade now on " +
  `${SETUP_PAGE_NAME}, then try again.`;

/** The note on the owner check while "Caller can't sign in" is set (D33). */
export const TRIPWIRE_NOTE =
  'Still send it. If the account isn\'t really locked out, the real owner can answer "This wasn\'t me".';

/** D78: on the green banner, when the verified account has no directory row. */
export const VERIFIED_NOT_IN_DIRECTORY_TEXT =
  "This account isn't in your Countersign directory. A name and a picture prove nothing: check that " +
  "it is the person's company account before you change anything.";

export const NOT_IN_DIRECTORY_TITLE = "Can't be verified in Countersign";
export const NOT_IN_DIRECTORY_TEXT =
  "This requester isn't in your directory, so Countersign can't collect enough proof. Add them " +
  'to the directory, or withdraw the check and handle it outside Countersign.';

/**
 * D47 (open item 18): a requester missing from a directory the site keeps has no manager or
 * number on file, so only the owner check can be collected and the tier needs two factor types.
 * The panel says so on an open check instead of leaving a dead end unexplained. The signal
 * scores points when the directory has rows and the requester has none, and for a help center
 * account while the directory is empty (D78).
 */
export function showNotInDirectory(input: {
  status: CheckStatus;
  signals: readonly { key: string; points: number }[];
}): boolean {
  return (
    input.status === 'open' &&
    input.signals.some((s) => s.key === REQUESTER_NOT_IN_DIRECTORY_KEY && s.points > 0)
  );
}

/** A check no further action can verify, or one already verified: nothing is left to enter. */
export function isFinalCheck(status: CheckStatus): boolean {
  return status !== 'open';
}

/**
 * The factor table's "Attempts left" cell. Like "Expires", it shows "-" once the factor is
 * finished (denied, voided by a withdraw or a cancel, expired, passed), because no code can be
 * entered for it. A locked factor keeps 0: that is why it locked.
 */
export function attemptsLeftText(f: {
  status: FactorStatus;
  attemptsLeft: number;
  codeExpiresAtMs: number | null;
  formatClock: (ms: number) => string;
}): string {
  switch (f.status) {
    case 'code_issued':
      return f.codeExpiresAtMs
        ? `${f.attemptsLeft} (code expires ${f.formatClock(f.codeExpiresAtMs)})`
        : String(f.attemptsLeft);
    case 'awaiting_owner':
      return String(f.attemptsLeft);
    case 'locked':
      return '0';
    default:
      return '-';
  }
}

export interface PanelControlsInput {
  checkStatus: CheckStatus;
  /** The request is in Jira's Done category (Resolved, Canceled, Closed): read-only (1.1.3). */
  requestDone: boolean;
  /** The server would let an owner check start now. */
  startAllowed: boolean;
  /** An owner check is waiting for the owner or has a code issued. */
  ownerFactorWaiting: boolean;
  canCancelOwnerCheck: boolean;
  canWithdraw: boolean;
  /** Step 4: a manager is on file and the viewer may send to them (not the manager). */
  approvalOffered?: boolean;
  canCancelApproval?: boolean;
  /** Step 5: the Callback section is ready or retry (a number on file, an attempt left). */
  callbackOffered?: boolean;
}

export interface PanelControls {
  readOnly: boolean;
  showStart: boolean;
  showCodeEntry: boolean;
  showCancel: boolean;
  showWithdraw: boolean;
  /** "Send manager approval" (disabled with the server's reason when it can't be sent now). */
  showApprovalSend: boolean;
  showApprovalCancel: boolean;
  /** Step 5: Reveal number, the outcome and Record. */
  showCallbackActions: boolean;
  /** "Caller can't sign in" and its Clear: only on an open check. */
  showCantSignIn: boolean;
}

/**
 * Which controls the agent panel shows (1.1.3). On a finished request nothing can be changed, so
 * no control is shown. Code entry also needs an owner check that a code can come from: one that
 * is waiting, or one that can still be sent. After the owner check passed, or with both used
 * and none waiting, there is nothing to type a code for.
 */
export function panelControls(input: PanelControlsInput): PanelControls {
  if (input.requestDone) {
    return {
      readOnly: true,
      showStart: false,
      showCodeEntry: false,
      showCancel: false,
      showWithdraw: false,
      showApprovalSend: false,
      showApprovalCancel: false,
      showCallbackActions: false,
      showCantSignIn: false,
    };
  }
  return {
    readOnly: false,
    showStart: true,
    showCodeEntry:
      !isFinalCheck(input.checkStatus) && (input.ownerFactorWaiting || input.startAllowed),
    showCancel: input.canCancelOwnerCheck,
    showWithdraw: input.canWithdraw,
    showApprovalSend: input.approvalOffered === true,
    showApprovalCancel: input.canCancelApproval === true,
    showCallbackActions: input.callbackOffered === true,
    showCantSignIn: input.checkStatus === 'open',
  };
}

/** The panel's banner on a finished request, and the server's refusal of any action on it. */
export function readOnlyText(statusName: string | null): string {
  return `This request is ${statusName ?? 'finished'}, so the Countersign panel is read-only. The ledger below is the record.`;
}

export function refusedOnDoneText(statusName: string | null): string {
  return `This request is ${statusName ?? 'finished'}, so nothing can be changed in the Countersign panel. The ledger is the record.`;
}

export type PanelAction =
  | 'start'
  | 'code'
  | 'cancel'
  | 'withdraw'
  | 'approval_send'
  | 'approval_cancel'
  | 'cant_sign_in'
  | 'callback_reveal'
  | 'callback_record'
  | 'report'
  | 'caller_number'
  | 'vouch_send'
  | 'vouch_cancel';

/** The red banner's title on a denied check, by what denied it (step 6: every kind has one). */
export const DENIED_TITLES: Record<DeniedBy, string> = {
  owner: "The owner said this wasn't them",
  manager: 'The manager rejected this request',
  teammate: 'A teammate asked to vouch for the requester rejected this request',
  callback: "On a callback to their number on file, the person said they didn't ask for this",
  report: 'An agent reported this request as a possible impersonation',
};

/**
 * Whether the message from the agent's last action still belongs on screen. While the check is
 * open, it does. Once it is final, only a message from the action that can have finished it is
 * kept (a code that verified or locked the check, a withdraw); "Owner check sent" and older
 * messages are stale and hidden.
 *
 * A successful "Owner check sent" names its factor. Once that factor is no longer waiting
 * (expired, cancelled, passed, locked, denied), the message is stale too (1.1.3). A factor the
 * panel hasn't loaded yet (null) keeps the message.
 */
export function keepActionResult(
  action: PanelAction | null,
  status: CheckStatus,
  startedFactorStatus: FactorStatus | null = null,
): boolean {
  const started = action === 'start' || action === 'approval_send' || action === 'vouch_send';
  if (started && startedFactorStatus !== null && !isActiveFactor(startedFactorStatus)) {
    return false;
  }
  if (!isFinalCheck(status)) return true;
  if (action === 'code') return status === 'verified' || status === 'locked';
  if (action === 'withdraw') return status === 'withdrawn';
  // Step 5: a recorded callback can verify the check, or deny it ("didn't ask").
  if (action === 'callback_record') return status === 'verified' || status === 'denied';
  // Step 6: Report impersonation denies the check, so its message stays.
  if (action === 'report') return status === 'denied';
  return false;
}

/** What the panel polls on: only what can change without the agent acting in the panel. */
export interface PollFacts {
  kind: string;
  checkStatus?: CheckStatus;
  requestDone?: boolean;
  anyFactorActive?: boolean;
  responseInProgress?: boolean;
}

/**
 * Item 1 (D70): the panel polls while scoring or the database upgrade is pending, and for as
 * long as a check is open on a request that isn't done: a Rovo tool, a help-center answer or the
 * response can change it at any time. A verified, denied, locked or withdrawn check, or a done
 * request, stops it, unless a factor still waits or the response is still running.
 */
export function shouldPoll(f: PollFacts): boolean {
  if (f.kind === 'assessing' || f.kind === 'upgrade_pending') return true;
  if (f.kind !== 'check') return false;
  if (f.anyFactorActive || f.responseInProgress) return true;
  return f.checkStatus === 'open' && f.requestDone !== true;
}

export const POLL_FAST_MS = 5000;
export const POLL_SLOW_MS = 15000;
export const POLL_FAST_FOR_MS = 60 * 1000;
/** Polling stops 10 minutes after it started; any action in the panel starts the 10 minutes again. */
export const POLL_LIMIT_MS = 10 * 60 * 1000;

/** The next poll's delay, or null once the 10 minutes are up. */
export function pollDelay(elapsedMs: number): number | null {
  if (elapsedMs > POLL_LIMIT_MS) return null;
  return elapsedMs < POLL_FAST_FOR_MS ? POLL_FAST_MS : POLL_SLOW_MS;
}
