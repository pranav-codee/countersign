// The policy an admin sets on the Countersign admin page (temporary until the Phase 2 wizard).
// A fresh install, or a policy with no mode, is monitor. Enforce is only ever set explicitly.
import { DEFAULT_PROOF_HOURS, normaliseProofHours } from './proofLife';
import { DEFAULT_FALLBACK_ZONE, isValidTimeZone } from './time';
import { isCategory, type Category, type Mode } from './types';

export interface MappedType {
  requestTypeId: string;
  serviceDeskId: string;
  projectId: string;
  category: Category;
}

export interface ConfirmationType {
  requestTypeId: string;
  serviceDeskId: string;
  projectId: string;
}

/** Step 6: where the security request goes (a Jira project and issue type), or null. */
export interface SecurityDestination {
  projectId: string;
  issueTypeId: string;
}

export interface Policy {
  version: number;
  mode: Mode;
  /** Keyed by request type id. */
  mappings: Record<string, MappedType>;
  confirmation: ConfirmationType | null;
  fallbackTimeZone: string;
  /** How long an owner check waits for the owner before it expires (Q12, D26). */
  ownerResponseMinutes: number;
  /** D81: how long a verified check can complete its request, in whole hours. */
  proofHours: number;
  /** Step 6 (decision 1): the security request's project and issue type; null when not set. */
  securityDestination: SecurityDestination | null;
  /** Phase 3 (D64): a campaign alert starts a lockdown; off until an admin turns it on. */
  lockdown: LockdownPolicy;
  /** Phase 3.1 (D73): how long finished checks are kept; off until an admin turns it on. */
  retention: RetentionPolicy;
  /** Phase 4 (D86): two-person overrides; off until an admin turns them on. */
  overrides: OverridePolicy;
  updatedAtMs: number | null;
}

export interface OverridePolicy {
  enabled: boolean;
}

export interface RetentionPolicy {
  enabled: boolean;
  /** Finished checks unchanged for longer than this many whole days are purged. */
  days: number;
}

export const DEFAULT_RETENTION_DAYS = 365;
export const MIN_RETENTION_DAYS = 90;
export const MAX_RETENTION_DAYS = 3650;

/** A whole number of days in range, else the default; on only when explicitly true. */
export function normaliseRetention(raw: unknown): RetentionPolicy {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const n = typeof r.days === 'string' && r.days.trim() !== '' ? Number(r.days) : r.days;
  const days =
    typeof n === 'number' &&
    Number.isInteger(n) &&
    n >= MIN_RETENTION_DAYS &&
    n <= MAX_RETENTION_DAYS
      ? n
      : DEFAULT_RETENTION_DAYS;
  return { enabled: r.enabled === true, days };
}

export interface LockdownPolicy {
  enabled: boolean;
  /** How long a lockdown lasts, in whole hours. */
  hours: number;
}

export const DEFAULT_LOCKDOWN_HOURS = 4;
export const MAX_LOCKDOWN_HOURS = 72;

export function normaliseLockdown(raw: unknown): LockdownPolicy {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const n = typeof r.hours === 'string' && r.hours.trim() !== '' ? Number(r.hours) : r.hours;
  const hours =
    typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_LOCKDOWN_HOURS
      ? n
      : DEFAULT_LOCKDOWN_HOURS;
  return { enabled: r.enabled === true, hours };
}

export const DEFAULT_OWNER_RESPONSE_MINUTES = 30;
export const MIN_OWNER_RESPONSE_MINUTES = 1;
export const MAX_OWNER_RESPONSE_MINUTES = 24 * 60;

export function defaultPolicy(): Policy {
  return {
    version: 0,
    mode: 'monitor',
    mappings: {},
    confirmation: null,
    fallbackTimeZone: DEFAULT_FALLBACK_ZONE,
    ownerResponseMinutes: DEFAULT_OWNER_RESPONSE_MINUTES,
    proofHours: DEFAULT_PROOF_HOURS,
    securityDestination: null,
    lockdown: { enabled: false, hours: DEFAULT_LOCKDOWN_HOURS },
    retention: { enabled: false, days: DEFAULT_RETENTION_DAYS },
    overrides: { enabled: false },
    updatedAtMs: null,
  };
}

/** A whole number of minutes in range, else the default. */
export function normaliseResponseMinutes(value: unknown): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n)) return DEFAULT_OWNER_RESPONSE_MINUTES;
  if (n < MIN_OWNER_RESPONSE_MINUTES || n > MAX_OWNER_RESPONSE_MINUTES) {
    return DEFAULT_OWNER_RESPONSE_MINUTES;
  }
  return n;
}

export function responseWindowMs(policy: Pick<Policy, 'ownerResponseMinutes'>): number {
  return normaliseResponseMinutes(policy.ownerResponseMinutes) * 60_000;
}

function str(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/**
 * Reads whatever is stored (or sent by the admin page) into a Policy. Missing or unknown
 * values fall back to safe defaults: monitor mode, no mappings, UTC.
 */
export function normalisePolicy(raw: unknown): Policy {
  const base = defaultPolicy();
  if (typeof raw !== 'object' || raw === null) return base;
  const r = raw as Record<string, unknown>;

  const mappings: Record<string, MappedType> = {};
  if (typeof r.mappings === 'object' && r.mappings !== null) {
    for (const value of Object.values(r.mappings as Record<string, unknown>)) {
      if (typeof value !== 'object' || value === null) continue;
      const m = value as Record<string, unknown>;
      const requestTypeId = str(m.requestTypeId);
      const serviceDeskId = str(m.serviceDeskId);
      const projectId = str(m.projectId);
      if (!requestTypeId || !serviceDeskId || !projectId || !isCategory(m.category)) continue;
      mappings[requestTypeId] = { requestTypeId, serviceDeskId, projectId, category: m.category };
    }
  }

  let confirmation: ConfirmationType | null = null;
  if (typeof r.confirmation === 'object' && r.confirmation !== null) {
    const c = r.confirmation as Record<string, unknown>;
    const requestTypeId = str(c.requestTypeId);
    const serviceDeskId = str(c.serviceDeskId);
    const projectId = str(c.projectId);
    if (requestTypeId && serviceDeskId && projectId) {
      confirmation = { requestTypeId, serviceDeskId, projectId };
    }
  }

  let securityDestination: SecurityDestination | null = null;
  if (typeof r.securityDestination === 'object' && r.securityDestination !== null) {
    const d = r.securityDestination as Record<string, unknown>;
    const projectId = str(d.projectId);
    const issueTypeId = str(d.issueTypeId);
    if (projectId && issueTypeId) securityDestination = { projectId, issueTypeId };
  }

  return {
    version: typeof r.version === 'number' && Number.isInteger(r.version) ? r.version : 0,
    mode: r.mode === 'enforce' ? 'enforce' : 'monitor',
    mappings,
    confirmation,
    fallbackTimeZone:
      typeof r.fallbackTimeZone === 'string' && isValidTimeZone(r.fallbackTimeZone)
        ? r.fallbackTimeZone
        : DEFAULT_FALLBACK_ZONE,
    ownerResponseMinutes: normaliseResponseMinutes(r.ownerResponseMinutes),
    proofHours: normaliseProofHours(r.proofHours),
    securityDestination,
    lockdown: normaliseLockdown(r.lockdown),
    retention: normaliseRetention(r.retention),
    overrides: { enabled: (r.overrides as { enabled?: unknown } | null)?.enabled === true },
    updatedAtMs: typeof r.updatedAtMs === 'number' ? r.updatedAtMs : null,
  };
}

/** 1b: an override that nobody hears about must not be possible. */
export const OVERRIDES_NEED_SECURITY =
  'Choose a security project before you allow overrides, so security hears about each one.';

/** Problems that stop a policy being saved. Empty when it is valid. */
export function validatePolicy(policy: Policy): string[] {
  const errors: string[] = [];
  if (policy.confirmation && policy.mappings[policy.confirmation.requestTypeId]) {
    errors.push(
      'The confirmation request type cannot also be mapped as sensitive. Choose a different confirmation type or unmap it.',
    );
  }
  if (!isValidTimeZone(policy.fallbackTimeZone)) {
    errors.push(`"${policy.fallbackTimeZone}" is not a time zone name.`);
  }
  if (
    !Number.isInteger(policy.ownerResponseMinutes) ||
    policy.ownerResponseMinutes < MIN_OWNER_RESPONSE_MINUTES ||
    policy.ownerResponseMinutes > MAX_OWNER_RESPONSE_MINUTES
  ) {
    errors.push(
      `The owner response window must be a whole number of minutes from ${MIN_OWNER_RESPONSE_MINUTES} to ${MAX_OWNER_RESPONSE_MINUTES}.`,
    );
  }
  if (Object.keys(policy.mappings).length > 0 && !policy.confirmation) {
    errors.push('Choose a confirmation request type, so owner checks can be sent.');
  }
  if (policy.overrides.enabled && !policy.securityDestination) {
    errors.push(OVERRIDES_NEED_SECURITY);
  }
  return errors;
}

export interface MappingDiff {
  added: string[];
  removed: string[];
  recategorised: string[];
}

export function diffMappings(before: Policy, after: Policy): MappingDiff {
  const b = before.mappings;
  const a = after.mappings;
  const added = Object.keys(a)
    .filter((id) => !b[id])
    .sort();
  const removed = Object.keys(b)
    .filter((id) => !a[id])
    .sort();
  const recategorised = Object.keys(a)
    .filter((id) => b[id] && b[id].category !== a[id]?.category)
    .sort();
  return { added, removed, recategorised };
}

export function isMapped(policy: Policy, requestTypeId: string | null): boolean {
  return !!requestTypeId && !!policy.mappings[requestTypeId];
}

/** Projects that have at least one mapped request type: the spaces Countersign covers. */
export function coveredProjectIds(policy: Policy): string[] {
  return [...new Set(Object.values(policy.mappings).map((m) => m.projectId))].sort();
}

/**
 * The enforce-mode confirmation shown when a save maps new request types (D14). It is shown even
 * when no open request is affected, because new requests of the type will need a check.
 */
export function enforceWarningText(openRequests: number, capped: boolean): string {
  if (openRequests <= 0 && !capped) {
    return 'No open requests are affected. New requests of this type will need a check before they can be resolved.';
  }
  const one = openRequests === 1;
  return (
    `${capped ? 'At least ' : ''}${openRequests} open request${one ? '' : 's'} will need a check ` +
    `before ${one ? 'it' : 'they'} can be resolved.`
  );
}
