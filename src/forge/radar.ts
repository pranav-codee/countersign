// The campaign radar (PHASE3-PLAN section 8; D63, D64). Runs from its queue when a check is
// created, when one is denied (the end of the impersonation response) and when a caller's number
// is recorded; never on a timer. A hit is stored once per rule and bucket, written to the ledger,
// opens a security request through step 6's code when a destination is set, and starts a
// lockdown when the admin turned that on. Logs carry ids, counts and timings only.
import type { AsyncEvent } from '@forge/events';
import {
  campaignDescription,
  campaignEvidence,
  campaignLabel,
  campaignSummary,
  hasNewChecks,
  isLockdownActive,
  LOCKDOWN_RECONCILE_LIMIT,
  radarHits,
  windowStart,
  type LockdownState,
  type RadarHit,
} from '../core/radar';
import type { Policy } from '../core/policy';
import { linkRelates } from './jira';
import { ensureSecurityRequest } from './securityRequest';
import { claimLockdownState, clearLockdownState, getPolicy } from './kvs/store';
import { currentLockdown } from './lockdown';
import { radarQueue, type RadarJob } from './queues';
import { reconcileCheck } from './reconcile';
import { isMigrationPending } from './schema';
import {
  endCampaignLockdown,
  insertCampaign,
  recentCampaignCheckIds,
  setCampaignLockdown,
} from './sql/campaigns';
import { describeError } from './sql/db';
import { writeLedger } from './sql/ledger';
import { PHASE3_MIGRATION } from './sql/migrations';
import { issueKeysFor, listOpenCheckIds, radarCounts } from './sql/radar';

/** The lockdown's immediate raise stops here; the sweep's reconcile does the rest (amendment 8). */
export const RADAR_BUDGET_MS = 20_000;

const HOUR = 3_600_000;

/** Queues one radar run. Never throws: the next event runs the radar anyway. */
export async function enqueueRadar(
  reason: RadarJob['reason'],
  checkId: string | null,
): Promise<void> {
  try {
    await radarQueue.push({ body: { reason, checkId } });
  } catch (error) {
    console.warn(
      `Radar not queued reason=${reason} check=${checkId ?? '-'}: ${describeError(error)}`,
    );
  }
}

export interface RadarResult {
  ran: boolean;
  hits: number;
  created: string[];
  /** Hits whose checks were all in an earlier campaign of the same rule (D69). */
  suppressed: string[];
  lockdownStarted: string | null;
  handled: number;
  left: number;
}

/** Ends a lockdown whose time is up: the campaign row, one ledger entry, then the KVS state. */
export async function endExpiredLockdown(nowMs: number): Promise<boolean> {
  const state = await currentLockdown();
  if (!state || isLockdownActive(state, nowMs)) return false;
  await endCampaignLockdown(state.campaignId, nowMs);
  await writeLedger({
    eventId: `campaign.lockdown_ended:${state.campaignId}`,
    checkId: null,
    issueId: null,
    eventType: 'campaign.lockdown_ended',
    actorAccountId: null,
    data: { campaignId: state.campaignId, rule: state.rule, untilMs: state.untilMs },
  });
  await clearLockdownState();
  console.log(`Lockdown ended campaign=${state.campaignId}`);
  return true;
}

/** Starts a lockdown for a new campaign unless one already runs. */
async function startLockdown(
  hit: RadarHit,
  policy: Policy,
  nowMs: number,
): Promise<LockdownState | null> {
  if (!policy.lockdown.enabled) return null;
  // A lockdown whose time is up but the sweep hasn't ended yet is ended here first.
  await endExpiredLockdown(nowMs);
  const state: LockdownState = {
    campaignId: hit.campaignId,
    rule: hit.rule,
    startedAtMs: nowMs,
    untilMs: nowMs + policy.lockdown.hours * HOUR,
  };
  if (!(await claimLockdownState(state))) return null;
  await setCampaignLockdown(hit.campaignId, state.untilMs);
  await writeLedger({
    eventId: `campaign.lockdown_started:${hit.campaignId}`,
    checkId: null,
    issueId: null,
    eventType: 'campaign.lockdown_started',
    actorAccountId: null,
    data: {
      campaignId: hit.campaignId,
      rule: hit.rule,
      untilMs: state.untilMs,
      hours: policy.lockdown.hours,
    },
  });
  return state;
}

/** D64: raise open checks now, newest first, until the budget runs out. */
export async function raiseOpenChecks(
  policy: Policy,
  overBudget: () => boolean,
): Promise<{ handled: number; left: number }> {
  const ids = await listOpenCheckIds(LOCKDOWN_RECONCILE_LIMIT);
  let handled = 0;
  for (const id of ids) {
    if (overBudget()) break;
    try {
      await reconcileCheck(id, { policy, lockdown: true });
    } catch (error) {
      console.warn(`Lockdown raise failed check=${id}: ${describeError(error)}`);
    }
    handled += 1;
  }
  return { handled, left: ids.length - handled };
}

/**
 * Links a new campaign request to each listed request, as step 6's link step does: best effort,
 * tried once, counts only in the log.
 */
export async function linkCampaignRequests(
  campaignId: string,
  securityKey: string,
  issueKeys: readonly string[],
): Promise<{ linked: number; failed: number }> {
  let linked = 0;
  let failed = 0;
  for (const key of issueKeys) {
    try {
      await linkRelates(key, securityKey);
      linked += 1;
    } catch {
      failed += 1;
    }
  }
  console.log(`Campaign links campaign=${campaignId} linked=${linked} failed=${failed}`);
  return { linked, failed };
}

async function securityRequest(hit: RadarHit, policy: Policy, lockdown: LockdownState | null) {
  if (!policy.securityDestination) return null;
  try {
    const issueKeys = await issueKeysFor(hit.checkIds);
    const result = await ensureSecurityRequest({
      ref: `campaign:${hit.campaignId}`,
      label: campaignLabel(hit.campaignId),
      destination: policy.securityDestination,
      summary: campaignSummary(hit.rule),
      description: campaignDescription({
        hit,
        issueKeys,
        lockdownUntilMs: lockdown?.untilMs ?? null,
      }),
    });
    // Only a request made now gets links; a reused one was linked when it was made.
    if (result.created) await linkCampaignRequests(hit.campaignId, result.key, issueKeys);
    await writeLedger({
      eventId: `campaign.security_request:${hit.campaignId}`,
      checkId: null,
      issueId: null,
      eventType: 'campaign.security_request',
      actorAccountId: null,
      data: { campaignId: hit.campaignId, key: result.key },
    });
    return result.key;
  } catch (error) {
    console.warn(
      `Campaign security request failed campaign=${hit.campaignId}: ${describeError(error)}`,
    );
    return null;
  }
}

export async function runRadar(
  nowMs: number,
  overBudget: () => boolean,
  policyIn?: Policy,
): Promise<RadarResult> {
  const result: RadarResult = {
    ran: false,
    hits: 0,
    created: [],
    suppressed: [],
    lockdownStarted: null,
    handled: 0,
    left: 0,
  };
  if (await isMigrationPending(PHASE3_MIGRATION)) return result;
  result.ran = true;
  const policy = policyIn ?? (await getPolicy());
  const hits = radarHits(await radarCounts(nowMs), nowMs);
  result.hits = hits.length;
  for (const hit of hits) {
    // D69: the same evidence after a bucket boundary is not a new campaign.
    const prior = await recentCampaignCheckIds(hit.rule, windowStart(hit.rule, nowMs));
    if (!hasNewChecks(hit, prior)) {
      result.suppressed.push(hit.campaignId);
      console.log(
        `Radar suppressed rule=${hit.rule} campaign=${hit.campaignId} reason=no_new_checks`,
      );
      continue;
    }
    if (!(await insertCampaign(hit, campaignEvidence(hit), nowMs))) continue;
    result.created.push(hit.campaignId);
    await writeLedger({
      eventId: `campaign.detected:${hit.campaignId}`,
      checkId: null,
      issueId: null,
      eventType: 'campaign.detected',
      actorAccountId: null,
      data: {
        campaignId: hit.campaignId,
        rule: hit.rule,
        count: hit.count,
        threshold: hit.threshold,
      },
    });
    const lockdown = result.lockdownStarted ? null : await startLockdown(hit, policy, nowMs);
    if (lockdown) result.lockdownStarted = hit.campaignId;
    await securityRequest(hit, policy, lockdown);
  }
  if (result.lockdownStarted) {
    const raised = await raiseOpenChecks(policy, overBudget);
    result.handled = raised.handled;
    result.left = raised.left;
  }
  return result;
}

export async function runRadarJob(event: AsyncEvent<RadarJob>): Promise<void> {
  const started = Date.now();
  const reason = typeof event.body?.reason === 'string' ? event.body.reason : '-';
  try {
    const r = await runRadar(started, () => Date.now() - started > RADAR_BUDGET_MS);
    console.log(
      `Radar reason=${reason} ran=${r.ran} hits=${r.hits} created=${r.created.join(',') || '-'} suppressed=${r.suppressed.length} lockdown=${r.lockdownStarted ?? '-'} handled=${r.handled} left=${r.left} ms=${Date.now() - started}`,
    );
  } catch (error) {
    console.warn(`Radar failed reason=${reason}: ${describeError(error)}`);
  }
}
