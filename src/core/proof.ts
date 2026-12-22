// The proof each tier requires (PLAN.md section 2) and whether a check has it (D15).
// Proof counts distinct factor types, so two owner checks never count as two factors.
import { MANAGER_RECENTLY_CHANGED_KEY, NUMBER_RECENTLY_SET_KEY } from './risk';
import {
  deniedByTypes,
  tierWithArticle,
  type CheckStatus,
  type DeniedBy,
  type Tier,
} from './types';

export type ProofFactorType =
  'owner_check' | 'manager_approval' | 'teammate_vouch' | 'callback' | 'in_person';

export const FACTOR_LABELS: Record<ProofFactorType, string> = {
  owner_check: 'owner check',
  manager_approval: 'manager approval',
  teammate_vouch: 'teammate vouch',
  callback: 'callback on file',
  in_person: 'in-person check',
};

const STRONG: readonly string[] = ['owner_check', 'manager_approval'];

/** Factor types this build can collect. The others are not yet available. */
export const AVAILABLE_FACTORS: readonly ProofFactorType[] = [
  'owner_check',
  'manager_approval',
  'teammate_vouch',
  'callback',
];

export const REQUIREMENT_TEXT: Record<Tier, string> = {
  low: 'One factor',
  elevated: 'Two factors',
  high: 'Two factors, at least one of them strong (owner check or manager approval)',
  critical: 'An owner check or manager approval, plus one more factor',
};

// ---------- D48: at most one factor resting on a fresh directory value ----------

/**
 * The factor types that rest on a directory value, each with the signal that says the value
 * was set in the last 14 days (D41, D42), in the order kept when more than one is fresh: the
 * strong factor first. A single CSV import that points a person's manager and number at
 * accomplices must not produce two factors (audit B, F9).
 */
export const DIRECTORY_ROOTED: readonly { type: ProofFactorType; signalKey: string }[] = [
  { type: 'manager_approval', signalKey: MANAGER_RECENTLY_CHANGED_KEY },
  { type: 'callback', signalKey: NUMBER_RECENTLY_SET_KEY },
];

const ROOT_KEYS: readonly string[] = DIRECTORY_ROOTED.map((r) => r.signalKey);

/**
 * The directory-change signals that scored points on this check. A signal is raised, never
 * lowered, so a value that was fresh at any point of the check's life stays fresh for it.
 */
export function freshRootKeys(signals: readonly { key: string; points: number }[]): string[] {
  return [
    ...new Set(signals.filter((s) => s.points > 0 && ROOT_KEYS.includes(s.key)).map((s) => s.key)),
  ].sort();
}

/**
 * The passed types that count toward proof (D48). Of the passed types resting on a fresh
 * directory value, only the first in DIRECTORY_ROOTED order counts; the others are discounted.
 */
export function countedTypes(
  passedTypes: readonly string[],
  freshKeys: readonly string[] = [],
): { counted: string[]; discounted: string[] } {
  // Only proof factor types count: an agent's report (step 6) or any other type never does.
  const distinct = [...new Set(passedTypes)].filter((t) => t in FACTOR_LABELS).sort();
  const freshTypes = DIRECTORY_ROOTED.filter(
    (r) => freshKeys.includes(r.signalKey) && distinct.includes(r.type),
  ).map((r) => r.type as string);
  const discounted = freshTypes.slice(1);
  return { counted: distinct.filter((t) => !discounted.includes(t)), discounted };
}

export interface ProofStatus {
  met: boolean;
  /** Distinct factor types passed that count (D48 discounts some). */
  have: string[];
  /** Passed types that don't count: a second factor resting on a fresh directory value (D48). */
  discounted: string[];
  required: string;
  /** Plain-English items still missing; empty when met. */
  missing: string[];
}

function labelOf(type: string): string {
  return (FACTOR_LABELS as Record<string, string>)[type] ?? type.replace(/_/g, ' ');
}

export function proofStatus(
  tier: Tier,
  passedTypes: readonly string[],
  freshKeys: readonly string[] = [],
): ProofStatus {
  const { counted: have, discounted } = countedTypes(passedTypes, freshKeys);
  const count = have.length;
  const hasStrong = have.some((t) => STRONG.includes(t));
  const missing: string[] = [];

  switch (tier) {
    case 'low':
      if (count < 1) missing.push('one factor, such as an owner check');
      break;
    case 'elevated':
      if (count < 2) missing.push(`${2 - count} more factor${count === 1 ? '' : 's'}`);
      break;
    case 'high':
      if (!hasStrong) missing.push('a strong factor (owner check or manager approval)');
      if (count < 2) {
        const more = Math.max(0, 2 - count - (hasStrong ? 0 : 1));
        if (more > 0) missing.push(`${more} more factor${more === 1 ? '' : 's'}`);
      }
      break;
    case 'critical':
      if (!hasStrong) missing.push('an owner check or manager approval');
      if (count < 2) {
        const more = Math.max(0, 2 - count - (hasStrong ? 0 : 1));
        if (more > 0) missing.push(`${more} more factor${more === 1 ? '' : 's'}`);
      }
      break;
  }
  return {
    met: missing.length === 0,
    have,
    discounted,
    required: REQUIREMENT_TEXT[tier],
    missing,
  };
}

/**
 * One sentence naming what is missing, for the gate's error text and the panel.
 * Says plainly when the remaining factors cannot be collected in this build.
 */
export function describeMissing(
  tier: Tier,
  passedTypes: readonly string[],
  freshKeys: readonly string[] = [],
  available: readonly string[] = AVAILABLE_FACTORS,
): string {
  const status = proofStatus(tier, passedTypes, freshKeys);
  if (status.met) return 'nothing is missing';
  const has = status.have.length === 0 ? 'none yet' : status.have.map((t) => labelOf(t)).join(', ');
  // The note appears only when the factors this build can still collect can't meet the tier.
  const stillCollectable = available.filter((t) => !status.have.includes(t));
  const reachable = proofStatus(tier, [...status.have, ...stillCollectable], freshKeys).met;
  const note = reachable ? '' : ' Other factors are not yet available.';
  const discountNote =
    status.discounted.length === 0
      ? ''
      : ` The ${status.discounted.map((t) => labelOf(t)).join(' and ')} doesn't count: only one ` +
        'factor resting on a directory value changed in the last 14 days counts.';
  return (
    `${tierWithArticle(tier)}-tier request needs ${status.required.toLowerCase()}; ` +
    `still missing ${status.missing.join(' and ')} (passed: ${has}).${discountNote}${note}`
  );
}

export interface ProofSentence {
  text: string;
  /** True when no further factor can change the outcome (denied, locked, withdrawn). */
  final: boolean;
}

/**
 * The panel's Proof line. A denied, locked or withdrawn check can't be verified, whatever is
 * missing, so it says that instead of listing factors. A denied factor counts as denied even
 * before the check row catches up (finding 3). The sentence names who denied it: the owner
 * ("This wasn't me") or the manager (Reject, step 4).
 */
/** Who stopped the request, for the proof line, by the denied factor's type. */
const DENIAL_WHO: Record<DeniedBy, string> = {
  owner: "the account owner said they didn't ask for this",
  manager: 'the manager rejected this request',
  teammate: 'a teammate asked to vouch for the requester rejected this request',
  callback: "the person said on a callback to their number on file that they didn't ask for this",
  report: 'an agent reported this request as a possible impersonation',
};

export function proofSentence(input: {
  status: CheckStatus;
  tier: Tier;
  passedTypes: readonly string[];
  hasDeniedFactor: boolean;
  /** The type of the denied factor, when there is one. */
  deniedFactorType?: string | null;
  /** D48: the fresh directory-change signals (freshRootKeys). */
  freshKeys?: readonly string[];
  /** The factor types this check can still collect (no manager or number on file drops one). */
  available?: readonly string[];
}): ProofSentence {
  if (input.status !== 'withdrawn' && (input.status === 'denied' || input.hasDeniedFactor)) {
    const who = DENIAL_WHO[deniedByTypes(input.deniedFactorType ? [input.deniedFactorType] : [])];
    return {
      final: true,
      text:
        `Can't be verified: ${who}. Treat the caller ` +
        'as a possible impersonator. The request can only be cancelled.',
    };
  }
  if (input.status === 'locked') {
    return {
      final: true,
      text:
        "Can't be verified: the check is locked after repeated wrong codes. The request can " +
        'only be cancelled; withdraw the check with a reason first.',
    };
  }
  if (input.status === 'withdrawn') {
    return {
      final: true,
      text: "Can't be verified: the check was withdrawn. The request can only be cancelled.",
    };
  }
  const fresh = input.freshKeys ?? [];
  if (proofStatus(input.tier, input.passedTypes, fresh).met) {
    return { final: false, text: 'Proof is complete.' };
  }
  return {
    final: false,
    text: `Not verified: ${describeMissing(input.tier, input.passedTypes, fresh, input.available)}`,
  };
}
