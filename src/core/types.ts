// Shared types for the pure core. No Forge imports.

export const TIERS = ['low', 'elevated', 'high', 'critical'] as const;
export type Tier = (typeof TIERS)[number];

export const TIER_LABELS: Record<Tier, string> = {
  low: 'Low',
  elevated: 'Elevated',
  high: 'High',
  critical: 'Critical',
};

/** The tier name with its article, for running text: "an Elevated", "a High". */
export function tierWithArticle(tier: Tier): string {
  const label = TIER_LABELS[tier];
  return `${/^[AEIOU]/.test(label) ? 'an' : 'a'} ${label}`;
}

export type Mode = 'monitor' | 'enforce';

/** PLAN.md section 1: the five categories an admin can map a request type to. */
export const CATEGORIES = [
  'authentication_reset',
  'access_grant',
  'device_change',
  'money_movement',
  'other',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  authentication_reset: 'Authentication reset (password, MFA, recovery codes)',
  access_grant: 'Access grant (admin roles, VPN, app access)',
  device_change: 'Device change (new phone, new shipping address)',
  money_movement: 'Money movement (payroll or vendor bank details)',
  other: 'Other sensitive request',
};

/** Short phrases used in the owner's portal copy: "Someone asked the help desk to ...". */
export const CATEGORY_ACTIONS: Record<Category, string> = {
  authentication_reset: 'reset your password or MFA',
  access_grant: 'give you new access',
  device_change: 'change a device or address on your account',
  money_movement: 'change your bank or payment details',
  other: 'make a sensitive change for you',
};

/** Every value written to checks.status. The column-width test reads these lists (D54). */
export const CHECK_STATUSES = ['open', 'verified', 'denied', 'locked', 'withdrawn'] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

// Step 6: 'agent_report' is an agent's Report impersonation. It is written finished and denied,
// so every denial wording and reconcile treat it like the other denials. It is never proof.
// Phase 3: 'teammate_vouch' is the second approval type (PHASE3-PLAN section 6, D60).
export const FACTOR_TYPES = [
  'owner_check',
  'manager_approval',
  'callback',
  'agent_report',
  'teammate_vouch',
] as const;
export type FactorType = (typeof FACTOR_TYPES)[number];

/** Factors a person answers with Approve or Reject (step 4; the teammate vouch, Phase 3). */
export const APPROVAL_FACTOR_TYPES = ['manager_approval', 'teammate_vouch'] as const;
export type ApprovalType = (typeof APPROVAL_FACTOR_TYPES)[number];

/** The teammate vouch (Phase 3, D60). */
export const VOUCH_TYPE = 'teammate_vouch';

/** The ledger events an approval's answer writes, by type. */
export const APPROVAL_EVENTS: Record<ApprovalType, { approved: string; rejected: string }> = {
  manager_approval: { approved: 'manager.approved', rejected: 'manager.rejected' },
  teammate_vouch: { approved: 'teammate.approved', rejected: 'teammate.rejected' },
};

/**
 * The ledger events that deny a check: when one was written is when the check was denied. The one
 * list (audit C9): the metrics, the radar, the impersonation response, its hourly repair and the
 * reconciler all read it.
 */
export const DENIAL_EVENTS = [
  'owner.denied',
  'manager.rejected',
  'teammate.rejected',
  'callback.denied',
  'impersonation.reported',
  'check.denied',
] as const;

export function isDenialEvent(eventType: string): boolean {
  return (DENIAL_EVENTS as readonly string[]).includes(eventType);
}

export function approvalEvents(type: string): { approved: string; rejected: string } {
  return APPROVAL_EVENTS[type as ApprovalType] ?? APPROVAL_EVENTS.manager_approval;
}

export function isApprovalType(type: string): type is ApprovalType {
  return (APPROVAL_FACTOR_TYPES as readonly string[]).includes(type);
}

/** The callback to the number on file (step 5): recorded by an agent, never answered in Jira. */
export const CALLBACK_TYPE = 'callback';

/** An agent's Report impersonation (step 6): one per check (slot 1), finished and denied. */
export const REPORT_TYPE = 'agent_report';

/**
 * Who said no: the owner ("This wasn't me"), the person on a callback to their number on file
 * ("didn't ask", step 5), the manager (Reject), a teammate asked to vouch (Reject, Phase 3) or an
 * agent's report (step 6). Wording only.
 */
export type DeniedBy = 'owner' | 'callback' | 'manager' | 'teammate' | 'report';

/**
 * Which wording each factor type's denial takes. A Record over every type, so a new type can't
 * be added without choosing one (and fall into the owner's wording by accident).
 */
export const DENIED_BY_FACTOR: Record<FactorType, DeniedBy> = {
  owner_check: 'owner',
  manager_approval: 'manager',
  callback: 'callback',
  agent_report: 'report',
  teammate_vouch: 'teammate',
};

const DENIED_BY_ORDER: readonly DeniedBy[] = ['owner', 'callback', 'manager', 'teammate', 'report'];

/**
 * Who denied a check, from the types of its denied factors, in the order owner, callback,
 * manager, report. The owner also when no factor row says (the default wording before this
 * distinction existed).
 */
export function deniedByTypes(deniedTypes: readonly string[]): DeniedBy {
  if (deniedTypes.length === 0) return 'owner';
  const by = new Set<DeniedBy>(
    deniedTypes.map((t) => DENIED_BY_FACTOR[t as FactorType] ?? 'owner'),
  );
  return DENIED_BY_ORDER.find((d) => by.has(d)) ?? 'owner';
}

/** Every value written to factors.status, which is VARCHAR(32) from v007 (D54). */
export const FACTOR_STATUSES = [
  'awaiting_owner',
  'code_issued',
  'awaiting_approver',
  'passed',
  'denied',
  'locked',
  'expired',
  'void',
  // Step 5: a callback that didn't reach the person. It uses one of the two attempts and never
  // counts as proof.
  'not_reached',
] as const;
export type FactorStatus = (typeof FACTOR_STATUSES)[number];

export const ACTIVE_FACTOR_STATUSES: readonly FactorStatus[] = [
  'awaiting_owner',
  'code_issued',
  'awaiting_approver',
];

/** A factor still waiting for someone. The one test every file uses (step 4). */
export function isActiveFactor(status: FactorStatus): boolean {
  return ACTIVE_FACTOR_STATUSES.includes(status);
}

/**
 * The person a factor's confirmation request was raised for: the subject for an owner check,
 * the approver for an approval. D29 compares a new reporter with this person.
 */
export function factorRecipient(f: {
  type: string;
  subjectAccountId: string | null;
  approverAccountId: string | null;
}): string | null {
  return isApprovalType(f.type) ? f.approverAccountId : f.subjectAccountId;
}

/** The request channels JSM reports (D19); checks.channel stores the raw value. */
export const CHANNELS = ['portal', 'email', 'jira', 'api', 'anonymousportal'] as const;
export type Channel = (typeof CHANNELS)[number];

/** Who classified a request (classifications.source). */
export const CLASSIFICATION_SOURCES = [
  'trigger',
  'backfill',
  'mapping',
  'manual',
  'sweep',
] as const;
export type ClassificationSource = (typeof CLASSIFICATION_SOURCES)[number];

/** One scored signal. Every point carries a plain-English reason. */
export interface Signal {
  key: string;
  points: number;
  /** False for signals that are not built yet; they always score 0. */
  available: boolean;
  reason: string;
}

export function isCategory(value: unknown): value is Category {
  return typeof value === 'string' && (CATEGORIES as readonly string[]).includes(value);
}

export function isTier(value: unknown): value is Tier {
  return typeof value === 'string' && (TIERS as readonly string[]).includes(value);
}
