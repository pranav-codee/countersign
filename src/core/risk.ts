// The deterministic risk engine (PLAN.md "Risk engine and AI layer", Phase 1 signals).
// Pure: the same facts always give the same score, and every point carries a reason.
import { CUES_KEY, cueSignal, type CueReading } from './cues';
import { campaignSignal } from './radar';
import { chooseZone, isOutsideWorkingHours } from './time';
import { TIERS, type Signal, type Tier } from './types';

export const MAX_SCORE = 100;

/** PLAN.md section 2: Low 0-29, Elevated 30-59, High 60-79, Critical 80-100. */
export function tierFromScore(score: number): Tier {
  if (score >= 80) return 'critical';
  if (score >= 60) return 'high';
  if (score >= 30) return 'elevated';
  return 'low';
}

export function maxTier(a: Tier, b: Tier): Tier {
  return TIERS.indexOf(a) >= TIERS.indexOf(b) ? a : b;
}

/** The tier is never lower than the floor (set to Critical by "This wasn't me"). */
export function tierFor(score: number, floor: Tier | null): Tier {
  const fromScore = tierFromScore(score);
  return floor ? maxTier(fromScore, floor) : fromScore;
}

export function totalScore(signals: readonly Pick<Signal, 'points'>[]): number {
  const sum = signals.reduce((acc, s) => acc + Math.max(0, s.points), 0);
  return Math.min(MAX_SCORE, sum);
}

export const POINTS = {
  onBehalf: 30,
  email: 15,
  api: 10,
  outsideHours: 5,
  lockout: 20,
  confirmationTampered: 30,
  privileged: 20,
  managerRecentlyChanged: 30,
  notInDirectory: 30,
  numberRecentlySet: 30,
  callbackNotOnFile: 15,
  callbackReused: 30,
  contactMismatch: 20,
  numberImpersonation: 40,
} as const;

/** D41 and D42: a trust-root value set this recently adds risk. */
export const RECENT_CHANGE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface RiskFacts {
  creatorId: string | null;
  /** The subject: the reporter when the request was created. */
  reporterId: string | null;
  /** Countersign's own account (D2). Requests it creates never score as "on behalf". */
  appAccountId: string | null;
  /** Raw value of JSM's request.channel.type property, or null when it is missing. */
  channel: string | null;
  createdAtMs: number | null;
  subjectTimeZone: string | null;
  fallbackTimeZone: string | null;
  /** The directory's privileged flag for the subject; null when they have no row (D38). */
  privileged: boolean | null;
  /**
   * D42: when the subject's manager on file was last set (added, changed or removed). Null when
   * it hasn't been set since the initial import; undefined when the subject has no row or the
   * time couldn't be read, which makes the signal unavailable.
   */
  managerSetAtMs?: number | null;
  /**
   * Step 5: the subject's number on file. Undefined when the subject has no directory row or it
   * wasn't read, which makes the three number signals unavailable.
   * - hasNumber: the row has a number;
   * - setAtMs (D41): when it was last set; null since the initial import (exempt);
   * - sharedWith: how many other rows carry the same keyed hash.
   */
  phone?: { hasNumber: boolean; setAtMs: number | null; sharedWith: number };
  /**
   * D47: whether the directory has any row at all, and whether the subject has one. Undefined
   * when there is no subject or it wasn't read, which makes the signal unavailable. D78: with no
   * row at all, whether the subject's account is a help center one.
   */
  directory?: { hasRows: boolean; hasEntry: boolean; helpCenterAccount?: boolean };
  /** When the request is assessed; D42 counts the 14 days back from here. */
  nowMs?: number;
  /**
   * The cue reader's result (PLAN.md: +5 to +10 per cue type, at most +25). Absent when the
   * request's text wasn't read: the cue signal then stays "not yet available".
   */
  cues?: CueReading;
  /** D64: a campaign lockdown is on when the check is scored (+20, Critical floor). */
  lockdown?: boolean;
}

export interface RiskResult {
  score: number;
  tier: Tier;
  signals: Signal[];
}

function provenanceSignal(facts: RiskFacts): Signal {
  const key = 'provenance';
  if (!facts.creatorId || !facts.reporterId) {
    return { key, points: 0, available: true, reason: 'Creator or reporter not available' };
  }
  if (facts.creatorId === facts.reporterId) {
    return { key, points: 0, available: true, reason: 'Raised by the requester themselves' };
  }
  if (facts.appAccountId && facts.creatorId === facts.appAccountId) {
    return { key, points: 0, available: true, reason: 'Raised by Countersign itself' };
  }
  return {
    key,
    points: POINTS.onBehalf,
    available: true,
    reason: 'Raised by someone other than the requester, on their behalf',
  };
}

function channelSignal(channel: string | null): Signal {
  const key = 'channel';
  switch (channel) {
    case 'email':
      return { key, points: POINTS.email, available: true, reason: 'Arrived by email' };
    case 'api':
      return {
        key,
        points: POINTS.api,
        available: true,
        reason: 'Arrived through the API (includes Slack and Teams)',
      };
    case 'portal':
      return { key, points: 0, available: true, reason: 'Arrived through the help center' };
    case 'anonymousportal':
      return {
        key,
        points: 0,
        available: true,
        reason: 'Arrived through the help center without sign-in',
      };
    case 'jira':
      return { key, points: 0, available: true, reason: 'Created in Jira by an agent' };
    case null:
      return { key, points: 0, available: true, reason: 'Request channel not available' };
    default:
      return {
        key,
        points: 0,
        available: true,
        reason: `Request channel "${channel.slice(0, 32)}" is not scored`,
      };
  }
}

function timingSignal(facts: RiskFacts): Signal {
  const key = 'timing';
  if (facts.createdAtMs === null || !Number.isFinite(facts.createdAtMs)) {
    return { key, points: 0, available: true, reason: 'Creation time not available' };
  }
  const { zone, source } = chooseZone(facts.subjectTimeZone, facts.fallbackTimeZone);
  const where =
    source === 'subject' ? "in the requester's time zone" : `in ${zone} (requester's zone unknown)`;
  if (isOutsideWorkingHours(facts.createdAtMs, zone)) {
    return {
      key,
      points: POINTS.outsideHours,
      available: true,
      reason: `Created outside working hours (08:00 to 18:00, Monday to Friday) ${where}`,
    };
  }
  return { key, points: 0, available: true, reason: `Created during working hours ${where}` };
}

function privilegedSignal(privileged: boolean | null): Signal {
  const key = 'privileged';
  if (privileged === null) {
    return {
      key,
      points: 0,
      available: false,
      reason: "Privileged target: the requester isn't in the directory",
    };
  }
  return privileged
    ? {
        key,
        points: POINTS.privileged,
        available: true,
        reason: 'The account is marked privileged in the directory',
      }
    : { key, points: 0, available: true, reason: 'Not marked privileged in the directory' };
}

export const MANAGER_RECENTLY_CHANGED_KEY = 'manager_recently_changed';

/**
 * D41's signal (step 5 scores it): the number on file was set in the last 14 days. The key is
 * fixed now because D48 reads it to decide which factors rest on a fresh directory value.
 */
export const NUMBER_RECENTLY_SET_KEY = 'number_recently_set';

export const REQUESTER_NOT_IN_DIRECTORY_KEY = 'requester_not_in_directory';

/**
 * D47: once a site keeps a directory, a requester who isn't in it adds +30: nobody on file can
 * vouch for them, and a fresh account made for the attack is never in it. D78 amends it: while the
 * directory is empty, a help center account adds the same +30, because anyone can open one under
 * any name and nothing on the site says who it belongs to. An Atlassian account still scores
 * nothing then: the signal is unavailable until a directory is imported.
 */
export function directoryPresenceSignal(d: RiskFacts['directory']): Signal {
  const key = REQUESTER_NOT_IN_DIRECTORY_KEY;
  if (!d) {
    return {
      key,
      points: 0,
      available: false,
      reason: 'Requester not in the directory: no requester to look up',
    };
  }
  if (!d.hasRows && d.helpCenterAccount === true) {
    return {
      key,
      points: POINTS.notInDirectory,
      available: true,
      reason:
        "The requester isn't in the directory: they use a help center account, and the directory is empty",
    };
  }
  if (!d.hasRows) {
    return {
      key,
      points: 0,
      available: false,
      reason: 'Requester not in the directory: the directory is empty',
    };
  }
  if (d.hasEntry) {
    return { key, points: 0, available: true, reason: 'The requester is in the directory' };
  }
  return {
    key,
    points: POINTS.notInDirectory,
    available: true,
    reason: "The requester isn't in the directory",
  };
}

/** Whole days since the change. Under one day isn't "today": it can be yesterday's evening. */
function daysAgoText(days: number): string {
  if (days <= 0) return 'in the last 24 hours';
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

/**
 * D42: the manager is a trust root (they approve for the subject), so a manager set in the last
 * 14 days adds +30: the attack is to get the manager changed to an accomplice, who then
 * approves. Only the initial import (or the baseline) is exempt, by leaving the time NULL.
 */
export function managerChangeSignal(
  setAtMs: number | null | undefined,
  nowMs: number | undefined,
): Signal {
  const key = MANAGER_RECENTLY_CHANGED_KEY;
  if (setAtMs === undefined || nowMs === undefined) {
    return {
      key,
      points: 0,
      available: false,
      reason: "Recent manager change: the requester isn't in the directory",
    };
  }
  if (setAtMs !== null && nowMs - setAtMs < RECENT_CHANGE_DAYS * DAY_MS) {
    return {
      key,
      points: POINTS.managerRecentlyChanged,
      available: true,
      reason: `Manager on file changed ${daysAgoText(Math.floor((nowMs - setAtMs) / DAY_MS))}`,
    };
  }
  return {
    key,
    points: 0,
    available: true,
    reason: `Manager on file not changed in the last ${RECENT_CHANGE_DAYS} days`,
  };
}

export const CALLBACK_NOT_ON_FILE_KEY = 'callback_not_on_file';
export const CALLBACK_REUSED_KEY = 'callback_reused';

/**
 * D41 (agreed 8 Dec): the number on file is the callback's trust root, so a number set in the
 * last 14 days adds +30: the attack is to get the number changed, then answer the callback. The
 * initial import is exempt (a NULL time). Without a number there is no callback to attack; "not
 * on file" scores that instead.
 */
export function phoneChangeSignal(phone: RiskFacts['phone'], nowMs: number | undefined): Signal {
  const key = NUMBER_RECENTLY_SET_KEY;
  if (!phone || nowMs === undefined) {
    return {
      key,
      points: 0,
      available: false,
      reason: "Recent number change: the requester isn't in the directory",
    };
  }
  if (!phone.hasNumber) {
    return { key, points: 0, available: true, reason: 'No number on file to have changed' };
  }
  const setAt = phone.setAtMs;
  if (setAt !== null && nowMs - setAt < RECENT_CHANGE_DAYS * DAY_MS) {
    return {
      key,
      points: POINTS.numberRecentlySet,
      available: true,
      reason: `Number on file set ${daysAgoText(Math.floor((nowMs - setAt) / DAY_MS))}`,
    };
  }
  return {
    key,
    points: 0,
    available: true,
    reason: `Number on file not set in the last ${RECENT_CHANGE_DAYS} days`,
  };
}

/**
 * Step 5 (decision 2): +15 when the requester has a directory row without a number, so no
 * callback can be made. With no row at all it is unavailable: D47 already scores that.
 */
export function callbackNotOnFileSignal(phone: RiskFacts['phone']): Signal {
  const key = CALLBACK_NOT_ON_FILE_KEY;
  if (!phone) {
    return {
      key,
      points: 0,
      available: false,
      reason: "Callback number not on file: the requester isn't in the directory",
    };
  }
  return phone.hasNumber
    ? { key, points: 0, available: true, reason: 'A callback number is on file' }
    : {
        key,
        points: POINTS.callbackNotOnFile,
        available: true,
        reason: 'Callback number not on file',
      };
}

/**
 * Step 5 (decision 3): +30 when the requester's number on file is also on another person's row,
 * compared by keyed hash only. The other person is never named. Numbers callers give belong to
 * the campaign radar (cut).
 */
export function callbackReusedSignal(phone: RiskFacts['phone']): Signal {
  const key = CALLBACK_REUSED_KEY;
  if (!phone) {
    return {
      key,
      points: 0,
      available: false,
      reason: "Number shared with another person: the requester isn't in the directory",
    };
  }
  if (!phone.hasNumber) {
    return { key, points: 0, available: true, reason: 'No number on file to compare' };
  }
  return phone.sharedWith > 0
    ? {
        key,
        points: POINTS.callbackReused,
        available: true,
        reason: 'Number on file is also on file for another person',
      }
    : {
        key,
        points: 0,
        available: true,
        reason: "Number on file isn't on file for anyone else",
      };
}

/** Signals from PLAN.md that later phases build. Typed stubs: they always score 0. */
export const STUB_SIGNALS: readonly { key: string; label: string }[] = [
  { key: 'subject', label: 'Request is about someone other than the reporter' },
  { key: 'owner_active', label: 'Owner active in the last hour while claiming a lockout' },
  { key: 'cues', label: 'Social-engineering cues' },
];

export function stubSignals(): Signal[] {
  return STUB_SIGNALS.map((s) => ({
    key: s.key,
    points: 0,
    available: false,
    reason: `${s.label}: not yet available`,
  }));
}

/** D17: three wrong codes add points and can move the check up a tier. */
export function lockoutSignal(lockoutNumber: number): Signal {
  return {
    key: `lockout_${lockoutNumber}`,
    points: POINTS.lockout,
    available: true,
    reason: '3 wrong codes entered',
  };
}

export const CONFIRMATION_TAMPERED_KEY = 'confirmation_tampered';

/**
 * D29: someone changed the reporter of one of this request's confirmation requests, pointing the
 * owner check at a different account. Scored once per check, whoever did it.
 */
export function confirmationTamperedSignal(): Signal {
  return {
    key: CONFIRMATION_TAMPERED_KEY,
    points: POINTS.confirmationTampered,
    available: true,
    reason: 'Someone changed who a confirmation request was for',
  };
}

export function scoreRequest(facts: RiskFacts): RiskResult {
  const signals = [
    provenanceSignal(facts),
    channelSignal(facts.channel),
    timingSignal(facts),
    privilegedSignal(facts.privileged),
    directoryPresenceSignal(facts.directory),
    managerChangeSignal(facts.managerSetAtMs, facts.nowMs),
    phoneChangeSignal(facts.phone, facts.nowMs),
    callbackNotOnFileSignal(facts.phone),
    callbackReusedSignal(facts.phone),
    campaignSignal(facts.lockdown === true),
    ...stubSignals().map((s) => (s.key === CUES_KEY && facts.cues ? cueSignal(facts.cues) : s)),
  ];
  const score = totalScore(signals);
  return { score, tier: tierFromScore(score), signals };
}

export const CONTACT_MISMATCH_KEY = 'contact_mismatch';
export const NUMBER_IMPERSONATION_KEY = 'number_impersonation';

/**
 * Step 6: +20 when the number the caller gave isn't the subject's number on file. Both are keyed
 * hashes under the same key (D37). Null (no signal) without a number on file, or on a match.
 */
export function contactMismatchSignal(
  callerHash: string,
  onFileHash: string | null,
): Signal | null {
  if (!onFileHash || onFileHash === callerHash) return null;
  return {
    key: CONTACT_MISMATCH_KEY,
    points: POINTS.contactMismatch,
    available: true,
    reason: "The number the caller gave isn't the number on file",
  };
}

/**
 * Step 6: +40 when the number the caller gave was recorded on another check that is denied. The
 * count never includes this check's own rows, and the reason names no request.
 */
export function numberImpersonationSignal(deniedElsewhere: number): Signal | null {
  if (deniedElsewhere <= 0) return null;
  return {
    key: NUMBER_IMPERSONATION_KEY,
    points: POINTS.numberImpersonation,
    available: true,
    reason: 'The number the caller gave was used in a reported impersonation',
  };
}
