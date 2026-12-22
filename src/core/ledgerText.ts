// Plain-English one-liners for ledger entries, built from the stored data only.
import type { JsonObject } from './ledger';
import type { SeparationRefusal, VoidReason } from './override';
import type { FinishReason } from './reconcile';
import { isApprovalType } from './types';
import { ASK_OVERRIDE_ACTION } from './verifier';

const LABELS: Record<string, string> = {
  'check.created': 'Check created',
  'check.rescored': 'Risk re-scored',
  'check.verified': 'Requester verified',
  'check.locked': 'Check locked',
  'check.withdrawn': 'Check withdrawn',
  'check.denied': 'Check denied',
  'check.reopened': 'Verification no longer enough: check reopened',
  'confirmation.closed': 'Confirmation request closed',
  'confirmation.close_failed': 'Confirmation request could not be closed',
  'confirmation.tampered': 'Confirmation request pointed at someone else',
  'confirmation.restored': 'Confirmation request pointed back at the owner',
  'owner_check.cancelled': 'Owner check cancelled by an agent',
  'classification.mapped': 'Classified as sensitive',
  'classification.unmapped': 'No longer classified as sensitive',
  'request_type.changed': 'Request type changed',
  'request.reporter_changed': 'Reporter changed',
  'owner_check.sent': 'Owner check sent',
  'owner_check.failed': 'Owner check could not be sent',
  'owner.confirmed': 'Owner confirmed and got a code',
  'owner.denied': "Owner said it wasn't them",
  'code.reissued': 'Owner got a new code',
  'code.wrong': 'Wrong code entered',
  'factor.passed': 'Correct code entered',
  'factor.locked': 'Locked after 3 wrong codes',
  'factor.expired': 'Owner check expired',
  'factor.voided': 'Owner check voided',
  'assess.requested': 'Assessment requested by an agent',
  'verify.self_refused': 'Refused: agent tried to verify their own request',
  'gate.blocked': 'Transition blocked',
  'gate.would_block': 'Would have blocked (monitor mode)',
  'gate.passed': 'Let through by the gate',
  'gate.finished_passed': 'Let through by the gate: cancelling a finished check',
  'gate.bypassed': 'Completed without passing Countersign',
  'gate.monitored': 'Completed unverified in monitor mode',
  'request_type.original_unknown': 'Request type changed before assessment; original unknown',
  'policy.changed': 'Policy changed',
  'ledger.started': 'Ledger started: Countersign was installed',
  'backfill.started': 'Backfill started',
  'backfill.progress': 'Backfill progress',
  'backfill.done': 'Backfill finished',
  'directory.imported': 'Directory imported',
  'directory.removed': 'Person removed from the directory',
  'directory.manager_changed': 'Manager on file changed',
  'directory.privileged_changed': 'Privileged flag changed',
  'directory.phone_changed': 'Number on file changed',
  'directory.baseline': 'Directory entry recorded (baseline)',
  'check.cant_sign_in': "Marked: the caller can't sign in",
  'check.cant_sign_in_cleared': "Cleared: the caller can't sign in",
  'manager_approval.sent': 'Manager approval sent',
  'manager_approval.failed': 'Manager approval could not be sent',
  'manager.approved': 'Manager approved',
  'manager.rejected': 'Manager rejected the request',
  'teammate_vouch.sent': 'Teammate vouch request sent',
  'teammate_vouch.failed': 'Teammate vouch request could not be sent',
  'teammate.approved': 'Teammate vouched for the requester',
  'teammate.rejected': 'Teammate rejected the request',
  'approval.cancelled': 'Manager approval cancelled by an agent',
  'approval.refused': 'Refused: manager approval not allowed',
  'callback.number_revealed': 'Number on file revealed',
  'callback.confirmed': 'Callback confirmed: the person asked for this',
  'callback.denied': "Callback: the person said they didn't ask for this",
  'callback.not_reached': 'Callback: not reached',
  'callback.refused': 'Refused: callback not allowed',
  'impersonation.reported': 'Reported as a possible impersonation by an agent',
  'impersonation.started': 'Impersonation response started',
  'impersonation.flagged': 'Response: request flagged',
  'impersonation.priority': 'Response: priority',
  'impersonation.security': 'Response: security request',
  'impersonation.noted': 'Response: internal note added',
  'impersonation.linked': 'Response: security request linked',
  'impersonation.step_failed': 'Response: a step failed',
  'impersonation.done': 'Impersonation response finished',
  'override.asked': 'Override asked for',
  'override.approved': 'Override approved by a Jira admin',
  'override.refused': 'Override refused by a Jira admin',
  'override.used': 'Completed by an override, not verified',
  'override.reused': 'The same override let the request through again',
  'override.withdrawn': 'Override withdrawn',
  'override.expired': 'Override ran out',
  'override.voided': 'Override ended by a change',
  'override.failed': 'Override could not be asked for',
  'override.not_allowed': 'Refused: override not allowed',
  'caller_number.recorded': "Caller's number recorded (kept as a keyed hash)",
  'campaign.detected': 'Campaign radar: possible campaign detected',
  'campaign.lockdown_started': 'Campaign lockdown started',
  'campaign.lockdown_ended': 'Campaign lockdown ended',
  'campaign.security_request': 'Campaign radar: security request opened',
  'demo.history_loaded': 'Demo history loaded',
  'demo.history_removed': 'Demo history removed',
  'demo.scenario_created': 'Demo scenario created',
  'demo.people_ready': 'Demo people created or reused',
  'demo.removed': 'Demo data removed',
};

/** Entries shared by every factor type name the type when it isn't an owner check. */
const APPROVAL_LABELS: Record<string, string> = {
  'factor.expired': 'Manager approval expired',
  'factor.voided': 'Manager approval voided',
  'confirmation.restored': 'Confirmation request pointed back at the manager',
};

/** The same entries for a teammate vouch (Phase 3), including the two shared approval events. */
const VOUCH_LABELS: Record<string, string> = {
  'factor.expired': 'Teammate vouch expired',
  'factor.voided': 'Teammate vouch voided',
  'confirmation.restored': 'Confirmation request pointed back at the teammate',
  'approval.cancelled': 'Teammate vouch cancelled by an agent',
  'approval.refused': 'Refused: teammate vouch not allowed',
};

/** Why reconcile finished a factor (FinishReason), as the ledger shows it. */
export const FINISH_REASON_TEXT: Record<FinishReason, string> = {
  no_response: 'no answer in time',
  code_not_used: 'the code was not used in time',
  check_closed: 'the check is no longer open',
  manager_changed: 'the manager on file changed',
};

function finishReasonText(value: string): string {
  return Object.prototype.hasOwnProperty.call(FINISH_REASON_TEXT, value)
    ? FINISH_REASON_TEXT[value as FinishReason]
    : value;
}

/** Why an override ended or wasn't allowed. */
const OVERRIDE_REASON_TEXT: Record<VoidReason | SeparationRefusal, string> = {
  reporter_changed: 'the reporter changed',
  type_changed: 'the request type changed',
  check_closed: 'the check is no longer open',
  asker_is_subject: 'the request is their own',
  asker_is_manager: "they are the person's manager",
  not_admin: 'not a Jira admin',
  same_person: 'they asked for it themselves',
  approver_is_subject: 'the request is their own',
  approver_is_manager: "they are the person's manager",
  approver_raised_it: 'they raised the request or are its reporter',
  approver_took_part: 'they already acted on the check',
};

function overrideReasonText(value: string): string {
  return Object.prototype.hasOwnProperty.call(OVERRIDE_REASON_TEXT, value)
    ? OVERRIDE_REASON_TEXT[value as VoidReason | SeparationRefusal]
    : value;
}

/**
 * The factor type an entry is about: the type stored with it, or, for entries written before
 * the type was stored, the type of the factor its factorId names (factorTypes, from the panel).
 */
function factorTypeOf(data: JsonObject | undefined, factorTypes?: ReadonlyMap<string, string>) {
  if (!data) return null;
  if (typeof data.type === 'string') return data.type;
  const id = data.factorId;
  return typeof id === 'string' ? (factorTypes?.get(id) ?? null) : null;
}

export function eventLabel(
  eventType: string,
  data?: JsonObject,
  factorTypes?: ReadonlyMap<string, string>,
): string {
  const type = factorTypeOf(data, factorTypes);
  if (type === 'teammate_vouch' && VOUCH_LABELS[eventType]) return VOUCH_LABELS[eventType];
  if (type !== null && isApprovalType(type) && APPROVAL_LABELS[eventType]) {
    return APPROVAL_LABELS[eventType];
  }
  if (eventType === 'verify.self_refused' && data?.action === ASK_OVERRIDE_ACTION) {
    return 'Refused: agent asked for an override on their own request';
  }
  return LABELS[eventType] ?? eventType;
}

function field(data: JsonObject, key: string): string | null {
  const v = data[key];
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  return null;
}

/**
 * A gate entry's transition: "Waiting for support -> Resolved" when the status names were
 * stored (1.1.3), otherwise the ids every entry keeps ("10004 -> 5"; "Create" for the create
 * transition, which has no "from" status).
 */
export function transitionText(data: JsonObject): string | null {
  const raw = field(data, 'transition');
  if (raw === null) return null;
  const [fromId = '?', toId = '?'] = raw.split('->');
  const from = field(data, 'fromStatus') ?? (fromId === 'create' ? 'Create' : fromId);
  const to = field(data, 'toStatus') ?? toId;
  return `${from} -> ${to}`;
}

export function ledgerSummary(
  eventType: string,
  data: JsonObject,
  factorTypes?: ReadonlyMap<string, string>,
): string {
  const label = eventLabel(eventType, data, factorTypes);
  const parts: string[] = [];
  const add = (key: string, name: string, text: (v: string) => string = (v) => v) => {
    const v = field(data, key);
    if (v !== null) parts.push(`${name} ${text(v)}`);
  };
  add('score', 'score');
  add('tier', 'tier');
  add('confirmationIssueKey', 'request');
  add('subjectSource', 'subject from');
  add('attemptsLeft', 'attempts left');
  add('gate', 'gate');
  add(
    'reason',
    'reason',
    eventType.startsWith('override.') ? overrideReasonText : finishReasonText,
  );
  add('reasonLength', 'reason given', (v) => `(${v} characters)`);
  const transition = transitionText(data);
  if (transition !== null) parts.push(`transition ${transition}`);
  add('checkStatus', 'check was');
  add('statusName', 'reached');
  add('mode', 'mode');
  add('added', 'added');
  add('updated', 'updated');
  add('rule', 'rule');
  add('campaignId', 'campaign');
  if (data.lockdown === true) parts.push('created during a campaign lockdown');
  if (data.restored === true) parts.push('changed back');
  if (data.demo === true) parts.push('demo');
  if (data.samePerson === true) parts.push('one person asked and approved');
  if (data.repaired === true) parts.push('recorded late by the repair step');
  return parts.length > 0 ? `${label}: ${parts.join(', ')}` : label;
}

export interface VerifiedChain {
  ok: boolean;
  checked: number;
  firstBadSeq: number | null;
  reason: string | null;
  capped: boolean;
  resumed: boolean;
  /** When the first entry was written, and whether it is ledger.started (D85). */
  sinceMs?: number | null;
  startsHere?: boolean;
}

/**
 * What Verify chain says (D85, audit C34). It never calls an empty ledger intact, and it says how
 * far back the ledger goes, because reinstalling the app starts a new one.
 */
export function verifyChainText(
  r: VerifiedChain,
  formatTime: (atMs: number) => string,
): { tone: 'success' | 'information' | 'error'; text: string } {
  if (!r.ok) {
    return {
      tone: 'error',
      text: `Ledger check failed at entry #${r.firstBadSeq ?? '?'}: ${r.reason ?? 'unknown reason'}. ${r.checked} entries before it are intact.`,
    };
  }
  if (r.checked === 0) {
    return { tone: 'information', text: 'The ledger is empty. It has nothing to verify.' };
  }
  const n = `${r.checked} entr${r.checked === 1 ? 'y' : 'ies'}`;
  if (r.capped) {
    return {
      tone: 'success',
      text: `${n} verified so far, all intact. Stopped for time: run it again to continue from here.`,
    };
  }
  const since =
    typeof r.sinceMs === 'number'
      ? ` since ${formatTime(r.sinceMs)}${r.startsHere ? ', when this installation began' : ''}`
      : '';
  return {
    tone: 'success',
    text: `Ledger intact: ${n} verified${since}${r.resumed ? ' (continued from the last run)' : ''}, and the chain reaches its recorded head.`,
  };
}

/** Check a seal's answer (D85). A match proves this export was recorded here, and nothing more. */
export function sealText(
  recordedAtMs: number | null,
  formatTime: (atMs: number) => string,
): { tone: 'success' | 'error'; text: string } {
  return recordedAtMs === null
    ? {
        tone: 'error',
        text: "This site's ledger has no export with that entry number and hash. The file was changed, or it came from another site or an earlier installation.",
      }
    : {
        tone: 'success',
        text: `Match: this site recorded that export on ${formatTime(recordedAtMs)}. A file that verifies with this seal holds the rows as they were exported.`,
      };
}

/**
 * A confirmation request has no ledger of its own: its entries are written against the check's
 * request. Returns where to look (the key may be unknown), or null when the panel shows its own.
 */
export function ledgerPointer(state: {
  kind: string;
  forIssueKey?: string | null;
}): { issueKey: string | null } | null {
  return state.kind === 'confirmation_request' ? { issueKey: state.forIssueKey ?? null } : null;
}
