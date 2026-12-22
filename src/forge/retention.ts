// Retention (D73): the daily purge of finished checks older than the policy's period, run by the
// hourly sweep's once-a-day work (D67 amended). Off until an admin turns it on. Each batch of 50
// writes what it is about to purge to KVS first, so a crash part way is finished by the next
// sweep, and records one retention.purged entry. The ledger is never purged; metrics_daily,
// campaigns and people refs stay (amendment 1, 15 Dec).
import { dayOf } from '../core/metrics';
import type { Policy } from '../core/policy';
import {
  addPurgeCounts,
  emptyPurgeCounts,
  purgeEventId,
  PURGEABLE_STATUSES,
  retentionCutoff,
  RETENTION_BATCH,
  RETENTION_BUDGET_MS,
  RETENTION_MAX_BATCHES,
  type PurgeCounts,
} from '../core/retention';
import type { ActionResponse } from './contracts';
import { deleteImpersonationKeys } from './kvs/impersonation';
import { deleteOverrideKeys } from './kvs/override';
import {
  getPendingPurge,
  markRetentionDone,
  putPendingPurge,
  retentionDoneFor,
  type PendingPurge,
} from './kvs/privacy';
import { isDevelopment } from './privacyProbe';
import { isMigrationPending } from './schema';
import { describeError } from './sql/db';
import { writeLedger } from './sql/ledger';
import { OVERRIDES_MIGRATION } from './sql/migrations';
import { overrideIdsOf } from './sql/overrides';
import {
  checksWithImpersonation,
  deleteCheckChildren,
  deletePurgeable,
  findFinishedCheckByKey,
  listPurgeCandidates,
  markPurged,
} from './sql/retention';

/**
 * One batch: mark, delete (guarded), delete what hung off the purged checks, record, clear the
 * pending record. Every step can run twice: a resumed batch repeats it and writes the same entry
 * once (deterministic event id). Counts are what this run removed.
 */
async function purgeBatch(
  pending: PendingPurge,
  nowMs: number,
  actorAccountId: string | null,
): Promise<PurgeCounts> {
  await markPurged(pending.checks, nowMs);
  const { kept } = await deletePurgeable(pending.checks, pending.cutoffMs);
  const keptIds = new Set(kept.map((k) => k.id));
  const gone = pending.checks.filter((c) => !keptIds.has(c.id)).map((c) => c.id);
  // D86: read before the rows go, so each override's security-request key goes with it.
  const overrides = await overrideIdsOf(gone);
  const children = await deleteCheckChildren(gone);
  for (const id of overrides) await deleteOverrideKeys(id);
  for (const checkId of await checksWithImpersonation(gone)) {
    await deleteImpersonationKeys(checkId);
  }
  const counts: PurgeCounts = { checks: gone.length, ...children, skipped: kept.length };
  if (gone.length > 0) {
    await writeLedger({
      eventId: purgeEventId(
        pending.cutoffMs,
        pending.checks.map((c) => c.id),
      ),
      checkId: null,
      issueId: null,
      eventType: 'retention.purged',
      actorAccountId,
      data: {
        days: pending.days,
        cutoffMs: pending.cutoffMs,
        checks: counts.checks,
        signals: counts.signals,
        factors: counts.factors,
        callerNumbers: counts.callerNumbers,
        cues: counts.cues,
        overrides: counts.overrides,
        skipped: counts.skipped,
        // Check ids are Countersign's own uuids, not personal data: which checks went.
        checkIds: gone,
      },
    });
  }
  await putPendingPurge(null);
  return counts;
}

export interface RetentionRun {
  state: 'off' | 'upgrade_pending' | 'done_today' | 'done' | 'more';
  batches: number;
  counts: PurgeCounts;
}

/** The sweep's retention step. Stops at its own budget or the sweep's; the next sweep goes on. */
export async function runRetention(
  policy: Policy,
  nowMs: number,
  overBudget: () => boolean,
): Promise<RetentionRun> {
  const none = (state: RetentionRun['state']): RetentionRun => ({
    state,
    batches: 0,
    counts: emptyPurgeCounts(),
  });
  // A batch already under way is finished even if retention was turned off since: its checks
  // may be marked purged already.
  const pending = await getPendingPurge();
  if (!policy.retention.enabled && !pending) return none('off');
  if (await isMigrationPending(OVERRIDES_MIGRATION)) return none('upgrade_pending');
  const started = Date.now();
  let counts = emptyPurgeCounts();
  let batches = 0;
  if (pending) {
    counts = addPurgeCounts(counts, await purgeBatch(pending, nowMs, null));
    batches += 1;
  }
  if (!policy.retention.enabled) return { state: 'off', batches, counts };
  const day = dayOf(nowMs, policy.fallbackTimeZone);
  if (await retentionDoneFor(day)) return { state: 'done_today', batches, counts };
  const cutoffMs = retentionCutoff(nowMs, policy.retention.days);
  while (batches < RETENTION_MAX_BATCHES) {
    if (overBudget() || Date.now() - started > RETENTION_BUDGET_MS) {
      return { state: 'more', batches, counts };
    }
    const checks = await listPurgeCandidates(cutoffMs, RETENTION_BATCH);
    if (checks.length === 0) {
      await markRetentionDone(day, nowMs);
      return { state: 'done', batches, counts };
    }
    const next: PendingPurge = { checks, cutoffMs, days: policy.retention.days };
    await putPendingPurge(next);
    const got = await purgeBatch(next, nowMs, null);
    counts = addPurgeCounts(counts, got);
    batches += 1;
    // Every candidate changed under us: stop rather than list the same rows again.
    if (got.checks === 0) return { state: 'more', batches, counts };
  }
  return { state: 'more', batches, counts };
}

/**
 * P14 (development only): purges one finished check by key, whatever its age, through the same
 * batch the daily purge uses. For the site test of the purged state (TESTING RT-2).
 */
export async function purgeOneForTest(
  issueKey: string,
  actorAccountId: string | null,
): Promise<ActionResponse> {
  if (!isDevelopment()) {
    return { ok: false, tone: 'error', message: 'Probes run only in the development environment.' };
  }
  if (await isMigrationPending(OVERRIDES_MIGRATION)) {
    return {
      ok: false,
      tone: 'warning',
      message: 'The database upgrade has not run yet. Run upgrade now, then try again.',
    };
  }
  try {
    const check = await findFinishedCheckByKey(issueKey);
    if (!check)
      return { ok: false, tone: 'warning', message: `No check was found for ${issueKey}.` };
    if (check.demo) {
      return {
        ok: false,
        tone: 'warning',
        message: 'Demo checks are never purged; use Remove demo data instead.',
      };
    }
    if (!(PURGEABLE_STATUSES as readonly string[]).includes(check.status)) {
      return {
        ok: false,
        tone: 'warning',
        message: `The check for ${issueKey} is ${check.status}; only finished checks are purged.`,
      };
    }
    const nowMs = Date.now();
    const counts = await purgeBatch(
      { checks: [{ id: check.id, issueId: check.issueId }], cutoffMs: nowMs + 1, days: 0 },
      nowMs,
      actorAccountId,
    );
    console.log(`P14 purge check=${check.id} purged=${counts.checks} skipped=${counts.skipped}`);
    return counts.checks === 1
      ? { ok: true, tone: 'success', message: `Purged the check for ${issueKey}.` }
      : {
          ok: false,
          tone: 'warning',
          message: `The check for ${issueKey} changed; nothing purged.`,
        };
  } catch (error) {
    console.warn(`P14 purge failed: ${describeError(error)}`);
    return { ok: false, tone: 'error', message: 'The purge failed. Send me the forge logs.' };
  }
}
