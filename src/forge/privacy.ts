// Personal-data reporting (D71) and closed-account erasure (D72), run by the hourly sweep's
// once-a-day work (D67 amended): no new trigger. Each sweep carries a cycle on from its cursor,
// at most 20 calls of 90 accounts or 3 minutes, one call at a time (the Forge helper would send
// every slice of 90 at once). A new cycle starts only 7 days after the last one finished.
// Logs and ledger entries carry counts and statuses only, never an account id.
import { privacy } from '@forge/api';
import {
  addErasure,
  CONSENT_RETRY_MS,
  emptyErasure,
  kvsSource,
  mergeSources,
  nextStep,
  PRIVACY_BATCH,
  PRIVACY_BUDGET_MS,
  PRIVACY_MAX_CALLS,
  reportedUpdatedAt,
  retryAfterMs,
  sortAnswers,
  startCycle,
  UNKNOWN_STORED_AT_MS,
  type ErasureCounts,
  type PrivacyCycle,
  type SourceId,
} from '../core/privacy';
import { describeRejection } from './errorDetail';
import {
  getDemoPeople,
  getDemoSeat,
  getSnapshots,
  putDemoPeople,
  putDemoSeat,
  putSnapshots,
} from './kvs/demo';
import { getErasing, getPrivacyCycle, putErasing, putPrivacyCycle } from './kvs/privacy';
import { getAppAccountId } from './jira';
import { isMigrationPending } from './schema';
import { describeError } from './sql/db';
import { writeLedger } from './sql/ledger';
import { OVERRIDES_MIGRATION } from './sql/migrations';
import {
  eraseAccount,
  PRIVACY_SOURCES,
  readRefreshed,
  readSourcePage,
  recordRefreshed,
} from './sql/privacy';

export type PrivacyRunState =
  | 'upgrade_pending'
  | 'not_due'
  | 'waiting'
  | 'reported'
  | 'finished'
  | 'rate_limited'
  | 'consent_missing'
  | 'error';

export interface PrivacyRun {
  state: PrivacyRunState;
  calls: number;
  reported: number;
  closed: number;
  updated: number;
  erased: number;
}

/** D72's KVS part: the demo people, the seat and the snapshots a closed account appears in. */
async function eraseFromDemoState(accountId: string): Promise<void> {
  const people = await getDemoPeople();
  const keptPeople = Object.fromEntries(
    Object.entries(people).filter(([, id]) => id !== accountId),
  );
  if (Object.keys(keptPeople).length !== Object.keys(people).length)
    await putDemoPeople(keptPeople);
  if ((await getDemoSeat()) === accountId) await putDemoSeat(null);
  const snapshots = await getSnapshots();
  let changed = false;
  const next: typeof snapshots = {};
  for (const [id, row] of Object.entries(snapshots)) {
    if (id === accountId) {
      changed = true;
      continue;
    }
    if (row && row.managerAccountId === accountId) {
      next[id] = { ...row, managerAccountId: null };
      changed = true;
    } else {
      next[id] = row;
    }
  }
  if (changed) await putSnapshots(next);
}

/** Erases one closed account everywhere Countersign stores it; never the ledger. */
export async function eraseClosedAccount(accountId: string, nowMs: number): Promise<ErasureCounts> {
  const counts = await eraseAccount(accountId, nowMs);
  await eraseFromDemoState(accountId);
  return counts;
}

/** The KVS source: the demo people and seat (real accounts on the site). */
async function kvsIds(): Promise<string[]> {
  const [people, seat] = await Promise.all([getDemoPeople(), getDemoSeat()]);
  return [...Object.values(people), ...(seat ? [seat] : [])].filter(
    (v): v is string => typeof v === 'string',
  );
}

async function appAccount(): Promise<string | null> {
  try {
    return await getAppAccountId();
  } catch (error) {
    console.warn(`Privacy: app account unavailable: ${describeError(error)}`);
    return null;
  }
}

interface CallOutcome {
  ok: boolean;
  closed: string[];
  updated: string[];
}

/** One report of at most 90 accounts. A refusal updates the cycle's state and returns not ok. */
async function reportBatch(
  cycle: PrivacyCycle,
  ids: readonly SourceId[],
  nowMs: number,
): Promise<CallOutcome> {
  const refreshed = await readRefreshed(ids.map((i) => i.accountId));
  const accounts = ids.map((i) => ({
    accountId: i.accountId,
    updatedAt: reportedUpdatedAt(i.createdAtMs, refreshed.get(i.accountId) ?? null, nowMs),
  }));
  try {
    const answers = await privacy.reportPersonalData(accounts);
    const sorted = sortAnswers(
      ids.map((i) => i.accountId),
      Array.isArray(answers) ? answers : [],
    );
    return { ok: true, ...sorted };
  } catch (error) {
    const { status, detail, retryAfter } = await describeRejection(error);
    if (status === 429) {
      cycle.state = 'rate_limited';
      cycle.waitUntilMs = nowMs + retryAfterMs(retryAfter, nowMs);
    } else if (status === 401 || status === 403) {
      cycle.state = 'consent_missing';
      cycle.waitUntilMs = nowMs + CONSENT_RETRY_MS;
    } else {
      cycle.state = 'error';
    }
    cycle.lastError = detail;
    console.warn(
      `Privacy report refused cycle=${cycle.cycle} status=${status ?? '-'} detail=${detail}`,
    );
    return { ok: false, closed: [], updated: [] };
  }
}

/**
 * The sweep's reporting step. Finishes any erasure a crash left first, then carries the cycle on
 * (or starts one when due). Stops at its own budget or the sweep's.
 */
export async function runPrivacy(nowMs: number, overBudget: () => boolean): Promise<PrivacyRun> {
  const run: PrivacyRun = {
    state: 'not_due',
    calls: 0,
    reported: 0,
    closed: 0,
    updated: 0,
    erased: 0,
  };
  if (await isMigrationPending(OVERRIDES_MIGRATION)) return { ...run, state: 'upgrade_pending' };
  const started = Date.now();
  let cycle = await getPrivacyCycle();

  // Erasures a crash left part way, then any this sweep finds: all recorded in one entry.
  const erasing = new Set(await getErasing());
  let erasure = emptyErasure();
  for (const id of erasing) erasure = addErasure(erasure, await eraseClosedAccount(id, nowMs));

  const step = nextStep(cycle, nowMs);
  if (step.kind === 'start') cycle = startCycle(cycle, nowMs);
  if (step.kind === 'start' || step.kind === 'continue') {
    cycle.run += 1;
    cycle.state = 'running';
    cycle.waitUntilMs = null;
    cycle.lastRunAtMs = nowMs;
    const appId = await appAccount();
    run.state = 'reported';
    while (run.calls < PRIVACY_MAX_CALLS) {
      if (overBudget() || Date.now() - started > PRIVACY_BUDGET_MS) break;
      const pages = await Promise.all(
        PRIVACY_SOURCES.map((s) => readSourcePage(s, cycle.cursor, PRIVACY_BATCH)),
      );
      pages.push(kvsSource(await kvsIds(), UNKNOWN_STORED_AT_MS, cycle.cursor, PRIVACY_BATCH));
      const batch = mergeSources(pages, cycle.cursor, PRIVACY_BATCH, appId);
      if (batch.ids.length > 0) {
        const outcome = await reportBatch(cycle, batch.ids, nowMs);
        run.calls += 1;
        if (!outcome.ok) {
          run.state = cycle.state as PrivacyRunState;
          break;
        }
        run.reported += batch.ids.length;
        cycle.counts.reported += batch.ids.length;
        if (outcome.updated.length > 0) {
          await recordRefreshed(outcome.updated, nowMs);
          run.updated += outcome.updated.length;
          cycle.counts.updated += outcome.updated.length;
        }
        if (outcome.closed.length > 0) {
          // Written before erasing: a crash part way is finished by the next sweep.
          for (const id of outcome.closed) erasing.add(id);
          await putErasing([...erasing]);
          for (const id of outcome.closed) {
            erasure = addErasure(erasure, await eraseClosedAccount(id, nowMs));
          }
          run.closed += outcome.closed.length;
          cycle.counts.closed += outcome.closed.length;
        }
      }
      cycle.cursor = batch.cursor;
      if (batch.last) {
        cycle.finishedAtMs = nowMs;
        cycle.state = 'idle';
        run.state = 'finished';
        break;
      }
      await putPrivacyCycle(cycle);
    }
    if (run.reported > 0) {
      await writeLedger({
        eventId: `privacy.reported:${cycle.cycle}:${cycle.run}`,
        checkId: null,
        issueId: null,
        eventType: 'privacy.reported',
        actorAccountId: null,
        data: {
          cycle: cycle.cycle,
          accounts: run.reported,
          calls: run.calls,
          closed: run.closed,
          updated: run.updated,
          finished: run.state === 'finished',
        },
      });
    }
  } else {
    run.state = step.kind === 'wait' ? 'waiting' : 'not_due';
  }

  if (erasing.size > 0) {
    run.erased = erasure.accounts;
    cycle.counts.erased += erasure.accounts;
    await writeLedger({
      eventId: `privacy.erased:${cycle.cycle}:${cycle.run}:${nowMs}`,
      checkId: null,
      issueId: null,
      eventType: 'privacy.erased',
      actorAccountId: null,
      data: { ...erasure },
    });
    await putErasing([]);
  }
  if (step.kind === 'start' || step.kind === 'continue' || erasing.size > 0) {
    await putPrivacyCycle(cycle);
  }
  return run;
}

/** The admin page's view of reporting. */
export async function privacyStatus(): Promise<PrivacyCycle> {
  return getPrivacyCycle();
}
