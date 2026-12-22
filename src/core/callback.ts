// The callback to the number on file (step 5; D23, D34, D35, D41, D48). Pure: who may reveal the
// number and record an outcome, the agent panel's section, and the wording. The agent calls the
// number on file, never one the caller offers, and records what happened. A confirmed callback
// is a medium factor; "didn't ask" denies the check like "This wasn't me"; "not reached" uses one
// of the two attempts and is never proof. No crypto here: the agent panel imports this module, and
// a UI Kit bundle has no Node crypto. The reveal token's tag is in callbackTag.ts (server only).
import { SETUP_PAGE_NAME } from './adminPages';
import { nextSlot } from './approval';
import { CALLBACK_TYPE, isApprovalType, type CheckStatus, type FactorStatus } from './types';

/** Two attempts per check, like the other factors. */
export const MAX_CALLBACKS = 2;

/** A reveal lets this agent record an outcome for one hour (decision 4), enforced in code. */
export const REVEAL_WINDOW_MS = 60 * 60 * 1000;

export type CallbackOutcome = 'confirmed' | 'denied' | 'not_reached';
export const CALLBACK_OUTCOMES: readonly CallbackOutcome[] = ['confirmed', 'denied', 'not_reached'];

export function isCallbackOutcome(value: unknown): value is CallbackOutcome {
  return typeof value === 'string' && (CALLBACK_OUTCOMES as readonly string[]).includes(value);
}

export type CallbackRefusal =
  | 'no_caller'
  | 'no_subject'
  | 'self'
  | 'check_verified'
  | 'check_denied'
  | 'check_locked'
  | 'check_withdrawn'
  | 'check_closed'
  | 'no_row'
  | 'no_number'
  | 'is_manager'
  | 'is_approver'
  | 'passed'
  | 'all_used'
  | 'no_reveal'
  | 'number_changed'
  | 'attestation_missing'
  | 'bad_outcome'
  | 'slot_taken'
  | 'unreadable';

export const NO_ROW_MESSAGE =
  "Callback isn't available: this person isn't in the Countersign directory.";
export const NO_NUMBER_MESSAGE =
  "Callback isn't available: this person has no number in the Countersign directory. A Jira " +
  `admin can add one on ${SETUP_PAGE_NAME}, under Directory.`;
export const IS_MANAGER_MESSAGE =
  "You are this person's manager on file, so another agent must make the callback.";

const MESSAGES: Record<CallbackRefusal, string> = {
  no_caller: "Countersign couldn't tell who you are. Reload the page and try again.",
  no_subject: 'This check has no recorded requester, so no callback can be made.',
  self: "You can't verify your own request. Ask another agent.",
  check_verified: 'This request is already verified.',
  check_denied: 'This request was denied. It can only be cancelled.',
  check_locked: 'The check is locked. Withdraw the check with a reason, then cancel the request.',
  check_withdrawn: 'The check was withdrawn.',
  check_closed: 'This check is closed.',
  no_row: NO_ROW_MESSAGE,
  no_number: NO_NUMBER_MESSAGE,
  is_manager: IS_MANAGER_MESSAGE,
  is_approver:
    'You were asked to approve this request as the manager, so another agent must make the callback.',
  passed: 'The callback has already been confirmed.',
  all_used: `Both callback attempts for this request have been used (${MAX_CALLBACKS} in total).`,
  no_reveal: 'Reveal the number on file and call it before recording the outcome.',
  number_changed:
    'The number on file changed after you revealed it. Reveal it again and call the new number.',
  attestation_missing:
    "Tick both boxes to record a confirmed callback. If you can't, choose another outcome.",
  bad_outcome: 'Choose what happened on the call.',
  slot_taken: 'Someone else just recorded a callback on this request. Refresh and try again.',
  unreadable:
    "The number on file can't be read. Ask a Jira admin to import this person's number again.",
};

export function callbackRefusalMessage(reason: CallbackRefusal): string {
  return MESSAGES[reason];
}

/**
 * Refusals that are attempts to break a rule, written to the ledger as callback.refused. The
 * others answer a stale panel, a state the panel already shows, or a box the panel won't let
 * through; the subject's own attempt is ledgered by guardVerifier (D23).
 */
export function isLedgeredRefusal(reason: CallbackRefusal): boolean {
  return (
    reason === 'is_manager' ||
    reason === 'is_approver' ||
    reason === 'no_reveal' ||
    reason === 'number_changed'
  );
}

type Refused = { ok: false; reason: CallbackRefusal; message: string };

function refuse(reason: CallbackRefusal): Refused {
  return { ok: false, reason, message: MESSAGES[reason] };
}

export interface CallbackFactorFacts {
  type: string;
  status: FactorStatus;
  slot: number | null;
  /** Approvals only: who was asked to approve (D34). */
  approverAccountId?: string | null;
}

export interface CallbackFacts {
  agentAccountId: string | null;
  subjectAccountId: string | null;
  /** The subject's directory row now; null without one. */
  entry: { managerAccountId: string | null; hasNumber: boolean } | null;
  /** D23-demo: one judge may play every part. Step 12's demo data only. */
  demo: boolean;
  checkStatus: CheckStatus;
  /** Every factor on the check. */
  factors: readonly CallbackFactorFacts[];
}

function closedRefusal(status: CheckStatus): Refused | null {
  switch (status) {
    case 'open':
      return null;
    case 'verified':
      return refuse('check_verified');
    case 'denied':
      return refuse('check_denied');
    case 'locked':
      return refuse('check_locked');
    case 'withdrawn':
      return refuse('check_withdrawn');
    default:
      return refuse('check_closed');
  }
}

/**
 * D34 and decision 5: the person who approves for the subject (the manager on file, or anyone
 * this check asked to approve) may not also make the callback. Manager approval and the
 * callback must come from different people.
 */
function isApproverOf(f: CallbackFacts): 'is_manager' | 'is_approver' | null {
  if (f.demo || !f.agentAccountId) return null;
  if (f.entry?.managerAccountId && f.entry.managerAccountId === f.agentAccountId) {
    return 'is_manager';
  }
  const asked = f.factors.some(
    (x) =>
      isApprovalType(x.type) && !!x.approverAccountId && x.approverAccountId === f.agentAccountId,
  );
  return asked ? 'is_approver' : null;
}

/** Whether this agent may see the number on file now, and the slot a record would use. */
export function canRevealCallback(f: CallbackFacts): { ok: true; slot: number } | Refused {
  if (!f.agentAccountId) return refuse('no_caller');
  if (!f.subjectAccountId) return refuse('no_subject');
  if (f.agentAccountId === f.subjectAccountId) return refuse('self');
  // A denied factor denies the check even before its row catches up (finding 3).
  if (f.factors.some((x) => x.status === 'denied')) return refuse('check_denied');
  const closed = closedRefusal(f.checkStatus);
  if (closed) return closed;
  if (!f.entry) return refuse('no_row');
  if (!f.entry.hasNumber) return refuse('no_number');
  const approver = isApproverOf(f);
  if (approver) return refuse(approver);
  const mine = f.factors.filter((x) => x.type === CALLBACK_TYPE);
  if (mine.some((x) => x.status === 'passed')) return refuse('passed');
  const slot = nextSlot(CALLBACK_TYPE, f.factors, MAX_CALLBACKS);
  if (slot === null) return refuse('all_used');
  return { ok: true, slot };
}

export interface RecordFacts extends CallbackFacts {
  outcome: CallbackOutcome;
  /** This agent's last reveal on this check (KVS), or null. */
  reveal: { numberTag: string; atMs: number } | null;
  /** The tag of the number on file now (numberTag); null when there is none. */
  currentTag: string | null;
  nowMs: number;
  /** Checked on the server for "confirmed"; the boxes on screen are never trusted. */
  attestations: { calledNumberOnFile: boolean; personAsked: boolean };
}

/**
 * Whether this agent may record this outcome now. Every outcome needs a reveal of the current
 * number by this agent on this check in the last hour (decision 4); "confirmed" also needs both
 * attestations. "Didn't ask" needs no box, like "This wasn't me" (decision 7).
 */
export function canRecordCallback(f: RecordFacts): { ok: true; slot: number } | Refused {
  if (!isCallbackOutcome(f.outcome)) return refuse('bad_outcome');
  const base = canRevealCallback(f);
  if (!base.ok) return base;
  if (!f.reveal || f.nowMs - f.reveal.atMs > REVEAL_WINDOW_MS || f.nowMs < f.reveal.atMs) {
    return refuse('no_reveal');
  }
  if (f.currentTag === null || f.reveal.numberTag !== f.currentTag) {
    return refuse('number_changed');
  }
  if (
    f.outcome === 'confirmed' &&
    (f.attestations.calledNumberOnFile !== true || f.attestations.personAsked !== true)
  ) {
    return refuse('attestation_missing');
  }
  return base;
}

/** What the agent attests for a confirmed callback, as stored in the ledger. */
export const ATTESTED = ['called_number_on_file', 'person_asked'] as const;

// ---------- wording ----------

export const CALLBACK_INSTRUCTION = 'Call the number shown here, never one the caller offers.';
export const ATTEST_CALLED_TEXT =
  'I called the number on file shown here, not one the caller gave.';
export const ATTEST_ASKED_TEXT = 'The person confirmed they asked for this.';

export const OUTCOME_LABELS: Record<CallbackOutcome, string> = {
  confirmed: 'Confirmed: they asked for this',
  denied: "Said they didn't ask for this",
  not_reached: 'Not reached',
};

export function recordedText(outcome: CallbackOutcome, attemptsLeft: number): string {
  switch (outcome) {
    case 'confirmed':
      return 'Callback recorded: the person confirmed they asked for this.';
    case 'denied':
      return "Callback recorded: the person didn't ask for this. Treat the caller as a possible impersonator. The request can only be cancelled.";
    case 'not_reached':
      return attemptsLeft > 0
        ? 'Callback recorded: not reached. You can try once more.'
        : 'Callback recorded: not reached. Both callback attempts are used.';
  }
}

// ---------- the agent panel's Callback section ----------

export type CallbackSectionKind =
  | 'unavailable_no_row'
  | 'unavailable_no_number'
  | 'viewer_is_manager' // the manager on file, or someone asked to approve this check
  | 'ready'
  | 'retry' // one attempt not reached, one left
  | 'confirmed'
  | 'denied'
  | 'all_used';

export interface CallbackSection {
  kind: CallbackSectionKind;
  used: number;
}

export function callbackSection(input: CallbackFacts): CallbackSection {
  const mine = input.factors.filter((f) => f.type === CALLBACK_TYPE);
  const used = mine.filter((f) => f.slot !== null).length;
  const out = (kind: CallbackSectionKind): CallbackSection => ({ kind, used });
  if (mine.some((f) => f.status === 'passed')) return out('confirmed');
  if (mine.some((f) => f.status === 'denied')) return out('denied');
  if (!input.entry) return out('unavailable_no_row');
  if (!input.entry.hasNumber) return out('unavailable_no_number');
  if (isApproverOf(input)) return out('viewer_is_manager');
  if (used >= MAX_CALLBACKS) return out('all_used');
  return out(used > 0 ? 'retry' : 'ready');
}

/** "1 of 2 callback attempts used." */
export function attemptsText(used: number): string {
  return `${used} of ${MAX_CALLBACKS} callback attempts used.`;
}
