// The two-person override, or break-glass (D86 to D91; docs/BREAKGLASS-PLAN.md). Pure: who may ask
// and approve, what can be overridden, when one lets the gate pass, what excuses a completion, and
// every text. An override is an exception on record, never proof: the check stays unverified, and
// any doubt leaves the gate shut. The agent panel imports this module, so nothing here needs Node.
import { SETUP_PAGE_NAME } from './adminPages';
import type { JsonObject } from './ledger';
import { maxTier } from './risk';
import {
  CATEGORY_ACTIONS,
  CATEGORY_LABELS,
  TIER_LABELS,
  tierWithArticle,
  type Category,
  type CheckStatus,
  type FactorStatus,
  type Tier,
} from './types';

// ---------- the numbers (questions 2 and 4) ----------

/** At most two asks per request. An ask that failed before it was made doesn't count. */
export const MAX_OVERRIDES = 2;
const MINUTE_MS = 60_000;
/** 4b: an ask waits this long for a Jira admin. */
export const ASK_WINDOW_MS = 120 * MINUTE_MS;
/** 4b: an approval lasts this long. */
export const APPROVAL_WINDOW_MS = 30 * MINUTE_MS;
/** 4d: the account owner has this long to answer before anyone may ask. */
export const OWNER_WAIT_MS = 10 * MINUTE_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** 4c: a denial on any request of the same person blocks an override for this long. */
export const DENIED_LOOKBACK_MS = 7 * DAY_MS;
/** What the approver is shown about the person. */
export const HISTORY_LOOKBACK_MS = 30 * DAY_MS;
/** How far back the security request counts earlier overrides. */
export const SECURITY_COUNT_MS = 7 * DAY_MS;
export const OVERRIDE_REASON_MIN = 20;
export const OVERRIDE_REASON_MAX = 500;
/** An ask still being made after this long was cut off by a crash. */
export const ASKING_STALE_MS = 15 * MINUTE_MS;

// ---------- states ----------

/** Every value written to overrides.status, which is VARCHAR(16) (D54). */
export const OVERRIDE_STATUSES = [
  // The ask is being made; nothing can be approved yet.
  'asking',
  // Waiting for a Jira admin.
  'asked',
  // An admin approved; the ledger entry is being written. The gate is still shut.
  'approving',
  // The only status the gate accepts.
  'approved',
  'used',
  'refused',
  'withdrawn',
  'expired',
  // Ended by a change to the request or the check.
  'void',
  // The ask could not be made; its slot is free again.
  'failed',
] as const;
export type OverrideStatus = (typeof OVERRIDE_STATUSES)[number];

export const LIVE_OVERRIDE_STATUSES: readonly OverrideStatus[] = [
  'asking',
  'asked',
  'approving',
  'approved',
];

export function isLiveOverride(status: OverrideStatus): boolean {
  return LIVE_OVERRIDE_STATUSES.includes(status);
}

/** Why a change ended an override. Kept in the ledger entry. */
export type VoidReason = 'reporter_changed' | 'type_changed' | 'check_closed';

/** One override as stored. No reason text: that is an internal comment on the request. */
export interface Override {
  id: string;
  checkId: string;
  /** Null once the ask failed: the slot is free again. */
  slot: number | null;
  status: OverrideStatus;
  subjectAccountId: string | null;
  requestTypeId: string | null;
  tier: Tier | null;
  askedByAccountId: string | null;
  decidedByAccountId: string | null;
  demo: boolean;
  reasonLength: number;
  securityKey: string | null;
  askedAtMs: number;
  askEndsAtMs: number | null;
  decidedAtMs: number | null;
  endsAtMs: number | null;
  usedAtMs: number | null;
  usedEventId: string | null;
  /** The status the gate let the request move to. */
  usedToStatusId: string | null;
  /** When each notice was delivered; null until it was. */
  ownerAskedAtMs: number | null;
  securityDecidedAtMs: number | null;
  securityUsedAtMs: number | null;
  ownerUsedAtMs: number | null;
}

/** Its status now: past its end time it is over, even before the sweep has recorded that. */
export function currentStatus(
  o: Pick<Override, 'status' | 'askedAtMs' | 'askEndsAtMs' | 'endsAtMs'>,
  nowMs: number,
): OverrideStatus {
  switch (o.status) {
    case 'asking':
      return nowMs - o.askedAtMs > ASKING_STALE_MS ? 'failed' : 'asking';
    case 'asked':
    case 'approving':
      return o.askEndsAtMs === null || nowMs > o.askEndsAtMs ? 'expired' : o.status;
    case 'approved':
      return o.endsAtMs === null || nowMs > o.endsAtMs ? 'expired' : 'approved';
    default:
      return o.status;
  }
}

/** The slot for the next ask, or null when both are used. */
export function nextOverrideSlot(existing: readonly { slot: number | null }[]): number | null {
  const taken = new Set(existing.map((o) => o.slot).filter((s) => s !== null));
  for (let slot = 1; slot <= MAX_OVERRIDES; slot += 1) if (!taken.has(slot)) return slot;
  return null;
}

// ---------- what must be true to ask and to approve ----------

/**
 * When the owner was really asked: the earliest owner check with a confirmation request. One that
 * was cancelled before the owner had ten minutes doesn't count, because its page says it is over
 * (cancelling it at once would otherwise defeat the wait). Null when there is none.
 */
export function ownerAskedAtMs(
  factors: readonly {
    type: string;
    status: FactorStatus;
    slot: number | null;
    confirmationIssueKey: string | null;
    createdAtMs: number;
    finishedAtMs: number | null;
  }[],
): number | null {
  const times = factors
    .filter((f) => f.type === 'owner_check' && f.slot !== null && f.confirmationIssueKey !== null)
    .filter(
      (f) =>
        f.status !== 'void' ||
        (f.finishedAtMs !== null && f.finishedAtMs - f.createdAtMs >= OWNER_WAIT_MS),
    )
    .map((f) => f.createdAtMs);
  return times.length === 0 ? null : Math.min(...times);
}

/**
 * Everyone who already acted on the check: sent something, recorded a callback, or answered an
 * approval. Someone who was only asked to approve, and hasn't, took no part.
 */
export function tookPart(
  factors: readonly {
    status: FactorStatus;
    approverAccountId: string | null;
    sentByAccountId: string | null;
  }[],
): string[] {
  const ids = factors.flatMap((f) => [
    f.sentByAccountId,
    f.status === 'passed' || f.status === 'denied' ? f.approverAccountId : null,
  ]);
  return [...new Set(ids.filter((id): id is string => id !== null))];
}

export interface OverrideFacts {
  /** The policy's switch (1b). */
  enabled: boolean;
  /** A security project is chosen. */
  hasSecurityProject: boolean;
  hasConfirmationType: boolean;
  checkStatus: CheckStatus;
  category: Category;
  /** Any factor is denied, whatever the check's row says. */
  hasDeniedFactor: boolean;
  /** The reporter or the request type changed (D82's marks). */
  requestChanged: boolean;
  subjectAccountId: string | null;
  requestTypeId: string | null;
  /** This person has a check denied in the last 7 days, on any request. */
  deniedRecently: boolean;
  /** ownerAskedAtMs. */
  ownerAskedAtMs: number | null;
  managerAccountId: string | null;
  /** 2b: a demo check in an invented person's name (onePersonMayPlayAll). */
  onePerson: boolean;
  nowMs: number;
}

export type OverrideRefusal =
  | 'off'
  | 'no_security'
  | 'no_confirmation'
  | 'bank_details'
  | 'denied'
  | 'locked'
  | 'not_open'
  | 'changed'
  | 'no_subject'
  | 'no_type'
  | 'denied_recently'
  | 'no_owner_check'
  | 'too_soon'
  | 'no_account'
  | 'asker_is_subject'
  | 'asker_is_manager'
  | 'live'
  | 'all_used'
  | 'not_admin'
  | 'same_person'
  | 'approver_is_subject'
  | 'approver_is_manager'
  | 'approver_raised_it'
  | 'approver_took_part';

export type OverrideVerdict =
  { ok: true } | { ok: false; reason: OverrideRefusal; message: string };

const REFUSALS: Record<OverrideRefusal, string> = {
  off: `Overrides are turned off. A Jira admin can allow them on ${SETUP_PAGE_NAME}.`,
  no_security: `No security project is set on ${SETUP_PAGE_NAME}, so nobody would be told. No override can be asked for.`,
  no_confirmation: `No confirmation request type is set on ${SETUP_PAGE_NAME}, so the account owner can't be asked first.`,
  bank_details:
    "A change of bank or payment details can't be overridden. It has to wait until the requester is verified.",
  denied: "This request was denied, so it can't be overridden. It can only be cancelled.",
  locked:
    "The check is locked after wrong codes, so it can't be overridden. Withdraw it, then cancel the request.",
  not_open: "Only an open check can be overridden, and this one isn't open.",
  changed:
    "The reporter or the request type changed, so this request can't be overridden. Change it back, or raise a new request.",
  no_subject: "This check has no recorded requester, so it can't be overridden.",
  no_type: "Countersign doesn't know this request's type, so it can't be overridden.",
  denied_recently:
    "Someone said no to a request for this person in the last 7 days, so it can't be overridden. Verify them the usual way.",
  no_owner_check:
    'Send an owner check first. The account owner must have had the chance to say "This wasn\'t me".',
  too_soon: 'The account owner needs 10 minutes to answer first.',
  no_account: "Countersign couldn't tell who you are. Reload the page and try again.",
  asker_is_subject: "You can't ask for an override on your own request. Ask another agent.",
  asker_is_manager:
    "You are this person's manager on file, so you can't ask. Another agent can, or approve it as their manager.",
  live: 'An override for this request is already waiting or approved.',
  all_used: `Both overrides for this request have been used (${MAX_OVERRIDES} at most).`,
  not_admin: 'Only a Jira admin can approve or refuse an override.',
  same_person: "You asked for this override, so you can't approve it. Another Jira admin must.",
  approver_is_subject: "This request is for your own account, so you can't approve it.",
  approver_is_manager:
    "You are this person's manager on file. Use a manager approval instead: that is real proof.",
  approver_raised_it: "You raised this request or are its reporter, so you can't approve it.",
  approver_took_part:
    "You already sent, approved or recorded something on this check, so you can't approve the override. Another Jira admin must.",
};

export function overrideRefusalText(reason: OverrideRefusal): string {
  return REFUSALS[reason];
}

const refuse = (reason: OverrideRefusal, message = REFUSALS[reason]): OverrideVerdict => ({
  ok: false,
  reason,
  message,
});

function waitText(leftMs: number): string {
  const minutes = Math.max(1, Math.ceil(leftMs / MINUTE_MS));
  return `${REFUSALS.too_soon} Ask again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

/** Who may not ask (question 2), checked when asking and again when approving. */
function askerProblem(f: OverrideFacts, askerId: string | null): OverrideVerdict {
  if (!askerId) return refuse('no_account');
  if (askerId === f.subjectAccountId) return refuse('asker_is_subject');
  if (askerId === f.managerAccountId && !f.onePerson) return refuse('asker_is_manager');
  return { ok: true };
}

/**
 * What must hold both when asking and when approving (4c, 4d). The order decides what the person is
 * told: first what nobody can override, then who is asking, and last what an owner check or a wait
 * would put right, so nobody waits for an ask that would be refused anyway. The demo exception
 * lifts only the ten minutes: an owner check must still have been sent.
 */
export function canOverrideCheck(f: OverrideFacts, askerId: string | null): OverrideVerdict {
  if (!f.enabled) return refuse('off');
  if (!f.hasSecurityProject) return refuse('no_security');
  if (f.checkStatus === 'denied' || f.hasDeniedFactor) return refuse('denied');
  if (f.checkStatus === 'locked') return refuse('locked');
  if (f.checkStatus !== 'open') return refuse('not_open');
  if (f.category === 'money_movement') return refuse('bank_details');
  if (f.requestChanged) return refuse('changed');
  if (f.subjectAccountId === null) return refuse('no_subject');
  if (f.requestTypeId === null) return refuse('no_type');
  if (!f.hasConfirmationType) return refuse('no_confirmation');
  if (f.deniedRecently) return refuse('denied_recently');
  const asker = askerProblem(f, askerId);
  if (!asker.ok) return asker;
  if (f.ownerAskedAtMs === null) return refuse('no_owner_check');
  const left = f.ownerAskedAtMs + OWNER_WAIT_MS - f.nowMs;
  if (left > 0 && !f.onePerson) return refuse('too_soon', waitText(left));
  return { ok: true };
}

export function canAskOverride(
  f: OverrideFacts & {
    askerId: string | null;
    existing: readonly Pick<
      Override,
      'slot' | 'status' | 'askedAtMs' | 'askEndsAtMs' | 'endsAtMs'
    >[];
  },
): { ok: true; slot: number } | Extract<OverrideVerdict, { ok: false }> {
  const check = canOverrideCheck(f, f.askerId);
  if (!check.ok) return check;
  if (f.existing.some((o) => isLiveOverride(currentStatus(o, f.nowMs)))) {
    return refuse('live') as Extract<OverrideVerdict, { ok: false }>;
  }
  const slot = nextOverrideSlot(f.existing);
  if (slot === null) return refuse('all_used') as Extract<OverrideVerdict, { ok: false }>;
  return { ok: true, slot };
}

/**
 * Who may approve (questions 1 and 2): a Jira admin who is none of the asker, the subject, the
 * manager on file, the person who raised the request, its reporter, or anyone who already acted on
 * the check. The demo exception (2b) keeps the admin rule and "never the subject".
 */
export function canApproveOverride(
  f: OverrideFacts & {
    askerId: string | null;
    approverId: string | null;
    approverIsAdmin: boolean;
    creatorId: string | null;
    reporterId: string | null;
    tookPart: readonly string[];
  },
): OverrideVerdict {
  if (!f.approverId) return refuse('no_account');
  if (!f.approverIsAdmin) return refuse('not_admin');
  const check = canOverrideCheck(f, f.askerId);
  if (!check.ok) return check;
  if (f.approverId === f.subjectAccountId) return refuse('approver_is_subject');
  if (f.onePerson) return { ok: true };
  if (f.approverId === f.askerId) return refuse('same_person');
  if (f.approverId === f.managerAccountId) return refuse('approver_is_manager');
  if (f.approverId === f.creatorId || f.approverId === f.reporterId) {
    return refuse('approver_raised_it');
  }
  if (f.tookPart.includes(f.approverId)) return refuse('approver_took_part');
  return { ok: true };
}

/** Refusals about who the person is: each attempt is written to the ledger, as D23's are. */
const SEPARATION_REFUSALS = [
  'asker_is_subject',
  'asker_is_manager',
  'not_admin',
  'same_person',
  'approver_is_subject',
  'approver_is_manager',
  'approver_raised_it',
  'approver_took_part',
] as const satisfies readonly OverrideRefusal[];
export type SeparationRefusal = (typeof SEPARATION_REFUSALS)[number];

export function isSeparationRefusal(reason: OverrideRefusal): reason is SeparationRefusal {
  return (SEPARATION_REFUSALS as readonly OverrideRefusal[]).includes(reason);
}

export function checkOverrideReason(
  raw: unknown,
): { ok: true; reason: string } | { ok: false; message: string } {
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (reason.length < OVERRIDE_REASON_MIN || reason.length > OVERRIDE_REASON_MAX) {
    return {
      ok: false,
      message: `Say why it can't wait, in ${OVERRIDE_REASON_MIN} to ${OVERRIDE_REASON_MAX} characters.`,
    };
  }
  return { ok: true, reason };
}

// ---------- the gate (question 4a) ----------

/** The approved override and what the check says now, read in one statement. */
export interface GateOverride {
  id: string;
  status: string;
  endsAtMs: number | null;
  tier: Tier | null;
  askedByAccountId: string | null;
  subjectAccountId: string | null;
  requestTypeId: string | null;
  check: {
    subjectAccountId: string | null;
    requestTypeId: string | null;
    category: string;
    reporterChanged: boolean;
    typeChanged: boolean;
  };
}

const same = (a: string | null, b: string | null): boolean => a !== null && a === b;

/**
 * Whether an override lets this one transition through. Everything it was bound to must still
 * match, and only the person who asked can use it. Null never matches, so an erased account (D72)
 * or an unknown one blocks. The gate asks only after it has found the check open and not denied.
 */
export function overridePasses(
  o: GateOverride | null | undefined,
  now: { nowMs: number; actorAccountId: string | null; tier: Tier },
): boolean {
  if (!o || o.status !== 'approved') return false;
  if (o.endsAtMs === null || now.nowMs > o.endsAtMs) return false;
  if (!same(o.askedByAccountId, now.actorAccountId)) return false;
  if (!same(o.subjectAccountId, o.check.subjectAccountId)) return false;
  if (!same(o.requestTypeId, o.check.requestTypeId)) return false;
  if (o.check.reporterChanged || o.check.typeChanged) return false;
  if (o.check.category === 'money_movement') return false;
  // D24: a tier that rose after the approval, a lockdown included, stops it.
  return o.tier !== null && maxTier(o.tier, now.tier) === o.tier;
}

/** The gate's event couldn't be queued: an override nobody would hear about must not pass. */
export function unrecordedOverrideMessage(key: string): string {
  return `Countersign couldn't record this use of the override for ${key}, so it was stopped. Try again in a minute.`;
}

// ---------- D43: what a used override excuses ----------

/** Clock skew between the gate and Jira's history, as for monitor entries (F15). */
export const USE_MATCH_SLACK_MS = 5 * MINUTE_MS;

export interface OverrideUse {
  usedAtMs: number;
  /** The status the gate let the request move to. */
  toStatusId: string | null;
}

export interface StatusChange {
  atMs: number;
  toStatusId: string;
}

/** Where in the history the transition of this use is: the closest match in time, or -1. */
function useIndex(changes: readonly StatusChange[], use: OverrideUse): number {
  let best = -1;
  let bestGap = USE_MATCH_SLACK_MS;
  changes.forEach((c, i) => {
    const gap = Math.abs(c.atMs - use.usedAtMs);
    if (c.toStatusId !== use.toStatusId || gap > bestGap) return;
    best = i;
    bestGap = gap;
  });
  return best;
}

/**
 * True when the request is Done because an override let it through: the transition the gate passed
 * really happened, the request then moved into Done once, and it has stayed there (Resolved to
 * Closed is still that same move). A reopen and a second completion is judged afresh, and so is a
 * request whose overridden transition Jira refused.
 */
export function overrideExcuses(input: {
  uses: readonly OverrideUse[];
  /** Every status change, oldest first. */
  changes: readonly StatusChange[];
  doneStatusIds: ReadonlySet<string>;
}): boolean {
  return input.uses.some((use) => {
    const start = useIndex(input.changes, use);
    if (start < 0) return false;
    const since = input.changes.slice(start).map((c) => input.doneStatusIds.has(c.toStatusId));
    const firstDone = since.indexOf(true);
    return firstDone >= 0 && since.slice(firstDone).every(Boolean);
  });
}

// ---------- the ledger ----------

/** Deterministic ids (finding 17): a repeated write of the same fact is dropped. */
export const overrideIds = {
  asked: (id: string) => `override.asked:${id}`,
  approved: (id: string) => `override.approved:${id}`,
  refused: (id: string) => `override.refused:${id}`,
  used: (id: string) => `override.used:${id}`,
  reused: (id: string, gateEventId: string) => `override.reused:${id}:${gateEventId}`,
  withdrawn: (id: string) => `override.withdrawn:${id}`,
  expired: (id: string) => `override.expired:${id}`,
  voided: (id: string) => `override.voided:${id}`,
  failed: (id: string) => `override.failed:${id}`,
  /** Each refused attempt is its own event, so it is unique per attempt. */
  notAllowed: (checkId: string, what: 'ask' | 'decide', atMs: number) =>
    `override.not_allowed:${checkId}:${what}:${atMs}`,
};

/** What every override entry carries: the demo marks (2b), and never the reason's text. */
export function overrideData(o: Override): JsonObject {
  return {
    overrideId: o.id,
    ...(o.demo ? { demo: true } : {}),
    ...(isSamePerson(o) ? { samePerson: true } : {}),
  };
}

/** One person asked and decided: only ever on a demo check. */
export function isSamePerson(
  o: Pick<Override, 'askedByAccountId' | 'decidedByAccountId'>,
): boolean {
  return same(o.askedByAccountId, o.decidedByAccountId);
}

export interface OverrideEntry {
  eventId: string;
  eventType: string;
  actorAccountId: string | null;
  data: JsonObject;
}

export function askedEntry(o: Override): OverrideEntry {
  return {
    eventId: overrideIds.asked(o.id),
    eventType: 'override.asked',
    actorAccountId: o.askedByAccountId,
    data: {
      ...overrideData({ ...o, decidedByAccountId: null }),
      reasonLength: o.reasonLength,
      tier: o.tier,
      requestTypeId: o.requestTypeId,
      securityKey: o.securityKey,
      waitMinutes: ASK_WINDOW_MS / MINUTE_MS,
    },
  };
}

export function approvedEntry(o: Override): OverrideEntry {
  return {
    eventId: overrideIds.approved(o.id),
    eventType: 'override.approved',
    actorAccountId: o.decidedByAccountId,
    data: { ...overrideData(o), tier: o.tier, lastsMinutes: APPROVAL_WINDOW_MS / MINUTE_MS },
  };
}

export function usedEntry(o: Override): OverrideEntry {
  return {
    eventId: overrideIds.used(o.id),
    eventType: 'override.used',
    actorAccountId: o.askedByAccountId,
    data: {
      ...overrideData(o),
      usedAtMs: o.usedAtMs,
      toStatusId: o.usedToStatusId,
      gateEventId: o.usedEventId,
    },
  };
}

/**
 * The entries an override's row says must exist, for the sweep's repair. An ended override's
 * reason and actor aren't kept on the row, so a repaired entry says only that it ended.
 */
export function expectedOverrideEntries(o: Override): OverrideEntry[] {
  const out: OverrideEntry[] = [];
  const ended = (eventId: string, eventType: string, actorAccountId: string | null = null) =>
    out.push({ eventId, eventType, actorAccountId, data: overrideData(o) });
  if (o.askEndsAtMs !== null) out.push(askedEntry(o));
  if (o.endsAtMs !== null) out.push(approvedEntry(o));
  switch (o.status) {
    case 'used':
      out.push(usedEntry(o));
      break;
    case 'refused':
      ended(overrideIds.refused(o.id), 'override.refused', o.decidedByAccountId);
      break;
    case 'withdrawn':
      ended(overrideIds.withdrawn(o.id), 'override.withdrawn');
      break;
    case 'expired':
      ended(overrideIds.expired(o.id), 'override.expired');
      break;
    case 'void':
      ended(overrideIds.voided(o.id), 'override.voided');
      break;
    case 'failed':
      ended(overrideIds.failed(o.id), 'override.failed', o.askedByAccountId);
      break;
    default:
      break;
  }
  return out;
}

/** The notices still owed (question 7). Security's first one is the request itself. */
export type OverrideNotice = 'owner_asked' | 'security_decided' | 'security_used' | 'owner_used';

export function noticesDue(o: Override): OverrideNotice[] {
  const due: OverrideNotice[] = [];
  // "May go ahead without your answer" is only true while the override is live.
  if (o.askEndsAtMs !== null && o.ownerAskedAtMs === null && isLiveOverride(o.status)) {
    due.push('owner_asked');
  }
  if ((o.endsAtMs !== null || o.status === 'refused') && o.securityDecidedAtMs === null) {
    due.push('security_decided');
  }
  if (o.status === 'used') {
    if (o.securityUsedAtMs === null) due.push('security_used');
    if (o.ownerUsedAtMs === null) due.push('owner_used');
  }
  return due;
}

// ---------- texts ----------

/** The label that makes the security request findable, so a retry never creates a second. */
export function overrideLabel(overrideId: string): string {
  return `countersign-override-${overrideId.slice(0, 8)}`;
}

/** Under impersonation's KVS key for security requests, apart from any check id. */
export const overrideRef = (overrideId: string): string => `override:${overrideId}`;

const utc = (atMs: number): string =>
  `${new Date(atMs).toISOString().replace('T', ' ').slice(0, 16)} UTC`;

const DEMO_PREFIX = 'Demo: ';

export function overrideSecuritySummary(issueKey: string, demo: boolean): string {
  return `${demo ? DEMO_PREFIX : ''}Countersign: override asked for on ${issueKey}`;
}

/** The security request, as lines. No names, emails or numbers, and never the reason itself. */
export function overrideSecurityDescription(input: {
  issueKey: string;
  category: Category;
  tier: Tier;
  score: number;
  atMs: number;
  /** Overrides asked for on this site in the last 7 days, this one included; null if unread. */
  recent: number | null;
  demo: boolean;
}): string[] {
  return [
    ...(input.demo ? ['This is a demonstration with an invented person. Nothing is at risk.'] : []),
    `An agent asked to complete ${input.issueKey} although nobody has confirmed who the requester is.`,
    `Kind of request: ${CATEGORY_LABELS[input.category]}.`,
    `Risk: ${TIER_LABELS[input.tier]}, score ${input.score}. Asked at ${utc(input.atMs)}.`,
    `A Jira admin has 2 hours to approve it. An approval lasts 30 minutes and works once. If it looks wrong, a Jira admin can refuse or withdraw it in the Countersign panel on ${input.issueKey}.`,
    `The reason is in an internal comment on ${input.issueKey}. Who asked is in the Countersign ledger there.`,
    input.recent === null
      ? "Countersign couldn't count the other overrides of the last 7 days."
      : `Overrides asked for on this site in the last 7 days, this one included: ${input.recent}.`,
    'Countersign adds a comment here when it is decided and when it is used.',
  ];
}

export type SecurityUpdate =
  | { kind: 'approved'; endsAtMs: number }
  | { kind: 'refused' }
  | { kind: 'used'; usedAtMs: number }
  | { kind: 'reused'; atMs: number }
  | { kind: 'owner_denied'; atMs: number };

export function securityUpdateText(u: SecurityUpdate, issueKey: string): string {
  switch (u.kind) {
    case 'approved':
      return `A Jira admin approved the override. The agent who asked can complete ${issueKey} once, until ${utc(u.endsAtMs)}.`;
    case 'refused':
      return `A Jira admin refused the override. ${issueKey} stays blocked.`;
    case 'used':
      return `The override was used at ${utc(u.usedAtMs)}. ${issueKey} moved on although nobody confirmed who the requester is. Check with the person directly.`;
    case 'reused':
      return `URGENT: the same override let ${issueKey} through a second time, at ${utc(u.atMs)}. An override is meant to work once. Check now what was done on the request.`;
    case 'owner_denied':
      return `URGENT: the account owner said "This wasn't me" about ${issueKey} at ${utc(u.atMs)}, after the override was used. Treat what was done as done for an impostor.`;
  }
}

/** The internal comment that carries the reason (question 6). */
export function askedCommentText(reason: string, demo: boolean): string {
  return `${demo ? DEMO_PREFIX : ''}Countersign: an override was asked for. Nobody has confirmed who the requester is. A Jira admin must approve it in the Countersign panel; a comment doesn't count.\nReason given: ${reason}`;
}

export const ASK_FAILED_COMMENT =
  "Countersign: that override couldn't be asked for after all, so nothing is waiting for approval.";

/** Public comments on the owner's confirmation request, where "This wasn't me" is. */
export function ownerAskedText(issueKey: string, category: Category): string {
  return (
    `The help desk may ${CATEGORY_ACTIONS[category]} (request ${issueKey}) without your answer, because you couldn't be reached in time. ` +
    'If you didn\'t ask for this, open this request and choose "This wasn\'t me". That stops it.'
  );
}

export function ownerUsedText(issueKey: string, category: Category): string {
  return (
    `The help desk went ahead with request ${issueKey} (to ${CATEGORY_ACTIONS[category]}) without your answer. ` +
    'If you didn\'t ask for this, open this request, choose "This wasn\'t me", and tell your IT team now.'
  );
}

/** The owner check whose page gets the owner's notice: the newest one nobody voided, else any. */
export function ownerNoticeKey(
  factors: readonly {
    type: string;
    status: FactorStatus;
    confirmationIssueKey: string | null;
    createdAtMs: number;
  }[],
): string | null {
  const asked = factors
    .filter((f) => f.type === 'owner_check' && f.confirmationIssueKey !== null)
    .sort((a, b) => b.createdAtMs - a.createdAtMs);
  return (asked.find((f) => f.status !== 'void') ?? asked[0])?.confirmationIssueKey ?? null;
}

export const OVERRIDE_TEXT = {
  heading: 'Override',
  intro:
    "For a real person who can't be verified in time. A Jira admin must approve it, security is told now, and the account owner gets a notice. It never counts as verified.",
  reasonLabel: "Why can't this wait?",
  reasonHint: `${OVERRIDE_REASON_MIN} to ${OVERRIDE_REASON_MAX} characters. It goes on the request as an internal comment.`,
  askButton: 'Ask for an override',
  waiting:
    "Waiting for a Jira admin to approve in this panel. Countersign can't page anyone, so contact one now.",
  approving: "An approval was started but didn't finish. The same admin can press Approve again.",
  onlyAsker: 'Only the agent who asked can complete the request, once, from their own account.',
  needConfirmed: 'I confirmed the need myself, not only through the agent who asked',
  needConfirmedDemo: 'I confirmed the need myself',
  knowsUnverified: 'I know nobody has confirmed who this person is',
  ticksMissing: 'Tick both boxes first.',
  reasonMissing:
    "Countersign couldn't load the reason. It is also in an internal comment on this request, but others can edit that.",
  managerMissing: 'No manager is on file for this person.',
  ownerTold: 'The account owner was told about this ask.',
  ownerNotTold:
    "The notice to the account owner hasn't been delivered. Try to reach them another way before you approve.",
  noHistory: 'Nothing else in the last 30 days for this person.',
  historyUnknown: "Countersign couldn't read this person's earlier requests.",
  usedTitle: 'Completed by an override',
  usedText: 'Nobody confirmed who this person is.',
  demoSamePerson:
    'Demo: one person asked and approved. In production a different Jira admin must approve.',
  demoOffer:
    'Demo: one Jira admin may both ask and approve here, with no 10-minute wait. In production a different Jira admin must approve.',
  raced: 'Someone else just asked for an override. Refresh the panel.',
  decided: 'This override was already decided or has ended. Refresh the panel.',
  changedMeanwhile:
    'The request or its check changed in the meantime, so the override has ended. Refresh the panel.',
  withdrawn: 'Override withdrawn. The request stays blocked until the requester is verified.',
  refusedDone: 'Override refused. The request stays blocked.',
  notWithdrawable: 'Only a Jira admin or the agent who asked can withdraw an override.',
} as const;

/** What an agent tool says once a request went through this way (question 3). Never before. */
export const OVERRIDDEN_TOOL_TEXT =
  'Completed by an override, never verified. Nobody confirmed who the requester is.';

const ENDED_TEXT: Partial<Record<OverrideStatus, string>> = {
  refused: 'The last override was refused by a Jira admin.',
  withdrawn: 'The last override was withdrawn.',
  expired: 'The last override ran out before it was used.',
  void: 'The last override ended because the request or its check changed.',
  failed: "The last override couldn't be asked for. Nothing was approved.",
};

export function endedOverrideText(status: OverrideStatus): string | null {
  return ENDED_TEXT[status] ?? null;
}

export function approvedText(lastsUntil: string): string {
  return `Approved until ${lastsUntil}. ${OVERRIDE_TEXT.onlyAsker}`;
}

/** The risk line the approver reads before deciding. */
export function riskLine(tier: Tier, score: number): string {
  return `This is ${tierWithArticle(tier)} risk request, score ${score} of 100. The reasons are under Risk above.`;
}

/** One line of the person's last 30 days. */
export interface OverrideHistoryItem {
  kind: 'denied' | 'locked' | 'withdrawn' | 'override';
  issueKey: string;
  atMs: number;
}

const HISTORY_TEXT: Record<OverrideHistoryItem['kind'], string> = {
  denied: 'check denied',
  locked: 'check locked after wrong codes',
  withdrawn: 'check withdrawn',
  override: 'override asked for',
};

export function historyText(
  item: OverrideHistoryItem,
  formatTime: (atMs: number) => string,
): string {
  return `${item.issueKey}: ${HISTORY_TEXT[item.kind]}, ${formatTime(item.atMs)}`;
}
