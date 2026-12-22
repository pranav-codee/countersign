// The campaign radar (PHASE3-PLAN section 8; D63, D64). Pure: the four rules, deterministic
// campaign ids, the evidence a campaign keeps, the campaign signal and the lockdown state.
// The radar runs when something happens (a check created or denied, a caller's number
// recorded), never on a timer. Demo checks never count.
import { SETUP_PAGE_NAME } from './adminPages';
import type { Signal } from './types';

export const RADAR_RULES = ['R1', 'R2', 'R3', 'R4'] as const;
export type RadarRule = (typeof RADAR_RULES)[number];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface RuleSpec {
  threshold: number;
  windowMs: number;
  /** Campaign ids are `{rule}:{floor(now / bucketMs)}`: one campaign per rule per bucket. */
  bucketMs: number;
  text: string;
}

/** PHASE3-PLAN section 8's defaults. */
export const RULES: Record<RadarRule, RuleSpec> = {
  R1: {
    threshold: 3,
    windowMs: HOUR,
    bucketMs: HOUR,
    text: 'Burst: 3 or more checks on privileged people within an hour',
  },
  R2: {
    threshold: 2,
    windowMs: 7 * DAY,
    bucketMs: DAY,
    text: 'Shared number: one number a caller gave, used for 2 or more people within 7 days',
  },
  R3: {
    threshold: 3,
    windowMs: DAY,
    bucketMs: DAY,
    text: 'Repeated pretext: the same cue phrase in 3 or more requests within 24 hours',
  },
  R4: {
    threshold: 2,
    windowMs: DAY,
    bucketMs: DAY,
    text: 'Denials: 2 or more denied checks within 24 hours',
  },
};

/** At most this many check ids are kept as a campaign's evidence. */
export const EVIDENCE_IDS = 10;

/** What one rule's indexed count found: the matching checks, newest first. */
export interface RuleCount {
  rule: RadarRule;
  /** Distinct checks (R1, R3, R4) or distinct subjects (R2). */
  count: number;
  checkIds: readonly string[];
}

export interface RadarHit {
  rule: RadarRule;
  campaignId: string;
  count: number;
  threshold: number;
  windowStartMs: number;
  windowEndMs: number;
  checkIds: string[];
}

export function campaignId(rule: RadarRule, nowMs: number): string {
  return `${rule}:${Math.floor(nowMs / RULES[rule].bucketMs)}`;
}

export function windowStart(rule: RadarRule, nowMs: number): number {
  return nowMs - RULES[rule].windowMs;
}

/** The rules whose count reached its threshold. */
export function radarHits(counts: readonly RuleCount[], nowMs: number): RadarHit[] {
  return counts
    .filter((c) => c.count >= RULES[c.rule].threshold)
    .map((c) => ({
      rule: c.rule,
      campaignId: campaignId(c.rule, nowMs),
      count: c.count,
      threshold: RULES[c.rule].threshold,
      windowStartMs: windowStart(c.rule, nowMs),
      windowEndMs: nowMs,
      checkIds: [...new Set(c.checkIds)].slice(0, EVIDENCE_IDS),
    }));
}

const CHECK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A campaign's evidence: counts and check ids only. Never a number hash, a phrase, a name or an
 * account id; a value that isn't a check id is dropped (M).
 */
export function campaignEvidence(hit: RadarHit): string {
  return JSON.stringify({
    rule: hit.rule,
    count: hit.count,
    threshold: hit.threshold,
    windowMinutes: Math.round((hit.windowEndMs - hit.windowStartMs) / MINUTE),
    checkIds: hit.checkIds.filter((id) => CHECK_ID.test(id)),
  });
}

/** The check ids a stored campaign's evidence holds; anything else in it is ignored. */
export function evidenceCheckIds(evidence: string): string[] {
  try {
    const parsed = JSON.parse(evidence) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return [];
    const ids = (parsed as Record<string, unknown>).checkIds;
    return Array.isArray(ids)
      ? ids.filter((x): x is string => typeof x === 'string' && CHECK_ID.test(x))
      : [];
  } catch {
    return [];
  }
}

/**
 * Campaign novelty (D69). Ids are bucketed but windows slide, so after a bucket boundary the same
 * checks would fire the rule again. A hit is new only when at least one of its check ids is in
 * none of the evidence of the same rule's campaigns created within that rule's window. With no
 * such campaign, it is new.
 */
export function hasNewChecks(
  hit: RadarHit,
  priorEvidence: readonly (readonly string[])[],
): boolean {
  if (priorEvidence.length === 0) return true;
  const seen = new Set(priorEvidence.flat());
  return hit.checkIds.some((id) => !seen.has(id));
}

// ---------- the campaign signal and the lockdown ----------

export const CAMPAIGN_KEY = 'campaign';
export const CAMPAIGN_POINTS = 20;

export function campaignSignal(lockdown: boolean): Signal {
  return lockdown
    ? {
        key: CAMPAIGN_KEY,
        points: CAMPAIGN_POINTS,
        available: true,
        reason: 'A campaign alert put Countersign in lockdown: every open check is Critical',
      }
    : { key: CAMPAIGN_KEY, points: 0, available: true, reason: 'No campaign lockdown' };
}

export interface LockdownState {
  campaignId: string;
  rule: RadarRule;
  startedAtMs: number;
  untilMs: number;
}

export function isLockdownActive(state: LockdownState | null, nowMs: number): boolean {
  return state !== null && nowMs < state.untilMs;
}

export function readLockdown(raw: unknown): LockdownState | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.campaignId !== 'string' ||
    !(RADAR_RULES as readonly string[]).includes(String(r.rule)) ||
    typeof r.startedAtMs !== 'number' ||
    typeof r.untilMs !== 'number'
  ) {
    return null;
  }
  return {
    campaignId: r.campaignId,
    rule: r.rule as RadarRule,
    startedAtMs: r.startedAtMs,
    untilMs: r.untilMs,
  };
}

export const LOCKDOWN_TEXT = {
  title: 'Campaign lockdown',
  body: (untilText: string, rule: RadarRule) =>
    `Countersign detected a possible campaign (${RULES[rule].text.split(':')[0]}). Until ${untilText}, every open check is Critical and needs an owner check or manager approval plus one more factor.`,
} as const;

export interface CampaignView {
  id: string;
  rule: RadarRule;
  ruleText: string;
  count: number;
  checkIds: string[];
  createdAtMs: number;
  windowStartMs: number;
  windowEndMs: number;
  lockdownUntilMs: number | null;
  endedAtMs: number | null;
  demo: boolean;
}

export function campaignView(row: {
  id: string;
  rule: string;
  evidence: string;
  createdAtMs: number;
  windowStartMs: number;
  windowEndMs: number;
  lockdownUntilMs: number | null;
  endedAtMs: number | null;
  demo: boolean;
}): CampaignView | null {
  if (!(RADAR_RULES as readonly string[]).includes(row.rule)) return null;
  const rule = row.rule as RadarRule;
  let evidence: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.evidence) as unknown;
    if (typeof parsed === 'object' && parsed !== null) evidence = parsed as Record<string, unknown>;
  } catch {
    evidence = {};
  }
  const ids = Array.isArray(evidence.checkIds)
    ? evidence.checkIds.filter((x): x is string => typeof x === 'string' && CHECK_ID.test(x))
    : [];
  return {
    id: row.id,
    rule,
    ruleText: RULES[rule].text,
    count: typeof evidence.count === 'number' ? evidence.count : 0,
    checkIds: ids,
    createdAtMs: row.createdAtMs,
    windowStartMs: row.windowStartMs,
    windowEndMs: row.windowEndMs,
    lockdownUntilMs: row.lockdownUntilMs,
    endedAtMs: row.endedAtMs,
    demo: row.demo,
  };
}

// ---------- the security request a campaign opens (D63, through step 6's code) ----------

/** A Jira label: lower case, no spaces or colons. */
export function campaignLabel(id: string): string {
  return `countersign-campaign-${id.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}

export function campaignSummary(rule: RadarRule): string {
  return `Countersign: possible campaign (${rule}, ${RULES[rule].text.split(':')[0]})`;
}

/**
 * Lines of the campaign's security request. Request keys, counts and times only: no names,
 * emails, numbers or phrases (decision 8 of step 6 applies here too).
 */
export function campaignDescription(input: {
  hit: RadarHit;
  issueKeys: readonly string[];
  lockdownUntilMs: number | null;
}): string[] {
  const { hit } = input;
  const iso = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 16);
  return [
    `Countersign's campaign radar fired rule ${hit.rule}: ${RULES[hit.rule].text}.`,
    `Seen: ${hit.count} (threshold ${hit.threshold}) between ${iso(hit.windowStartMs)} and ${iso(hit.windowEndMs)} UTC.`,
    input.issueKeys.length > 0
      ? `Requests: ${input.issueKeys.join(', ')}`
      : 'Requests: see the Countersign dashboard, Campaigns tab.',
    input.lockdownUntilMs === null
      ? `Lockdown: off. An admin can turn it on from ${SETUP_PAGE_NAME}.`
      : `Lockdown: on until ${iso(input.lockdownUntilMs)} UTC. Every open check is Critical.`,
    `Campaign: ${hit.campaignId}`,
    'Countersign puts no names, emails or phone numbers here. Open the requests for the details.',
  ];
}

/** The radar's run when a lockdown starts: the open checks it raises at once, at most. */
export const LOCKDOWN_RECONCILE_LIMIT = 100;
