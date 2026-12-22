// The gate decision (D5, D10, D14, D24). Pure: the validator gathers storage and, only when
// storage has neither a check nor a classification, one request-type lookup, then calls
// decideGate. A verified check passes only while its proof still meets its tier (D24), is recent
// enough, and still belongs to this reporter and request type (D81, D82). An open check passes only
// through an approved override, used by the person who asked for it (D86).
import { SETUP_PAGE_NAME } from './adminPages';
import { overridePasses, unrecordedOverrideMessage, type GateOverride } from './override';
import { describeMissing, proofStatus } from './proof';
import { proofBlock, proofBlockMessage, type PassMarks } from './proofLife';
import { MAX_SCORE, maxTier, tierFor } from './risk';
import { deniedByTypes, type CheckStatus, type DeniedBy, type Mode, type Tier } from './types';

export type GateKind = 'verified' | 'finished';

export interface StoredCheck {
  id: string;
  status: CheckStatus;
  tier: Tier;
  /** Factor types that have passed (distinct or not; proof counts distinct types). */
  passedTypes: readonly string[];
  /** Any factor is denied ("This wasn't me"): the check is denied, whatever its row says. */
  hasDeniedFactor: boolean;
  /** Types of the denied factors, for the wording only (owner check vs manager approval). */
  deniedTypes?: readonly string[];
  /**
   * Audit B, F2: the sum of the check's stored signal points and its floor. A raise that
   * reconcile hasn't applied to the row yet still raises the tier the gate judges by.
   */
  signalPoints?: number;
  tierFloor?: Tier | null;
  /** D48: the directory-change signals that scored points (freshRootKeys). */
  freshRoots?: readonly string[];
  /**
   * D81, D82: when the proof was given and what changed since. Read only when needsPassMarks says
   * so; a check that would pass without them is blocked as expired.
   */
  marks?: PassMarks;
  /** D86: the approved override, if any. Read only when needsOverride says so. */
  override?: GateOverride | null;
}

/**
 * The tier the gate judges by (F2): the stored tier, or the tier the stored signals and floor
 * imply, whichever is higher. Never lower than the row.
 */
export function gateTier(check: StoredCheck): Tier {
  const points = Math.max(0, Math.min(MAX_SCORE, check.signalPoints ?? 0));
  return maxTier(check.tier, tierFor(points, check.tierFloor ?? null));
}

export type StorageRead =
  /** upgradePending: the read failed on a missing table or column (a migration hasn't run). */
  | {
      ok: false;
      upgradePending?: boolean;
      /** Audit C26: the gate is on the Create transition, so there is no request to read yet. */
      onCreate?: boolean;
    }
  | {
      ok: true;
      /**
       * purged (D73): the retention policy deleted this request's finished check; the
       * classification stays, marked. Read only when there is no check (needsPurgedRead).
       */
      classification: { mapped: boolean; purged?: boolean } | null;
      check: StoredCheck | null;
    };

export type LookupResult = { ok: true; mapped: boolean } | { ok: false };

export interface GateInput {
  gate: GateKind;
  mode: Mode;
  issueKey: string;
  storage: StorageRead;
  /** Only consulted when storage holds neither a check nor a classification. */
  lookup?: LookupResult;
  /** The validator's clock and the policy's proof lifetime (D81). */
  nowMs: number;
  proofHours: number;
  /** Who moves the request (the validator's user.accountId). Only an override asks (D86). */
  actorAccountId?: string | null;
}

export type GateReason =
  | 'check_verified'
  | 'override'
  | 'check_finished'
  | 'check_open'
  | 'check_denied'
  | 'check_locked'
  | 'check_withdrawn'
  | 'check_purged'
  | 'check_unknown'
  | 'proof_short'
  | 'proof_expired'
  | 'request_changed'
  | 'unmapped'
  | 'assessing'
  | 'lookup_failed'
  | 'storage_failed'
  | 'upgrade_pending'
  | 'on_create';

export type GatePath = 'storage' | 'lookup';

export interface GateDecision {
  /** What the validator returns to Jira. */
  result: boolean;
  errorMessage?: string;
  /** Enforce mode would have blocked (true for real blocks too). */
  wouldHaveBlocked: boolean;
  path: GatePath;
  reason: GateReason;
  /** The block message enforce mode would show; kept for the ledger in monitor mode. */
  blockMessage?: string;
}

/** True when the validator must make the one request-type lookup (D14). */
export function needsLookup(storage: StorageRead): boolean {
  return storage.ok && storage.check === null && storage.classification === null;
}

/**
 * D73: true only when storage holds a mapped classification and no check, the one case where a
 * purge matters. A request with a check never reads the purge mark, and the read is app storage
 * only: it never adds a Jira call.
 */
export function needsPurgedRead(storage: StorageRead): boolean {
  return storage.ok && storage.check === null && storage.classification?.mapped === true;
}

/**
 * D81, D82: true only when the verified gate is about to pass a check, the one case where the
 * proof's age and later changes matter. One more app-storage read; Cancel never makes it.
 */
export function needsPassMarks(gate: GateKind, storage: StorageRead): boolean {
  if (gate !== 'verified' || !storage.ok || !storage.check) return false;
  const check = storage.check;
  return (
    effectiveStatus(check) === 'verified' &&
    proofStatus(gateTier(check), check.passedTypes, check.freshRoots ?? []).met
  );
}

/**
 * D86: true only when the verified gate is about to block an open check, the one case an override
 * can change. One more app-storage read there; a normal pass and Cancel never make it. A denied
 * factor makes the check denied, so nothing is read then.
 */
export function needsOverride(gate: GateKind, storage: StorageRead): boolean {
  return (
    gate === 'verified' &&
    storage.ok &&
    storage.check !== null &&
    effectiveStatus(storage.check) === 'open'
  );
}

export function purgedGateMessage(key: string): string {
  return `Countersign's record of ${key} was purged under the retention policy, so it can't be completed. Raise a new request.`;
}

/**
 * Fail closed, as any unreadable storage does, but say why: right after an install, or after an
 * update whose database upgrade hasn't run, the tables the gate reads may not exist yet (fix 2).
 */
export function upgradePendingMessage(key: string): string {
  return (
    `Countersign is finishing a database upgrade, so it can't check ${key} yet. Try again in a ` +
    `few minutes. If this keeps happening, a Jira admin can select Run upgrade now on ` +
    `${SETUP_PAGE_NAME}.`
  );
}

/** Audit C26: Jira sends no request id on Create, so nothing can be checked there. */
export const ON_CREATE_MESSAGE =
  "Countersign can't check a request while it is being created. A Jira admin needs to move its " +
  'condition from the Create transition to the one that completes the request.';

export const LOOKUP_FAILED_MESSAGE =
  "Countersign couldn't confirm this request. Try again in a minute.";

interface Verdict {
  pass: boolean;
  reason: GateReason;
  message?: string;
}

function unknownStatus(key: string): Verdict {
  return {
    pass: false,
    reason: 'check_unknown',
    message: `Countersign: the check for ${key} is in a state this version doesn't recognise. Try again in a minute.`,
  };
}

/** A denied factor makes the check denied, even before the check row catches up (finding 3). */
export function effectiveStatus(check: StoredCheck): string {
  if (check.hasDeniedFactor && check.status !== 'withdrawn') return 'denied';
  return check.status;
}

/** The block on a denied check, worded by who denied it. */
function deniedGateMessage(by: DeniedBy, key: string): string {
  switch (by) {
    case 'manager':
      return `Countersign: the manager rejected ${key}, so it can't be completed. Cancel it instead.`;
    case 'teammate':
      return `Countersign: a teammate asked to vouch for the requester rejected ${key}, so it can't be completed. Cancel it instead.`;
    case 'callback':
      return `Countersign: the person said on a callback to their number on file that they didn't ask for ${key}, so it can't be completed. Cancel it instead.`;
    case 'report':
      return `Countersign: an agent reported ${key} as a possible impersonation, so it can't be completed. Cancel it instead.`;
    case 'owner':
      return `Countersign: the account owner said they didn't ask for ${key}, so it can't be completed. Cancel it instead.`;
  }
}

function fromCheck(
  gate: GateKind,
  key: string,
  check: StoredCheck,
  nowMs: number,
  proofHours: number,
  actorAccountId: string | null,
): Verdict {
  const status = effectiveStatus(check) as CheckStatus;
  const tier = gateTier(check);
  const fresh = check.freshRoots ?? [];
  if (gate === 'verified') {
    switch (status) {
      case 'verified': {
        const proof = proofStatus(tier, check.passedTypes, fresh);
        if (proof.met) {
          const block = proofBlock(check.marks, nowMs, proofHours);
          if (!block) return { pass: true, reason: 'check_verified' };
          return {
            pass: false,
            reason: block === 'expired' ? 'proof_expired' : 'request_changed',
            message: proofBlockMessage(block, key, proofHours),
          };
        }
        return {
          pass: false,
          reason: 'proof_short',
          message:
            `Countersign: proof for ${key} no longer meets its tier: ` +
            `${describeMissing(tier, check.passedTypes, fresh)} Refresh the Countersign panel.`,
        };
      }
      case 'open':
        if (overridePasses(check.override, { nowMs, actorAccountId, tier })) {
          return { pass: true, reason: 'override' };
        }
        return {
          pass: false,
          reason: 'check_open',
          message:
            `Countersign: ${key} can't be completed until the requester's identity is verified: ` +
            `${describeMissing(tier, check.passedTypes, fresh)} Use the Countersign panel.`,
        };
      case 'denied':
        return {
          pass: false,
          reason: 'check_denied',
          message: deniedGateMessage(deniedByTypes(check.deniedTypes ?? []), key),
        };
      case 'locked':
        return {
          pass: false,
          reason: 'check_locked',
          message: `Countersign: the check for ${key} is locked after repeated wrong codes, so the request can't be completed. Withdraw the check with a reason in the Countersign panel, then cancel the request.`,
        };
      case 'withdrawn':
        return {
          pass: false,
          reason: 'check_withdrawn',
          message: `Countersign: the check for ${key} was withdrawn, so the request can't be completed. It can still be cancelled.`,
        };
      default:
        return unknownStatus(key);
    }
  }
  // finished-gate (Cancel request): any finished check passes.
  switch (status) {
    case 'verified':
    case 'denied':
    case 'withdrawn':
      return { pass: true, reason: 'check_finished' };
    case 'locked':
      return {
        pass: false,
        reason: 'check_locked',
        message: `Countersign: the check for ${key} is locked. Withdraw it with a reason in the Countersign panel before cancelling.`,
      };
    case 'open':
      return {
        pass: false,
        reason: 'check_open',
        message: `Countersign: ${key} has an identity check that isn't finished. Verify the requester, or withdraw the check with a reason in the Countersign panel, before cancelling.`,
      };
    default:
      return unknownStatus(key);
  }
}

/**
 * D73: the retention policy purged this request's finished check. Completing it stays blocked
 * (no proof is left to judge), and a fresh check is never made for it; Cancel passes, since the
 * check was finished.
 */
function purged(gate: GateKind, key: string): Verdict {
  return gate === 'verified'
    ? { pass: false, reason: 'check_purged', message: purgedGateMessage(key) }
    : { pass: true, reason: 'check_purged' };
}

function assessing(key: string): Verdict {
  return {
    pass: false,
    reason: 'assessing',
    message: `Countersign is still assessing ${key}. Try again in a minute.`,
  };
}

export function decideGate(input: GateInput): GateDecision {
  const { storage, issueKey: key } = input;
  let verdict: Verdict;
  let path: GatePath = 'storage';

  if (!storage.ok && storage.onCreate) {
    verdict = { pass: false, reason: 'on_create', message: ON_CREATE_MESSAGE };
  } else if (!storage.ok) {
    verdict = storage.upgradePending
      ? { pass: false, reason: 'upgrade_pending', message: upgradePendingMessage(key) }
      : {
          pass: false,
          reason: 'storage_failed',
          message: `Countersign couldn't read its records for ${key}. Try again in a minute.`,
        };
  } else if (storage.check) {
    verdict = fromCheck(
      input.gate,
      key,
      storage.check,
      input.nowMs,
      input.proofHours,
      input.actorAccountId ?? null,
    );
  } else if (storage.classification) {
    verdict = !storage.classification.mapped
      ? { pass: true, reason: 'unmapped' }
      : storage.classification.purged === true
        ? purged(input.gate, key)
        : assessing(key);
  } else {
    path = 'lookup';
    const lookup = input.lookup ?? { ok: false };
    if (!lookup.ok) {
      verdict = { pass: false, reason: 'lookup_failed', message: LOOKUP_FAILED_MESSAGE };
    } else {
      verdict = lookup.mapped ? assessing(key) : { pass: true, reason: 'unmapped' };
    }
  }

  if (verdict.pass) {
    return { result: true, wouldHaveBlocked: false, path, reason: verdict.reason };
  }
  if (input.mode === 'monitor') {
    return {
      result: true,
      wouldHaveBlocked: true,
      path,
      reason: verdict.reason,
      blockMessage: verdict.message,
    };
  }
  return {
    result: false,
    errorMessage: verdict.message,
    wouldHaveBlocked: true,
    path,
    reason: verdict.reason,
    blockMessage: verdict.message,
  };
}

/**
 * Audit B, F1: Cancel passed a denied or withdrawn check. That is the one way such a request is
 * meant to close, so the validator records it (its one async event) and D43 can tell it from a
 * request closed some other way.
 */
export function recordsFinishedPass(
  gate: GateKind,
  decision: GateDecision,
  check: StoredCheck | null,
): boolean {
  if (gate !== 'finished' || !check) return false;
  if (!decision.result || decision.wouldHaveBlocked || decision.reason !== 'check_finished') {
    return false;
  }
  const status = effectiveStatus(check);
  return status === 'denied' || status === 'withdrawn';
}

const PASS_REASONS: readonly GateReason[] = [
  'check_verified',
  'override',
  'check_finished',
  'check_purged',
];

/** D81: the gate let a sensitive request through. Recorded, so a second use of a check shows. */
export function recordsPass(decision: GateDecision): boolean {
  return decision.result && !decision.wouldHaveBlocked && PASS_REASONS.includes(decision.reason);
}

/**
 * D86: the event that records this decision couldn't be queued. For everything else only the entry
 * is lost; an override nobody would hear about is blocked instead. Monitor never blocks.
 */
export function afterUnqueued(decision: GateDecision, mode: Mode, issueKey: string): GateDecision {
  if (decision.reason !== 'override' || mode === 'monitor') return decision;
  const message = unrecordedOverrideMessage(issueKey);
  return {
    ...decision,
    result: false,
    errorMessage: message,
    wouldHaveBlocked: true,
    blockMessage: message,
  };
}
