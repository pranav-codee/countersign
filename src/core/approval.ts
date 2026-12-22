// Approval factors (step 4; D33 to D35, D23, D23-demo). Manager approval is the first type; the
// teammate vouch (Phase 3, D60) is the second, with the same rules plus its own. Pure: the separation rules, what the
// approver's portal panel shows, the agent panel's section, and the wording. No code is involved:
// an approval counts because the expected signed-in account makes it inside Countersign's
// interface, checked on the server. Comments never count.
import { SETUP_PAGE_NAME } from './adminPages';
import {
  isActiveFactor,
  isApprovalType,
  type ApprovalType,
  type Category,
  type CheckStatus,
  type FactorStatus,
} from './types';

/** At most two of each approval type per check, like owner checks. */
export const MAX_APPROVALS_PER_TYPE = 2;

export type ApprovalRefusal =
  | 'no_caller'
  | 'no_subject'
  | 'self'
  | 'check_verified'
  | 'check_denied'
  | 'check_locked'
  | 'check_withdrawn'
  | 'no_manager'
  | 'approver_is_subject'
  | 'approver_is_sender'
  | 'approver_is_creator'
  | 'approver_is_callback_agent'
  | 'waiting'
  | 'passed'
  | 'all_used'
  | 'not_approval'
  | 'not_approver'
  | 'not_waiting'
  | 'check_closed'
  | 'expired'
  | 'manager_changed'
  | 'attestation_missing'
  // D60: the teammate vouch's own rules.
  | 'no_pick'
  | 'not_on_shortlist'
  | 'approver_is_manager'
  | 'approver_gave_other_factor';

/** D35, without promising anything this build doesn't have. */
export const NO_MANAGER_MESSAGE =
  "Manager approval isn't available: this person has no manager in the Countersign directory. " +
  `A Jira admin can add one on ${SETUP_PAGE_NAME}, under Directory.`;

export const VIEWER_IS_MANAGER_MESSAGE =
  "You are this person's manager on file. Another agent must send the manager approval, and you " +
  'approve it in the help center.';

const MESSAGES: Record<ApprovalRefusal, string> = {
  no_caller: "Countersign couldn't tell who you are. Reload the page and try again.",
  no_subject: 'This check has no recorded requester, so no manager approval can be sent.',
  self: "You can't verify your own request. Ask another agent.",
  check_verified: 'This request is already verified.',
  check_denied: 'This request was denied. It can only be cancelled.',
  check_locked: 'The check is locked. Withdraw the check with a reason, then cancel the request.',
  check_withdrawn: 'The check was withdrawn.',
  no_manager: NO_MANAGER_MESSAGE,
  approver_is_subject:
    'The manager on file is the person themselves. Ask a Jira admin to fix the directory.',
  approver_is_sender: VIEWER_IS_MANAGER_MESSAGE,
  approver_is_creator:
    "The manager on file raised this request for the caller, so they can't also approve it.",
  approver_is_callback_agent:
    "The manager on file recorded a callback on this request, so they can't also approve it.",
  waiting: 'A manager approval is already waiting for the manager.',
  passed: 'The manager has already approved this request.',
  all_used: `Both manager approvals for this request have been used (${MAX_APPROVALS_PER_TYPE} in total).`,
  not_approval: 'This request is not an approval.',
  not_approver: 'Only the person this approval was sent to can answer it.',
  not_waiting: 'This approval has already been answered or closed. Reload the page.',
  check_closed: 'This request is closed. Nothing is needed.',
  expired: 'This approval has expired. The help desk can send a new one.',
  manager_changed:
    "You're no longer this person's manager in the Countersign directory, so this approval was cancelled.",
  attestation_missing: "Tick both boxes to approve. If you can't, choose Reject.",
  no_pick: 'Choose a teammate from the list.',
  not_on_shortlist:
    "That person isn't on the teammate shortlist Countersign can see for you now. Refresh the panel and choose again.",
  approver_is_manager:
    "That teammate is the requester's manager on file. Use the manager approval for them instead.",
  approver_gave_other_factor:
    'That person is already giving another approval on this request. Each factor must come from a different person.',
};

/** The vouch's wording where the manager's doesn't fit. Everything else is shared. */
const TEAMMATE_MESSAGES: Partial<Record<ApprovalRefusal, string>> = {
  no_subject: 'This check has no recorded requester, so no vouch request can be sent.',
  approver_is_subject: "The requester can't vouch for themselves.",
  approver_is_sender: "You can't vouch for a request you are working. Choose someone else.",
  approver_is_creator:
    "That teammate raised this request for the caller, so they can't vouch for it.",
  approver_is_callback_agent:
    "That teammate recorded a callback on this request, so they can't also vouch for it.",
  waiting: 'A vouch request is already waiting for a teammate.',
  passed: 'A teammate has already vouched for this request.',
  all_used: `Both vouch requests for this request have been used (${MAX_APPROVALS_PER_TYPE} in total).`,
  expired: 'This vouch request has expired. The help desk can send a new one.',
};

export function refusalMessage(
  reason: ApprovalRefusal,
  type: ApprovalType = 'manager_approval',
): string {
  return (type === 'teammate_vouch' ? TEAMMATE_MESSAGES[reason] : undefined) ?? MESSAGES[reason];
}

export type ApprovalVerdict =
  | { ok: true; approverAccountId: string; slot: number }
  | { ok: false; reason: ApprovalRefusal; message: string };

type Refused = { ok: false; reason: ApprovalRefusal; message: string };

function refuse(reason: ApprovalRefusal, type: ApprovalType = 'manager_approval'): Refused {
  return { ok: false, reason, message: refusalMessage(reason, type) };
}

/**
 * D60: the people already giving another approval on this check: approvers of the other
 * approval type's factors that wait or passed. Each factor must come from a different person.
 */
export function otherApproverIds(
  type: ApprovalType,
  factors: readonly { type: string; status: FactorStatus; approverAccountId: string | null }[],
): string[] {
  return [
    ...new Set(
      factors
        .filter(
          (f) =>
            f.type !== type &&
            isApprovalType(f.type) &&
            (f.status === 'passed' || isActiveFactor(f.status)) &&
            f.approverAccountId !== null,
        )
        .map((f) => f.approverAccountId as string),
    ),
  ];
}

export interface ApprovalFactorFacts {
  type: string;
  status: FactorStatus;
  /** Null for a send that failed: its slot was released. */
  slot: number | null;
}

export interface SendFacts {
  agentAccountId: string | null;
  subjectAccountId: string | null;
  /** The subject's manager in the directory now; null without a row or a manager (D35). */
  managerAccountId: string | null;
  /** Who raised the original request for the caller (D34, Q2: "requesting agent" means both). */
  requestCreatorId: string | null;
  /** Agents who recorded a callback on this check (step 5); empty until then. */
  callbackAgentIds: readonly string[];
  /** D23-demo: one judge may play agent and manager. Set by step 12's demo data only. */
  demo: boolean;
  checkStatus: CheckStatus;
  /** Every factor on the check. */
  factors: readonly ApprovalFactorFacts[];
  /** D60: approvers of the other approval type (otherApproverIds). */
  otherApproverIds?: readonly string[];
}

function checkClosedRefusal(status: CheckStatus): Refused | null {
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
 * The first free slot of this type, or null when all are used. Failed sends free theirs. Shared
 * by approvals and callbacks (step 5): the unique (check, type, slot) index guards both.
 */
export function nextSlot(
  type: string,
  factors: readonly ApprovalFactorFacts[],
  max: number,
): number | null {
  const used = new Set(
    factors.filter((f) => f.type === type && f.slot !== null).map((f) => f.slot),
  );
  for (let s = 1; s <= max; s += 1) if (!used.has(s)) return s;
  return null;
}

export function nextApprovalSlot(
  type: string,
  factors: readonly ApprovalFactorFacts[],
): number | null {
  return nextSlot(type, factors, MAX_APPROVALS_PER_TYPE);
}

/** The separation rules for sending a manager approval (STEP4-PLAN section 5.2). */
export function canSendApproval(f: SendFacts): ApprovalVerdict {
  if (!f.agentAccountId) return refuse('no_caller');
  if (!f.subjectAccountId) return refuse('no_subject');
  if (f.agentAccountId === f.subjectAccountId) return refuse('self');
  // A denied factor denies the check even before its row catches up (finding 3).
  if (f.factors.some((x) => x.status === 'denied')) return refuse('check_denied');
  const closed = checkClosedRefusal(f.checkStatus);
  if (closed) return closed;
  const manager = f.managerAccountId;
  if (!manager) return refuse('no_manager');
  if (manager === f.subjectAccountId) return refuse('approver_is_subject');
  if (!f.demo) {
    if (manager === f.agentAccountId) return refuse('approver_is_sender');
    if (manager === f.requestCreatorId) return refuse('approver_is_creator');
    if (f.callbackAgentIds.includes(manager)) return refuse('approver_is_callback_agent');
  }
  if (f.otherApproverIds?.includes(manager)) return refuse('approver_gave_other_factor');
  const mine = f.factors.filter((x) => x.type === 'manager_approval');
  if (mine.some((x) => isActiveFactor(x.status))) return refuse('waiting');
  if (mine.some((x) => x.status === 'passed')) return refuse('passed');
  const slot = nextApprovalSlot('manager_approval', f.factors);
  if (slot === null) return refuse('all_used');
  return { ok: true, approverAccountId: manager, slot };
}

/** D60: sending a teammate vouch. The shortlist is the server's own re-run, never the client's. */
export interface VouchSendFacts {
  agentAccountId: string | null;
  subjectAccountId: string | null;
  pickAccountId: string | null;
  /** The account ids on the shortlist the server just built as this agent. */
  shortlist: readonly string[];
  managerOnFile: string | null;
  requestCreatorId: string | null;
  callbackAgentIds: readonly string[];
  otherApproverIds: readonly string[];
  checkStatus: CheckStatus;
  factors: readonly ApprovalFactorFacts[];
}

const VOUCH = 'teammate_vouch' as const;

/**
 * The separation rules for a vouch: step 4's, plus "on the shortlist", "not the manager on
 * file" and "not giving another approval". No demo exception: a vouch is never one person
 * playing two parts.
 */
export function canSendVouch(f: VouchSendFacts): ApprovalVerdict {
  if (!f.agentAccountId) return refuse('no_caller', VOUCH);
  if (!f.subjectAccountId) return refuse('no_subject', VOUCH);
  if (f.agentAccountId === f.subjectAccountId) return refuse('self', VOUCH);
  if (f.factors.some((x) => x.status === 'denied')) return refuse('check_denied', VOUCH);
  const closed = checkClosedRefusal(f.checkStatus);
  if (closed) return closed;
  const pick = f.pickAccountId;
  if (!pick) return refuse('no_pick', VOUCH);
  if (pick === f.subjectAccountId) return refuse('approver_is_subject', VOUCH);
  if (pick === f.agentAccountId) return refuse('approver_is_sender', VOUCH);
  if (!f.shortlist.includes(pick)) return refuse('not_on_shortlist', VOUCH);
  if (pick === f.managerOnFile) return refuse('approver_is_manager', VOUCH);
  if (pick === f.requestCreatorId) return refuse('approver_is_creator', VOUCH);
  if (f.callbackAgentIds.includes(pick)) return refuse('approver_is_callback_agent', VOUCH);
  if (f.otherApproverIds.includes(pick)) return refuse('approver_gave_other_factor', VOUCH);
  const mine = f.factors.filter((x) => x.type === VOUCH);
  if (mine.some((x) => isActiveFactor(x.status))) return refuse('waiting', VOUCH);
  if (mine.some((x) => x.status === 'passed')) return refuse('passed', VOUCH);
  const slot = nextApprovalSlot(VOUCH, f.factors);
  if (slot === null) return refuse('all_used', VOUCH);
  return { ok: true, approverAccountId: pick, slot };
}

export interface AnswerFacts {
  action: 'approve' | 'reject';
  viewerAccountId: string | null;
  factor: {
    type: string;
    status: FactorStatus;
    approverAccountId: string | null;
    sentByAccountId: string | null;
    expiresAtMs: number | null;
  };
  subjectAccountId: string | null;
  managerOnFile: string | null;
  requestCreatorId: string | null;
  callbackAgentIds: readonly string[];
  demo: boolean;
  checkStatus: CheckStatus;
  nowMs: number;
  /** D34's two questions. Checked on the server; the button state is never trusted. */
  attestations: { spokeDirectly: boolean; subjectAsked: boolean };
  /** D60: approvers of the other approval type (otherApproverIds). */
  otherApproverIds?: readonly string[];
}

/**
 * Whether the viewer may answer this approval now. Reject only needs the viewer to be the
 * approver of a waiting approval on an open check, sent to the manager still on file; Approve
 * also needs the separation rules and both attestations.
 */
export function canAnswerApproval(a: AnswerFacts): { ok: true } | Refused {
  const type = a.factor.type;
  if (!isApprovalType(type)) return refuse('not_approval');
  const approver = a.factor.approverAccountId;
  if (!a.viewerAccountId || !approver || a.viewerAccountId !== approver) {
    return refuse('not_approver', type);
  }
  if (a.factor.status !== 'awaiting_approver') return refuse('not_waiting', type);
  if (a.checkStatus !== 'open') return refuse('check_closed', type);
  if (a.factor.expiresAtMs !== null && a.nowMs > a.factor.expiresAtMs) {
    return refuse('expired', type);
  }
  // Q3: a manager approval belongs to the manager still on file. A vouch has no such tie.
  if (type === 'manager_approval' && a.managerOnFile !== approver) return refuse('manager_changed');
  if (approver === a.subjectAccountId) return refuse('approver_is_subject', type);
  if (a.action === 'reject') return { ok: true };
  // D23-demo relaxes the manager's separation only; a vouch never has a demo exception.
  if (!a.demo || type === 'teammate_vouch') {
    if (approver === a.factor.sentByAccountId) return refuse('approver_is_sender', type);
    if (approver === a.requestCreatorId) return refuse('approver_is_creator', type);
    if (a.callbackAgentIds.includes(approver)) return refuse('approver_is_callback_agent', type);
  }
  if (type === 'teammate_vouch' && approver === a.managerOnFile) {
    return refuse('approver_is_manager', type);
  }
  if (a.otherApproverIds?.includes(approver)) return refuse('approver_gave_other_factor', type);
  if (a.attestations.spokeDirectly !== true || a.attestations.subjectAsked !== true) {
    return refuse('attestation_missing', type);
  }
  return { ok: true };
}

/** The attested facts as stored in the ledger. */
export const ATTESTED = ['spoke_directly', 'subject_asked'] as const;

// ---------- wording ----------

/** The internal note on an approval request that was raised but couldn't be linked. */
export const APPROVAL_ORPHAN_NOTE =
  'Countersign could not finish setting up this approval request, so it has been cancelled. ' +
  'It needs no action. The agent can send a new manager approval from the original request.';

/**
 * D53: Jira refused to raise the approval's request because the manager on file lacks the Jira
 * Service Management customer role. The callback is offered only when this build has it.
 */
export function customerRoleRefusalMessage(callbackAvailable: boolean): string {
  const text =
    "Jira won't let Countersign raise a request for the manager on file: they need the Jira " +
    'Service Management customer role, which only an org admin can grant. Ask an admin to grant ' +
    "it, then send again. This attempt doesn't count as one of the two.";
  return callbackAvailable ? `${text} Meanwhile, use the callback.` : text;
}

/** D53 for a vouch: the teammate lacks the customer role. */
export function vouchCustomerRoleRefusalMessage(callbackAvailable: boolean): string {
  const text =
    "Jira won't let Countersign raise a request for that teammate: they need the Jira Service " +
    'Management customer role, which only an org admin can grant. Choose another teammate, or ask ' +
    "an admin to grant it. This attempt doesn't count as one of the two.";
  return callbackAvailable ? `${text} Meanwhile, use the callback.` : text;
}

export const APPROVED_TEXT = 'Thanks. The help desk can continue.';
export const REJECTED_TEXT = "Thanks, we've stopped this request.";

/** Refusals that answer a stale page rather than a rule: not worth a ledger entry. */
export function isStaleRefusal(reason: ApprovalRefusal): boolean {
  return reason === 'not_waiting' || reason === 'check_closed' || reason === 'expired';
}

/** The approval's confirmation request in Jira: no names, no reason, nothing to copy. */
export function approvalRequestText(sourceIssueKey: string): { summary: string; field: string } {
  return {
    summary: `Countersign: your approval is needed (${sourceIssueKey})`,
    field: `Countersign asks you to approve help desk request ${sourceIssueKey}. Open this request in the help center to answer.`,
  };
}

/** What the help desk was asked to do, about someone else: "reset Olivia Owner's password". */
export function approvalAction(category: Category, name: string): string {
  switch (category) {
    case 'authentication_reset':
      return `reset ${name}'s password or MFA`;
    case 'access_grant':
      return `give ${name} new access`;
    case 'device_change':
      return `change a device or address on ${name}'s account`;
    case 'money_movement':
      return `change ${name}'s bank or payment details`;
    case 'other':
      return `make a sensitive change for ${name}`;
  }
}

export interface ApprovalQuestion {
  heading: string;
  body: string;
  spokeDirectly: string;
  subjectAsked: string;
}

/**
 * D34's question to the approver: the manager, or a teammate asked to vouch (D60). The name is
 * read on the server and never stored or logged.
 */
export function approvalQuestion(input: {
  type: ApprovalType;
  subjectName: string | null;
  category: Category;
  requestKey: string;
}): ApprovalQuestion {
  const known = input.subjectName?.trim() || null;
  const name = known ?? 'your team member';
  const who = known ?? 'them';
  const opening =
    input.type === 'teammate_vouch'
      ? `You're on a team with ${known ?? 'this person'}, so the help desk asked you to vouch for them. `
      : '';
  return {
    heading: `Approve a help-desk request for ${name}?`,
    body:
      opening +
      `The help desk has a request to ${approvalAction(input.category, name)} (request ${input.requestKey}). ` +
      `Before you approve, speak to ${who} yourself, over a channel you already trust: in person, ` +
      "a video call, or a number you already had for them. Don't use a number the caller gave you.",
    spokeDirectly: `I spoke to ${who} myself, over a channel I trust.`,
    subjectAsked: `${known ?? 'They'} told me they asked the help desk for this.`,
  };
}

// ---------- the approver's portal panel ----------

export type ApprovalPortalView =
  | 'approve' // the approver, while it waits
  | 'waiting' // anyone else, while it waits
  | 'done_approved'
  | 'done_rejected'
  | 'expired'
  | 'void'
  | 'closed';

export interface ApprovalViewFacts {
  viewerAccountId: string | null | undefined;
  approverAccountId: string | null;
  factorStatus: FactorStatus;
  checkStatus: CheckStatus;
  expiresAtMs: number | null;
  nowMs: number;
}

/** What the approval's portal panel shows. Only the approver ever sees the question. */
export function approvalView(f: ApprovalViewFacts): ApprovalPortalView {
  const isApprover = !!f.viewerAccountId && f.viewerAccountId === f.approverAccountId;
  const active = isActiveFactor(f.factorStatus);
  const checkOpen = f.checkStatus === 'open';
  if (!isApprover) return active && checkOpen ? 'waiting' : 'closed';
  if (active && !checkOpen) return 'closed';
  switch (f.factorStatus) {
    case 'awaiting_approver':
      return f.expiresAtMs !== null && f.nowMs > f.expiresAtMs ? 'expired' : 'approve';
    case 'passed':
      return 'done_approved';
    case 'denied':
      return 'done_rejected';
    case 'expired':
      return 'expired';
    case 'void':
      return 'void';
    default:
      return 'closed';
  }
}

/** The approval panel's text for every view but the question itself. */
export function approvalViewText(
  view: ApprovalPortalView,
  isApprover: boolean,
  type: ApprovalType = 'manager_approval',
): string {
  switch (view) {
    case 'approve':
      return '';
    case 'waiting':
      return type === 'teammate_vouch'
        ? 'Waiting for the teammate to respond.'
        : 'Waiting for the manager to respond.';
    case 'done_approved':
      return APPROVED_TEXT;
    case 'done_rejected':
      return REJECTED_TEXT;
    case 'expired':
      return 'This approval has expired. The help desk can send a new one if needed.';
    case 'void':
      return 'This approval was cancelled. Nothing is needed.';
    case 'closed':
      return isApprover ? 'This request is closed.' : 'This check is closed.';
  }
}

// ---------- the agent panel's Manager approval section ----------

export type ApprovalSectionKind =
  | 'unavailable' // no manager on file (D35)
  | 'viewer_is_manager'
  | 'ready'
  | 'waiting'
  | 'approved'
  | 'rejected'
  | 'retry' // the last one expired or was cancelled, and one is left
  | 'all_used';

export interface SectionFactor {
  id: string;
  type: string;
  status: FactorStatus;
  slot: number | null;
  createdAtMs: number;
}

export interface ApprovalSection {
  kind: ApprovalSectionKind;
  /** The approval the section is about (waiting, approved, rejected or the last one). */
  factorId: string | null;
  /** For 'retry': why the last one ended. */
  ended: 'expired' | 'cancelled' | null;
  used: number;
}

export function approvalSection(input: {
  /** The section's type: the manager's (default) or the teammate vouch's. */
  type?: ApprovalType;
  managerOnFile: string | null;
  viewerAccountId: string | null;
  demo: boolean;
  factors: readonly SectionFactor[];
}): ApprovalSection {
  const type = input.type ?? 'manager_approval';
  const mine = input.factors
    .filter((f) => f.type === type)
    .sort((a, b) => a.createdAtMs - b.createdAtMs || a.id.localeCompare(b.id));
  const counted = mine.filter((f) => f.slot !== null);
  const used = counted.length;
  const out = (kind: ApprovalSectionKind, factorId: string | null = null): ApprovalSection => ({
    kind,
    factorId,
    ended: null,
    used,
  });
  const waiting = mine.find((f) => isActiveFactor(f.status));
  if (waiting) return out('waiting', waiting.id);
  const passed = mine.find((f) => f.status === 'passed');
  if (passed) return out('approved', passed.id);
  const denied = mine.find((f) => f.status === 'denied');
  if (denied) return out('rejected', denied.id);
  if (type === 'manager_approval') {
    if (!input.managerOnFile) return out('unavailable');
    if (!input.demo && input.viewerAccountId === input.managerOnFile) {
      return out('viewer_is_manager');
    }
  }
  if (used >= MAX_APPROVALS_PER_TYPE) return out('all_used');
  const last = counted.at(-1);
  if (last) {
    return {
      kind: 'retry',
      factorId: last.id,
      ended: last.status === 'expired' ? 'expired' : 'cancelled',
      used,
    };
  }
  return out('ready');
}
