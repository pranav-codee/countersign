// Retention (D73) in Forge SQL. The rule is core/retention.ts's isPurgeable; the same guard is in
// the candidate list and in the DELETE, so a check that changed after it was listed is left alone.
// The ledger, metrics_daily, campaigns and people_refs are never touched here.
import { PURGEABLE_STATUSES } from '../../core/retention';
import { exec, num, query } from './db';

/** The purge rule as SQL, for the checks table aliased ck. Kept next to isPurgeable's tests. */
const PURGEABLE = `ck.demo = FALSE AND ck.created_at_ms < ? AND ck.updated_at_ms < ?`;

export interface PurgeCandidate {
  id: string;
  issueId: string;
}

/**
 * Up to `limit` purgeable checks, oldest first, one status at a time so each read walks
 * idx_checks_status_created in order and stops at the limit.
 */
export async function listPurgeCandidates(
  cutoffMs: number,
  limit: number,
): Promise<PurgeCandidate[]> {
  const found: PurgeCandidate[] = [];
  for (const status of PURGEABLE_STATUSES) {
    const want = limit - found.length;
    if (want <= 0) break;
    const rows = await query<{ id: string; issue_id: string }>(
      `SELECT ck.id AS id, ck.issue_id AS issue_id FROM checks ck
       WHERE ck.status = ? AND ${PURGEABLE}
       ORDER BY ck.created_at_ms LIMIT ${Math.floor(want)}`,
      status,
      cutoffMs,
      cutoffMs,
    );
    for (const r of rows) found.push({ id: String(r.id), issueId: String(r.issue_id) });
  }
  return found;
}

/** How many checks a cutoff would purge, up to `cap` (the admin page's preview). */
export async function countPurgeable(cutoffMs: number, cap: number): Promise<number> {
  const rows = await query<{ n: unknown }>(
    `SELECT COUNT(*) AS n FROM (
       SELECT 1 FROM checks ck
       WHERE ck.status IN (${PURGEABLE_STATUSES.map(() => '?').join(', ')}) AND ${PURGEABLE}
       LIMIT ${Math.floor(cap)}
     ) t`,
    ...PURGEABLE_STATUSES,
    cutoffMs,
    cutoffMs,
  );
  return num(rows[0]?.n);
}

const list = (n: number) => Array.from({ length: n }, () => '?').join(', ');

/**
 * Step 1: the classification is kept and marked purged, so nothing makes a new check for the
 * request (the sweep's mapped-without-check list, assess, the gate's "assessing"). A check with
 * no classification row (none is expected) gets one copied from the check first.
 */
export async function markPurged(
  candidates: readonly PurgeCandidate[],
  nowMs: number,
): Promise<void> {
  if (candidates.length === 0) return;
  const ids = candidates.map((c) => c.id);
  await exec(
    `INSERT IGNORE INTO classifications
       (issue_id, issue_key, project_id, request_type_id, mapped, category, source,
        classified_at_ms, updated_at_ms, purged_at_ms)
     SELECT ck.issue_id, ck.issue_key, ck.project_id, ck.request_type_id, TRUE, ck.category,
            'sweep', ck.created_at_ms, ?, ?
     FROM checks ck WHERE ck.id IN (${list(ids.length)})`,
    nowMs,
    nowMs,
    ...ids,
  );
  const issueIds = candidates.map((c) => c.issueId);
  await exec(
    `UPDATE classifications SET purged_at_ms = ?
     WHERE issue_id IN (${list(issueIds.length)}) AND purged_at_ms IS NULL`,
    nowMs,
    ...issueIds,
  );
}

/**
 * Step 2: deletes the checks that still meet the rule (same guard as the list). Returns the ids
 * still present afterwards: they changed since they were listed (a reopened check), so their
 * classification's mark is taken back off and nothing else of theirs is touched.
 */
export async function deletePurgeable(
  candidates: readonly PurgeCandidate[],
  cutoffMs: number,
): Promise<{ deleted: number; kept: PurgeCandidate[] }> {
  if (candidates.length === 0) return { deleted: 0, kept: [] };
  const ids = candidates.map((c) => c.id);
  const deleted = await exec(
    `DELETE FROM checks
     WHERE id IN (${list(ids.length)})
       AND status IN (${list(PURGEABLE_STATUSES.length)})
       AND demo = FALSE AND created_at_ms < ? AND updated_at_ms < ?`,
    ...ids,
    ...PURGEABLE_STATUSES,
    cutoffMs,
    cutoffMs,
  );
  const remaining = await query<{ id: string }>(
    `SELECT id FROM checks WHERE id IN (${list(ids.length)})`,
    ...ids,
  );
  const still = new Set(remaining.map((r) => String(r.id)));
  const kept = candidates.filter((c) => still.has(c.id));
  if (kept.length > 0) {
    await exec(
      `UPDATE classifications SET purged_at_ms = NULL WHERE issue_id IN (${list(kept.length)})`,
      ...kept.map((c) => c.issueId),
    );
  }
  return { deleted, kept };
}

export interface ChildCounts {
  signals: number;
  factors: number;
  callerNumbers: number;
  cues: number;
  overrides: number;
}

/** Step 3: everything stored under the purged checks' ids. */
export async function deleteCheckChildren(checkIds: readonly string[]): Promise<ChildCounts> {
  if (checkIds.length === 0) {
    return { signals: 0, factors: 0, callerNumbers: 0, cues: 0, overrides: 0 };
  }
  const where = `check_id IN (${list(checkIds.length)})`;
  const signals = await exec(`DELETE FROM signals WHERE ${where}`, ...checkIds);
  const factors = await exec(`DELETE FROM factors WHERE ${where}`, ...checkIds);
  const callerNumbers = await exec(`DELETE FROM caller_numbers WHERE ${where}`, ...checkIds);
  const cues = await exec(`DELETE FROM check_cues WHERE ${where}`, ...checkIds);
  const overrides = await exec(`DELETE FROM overrides WHERE ${where}`, ...checkIds);
  return { signals, factors, callerNumbers, cues, overrides };
}

/** The purged checks that ever started the impersonation response (D56), whose KVS keys go. */
export async function checksWithImpersonation(checkIds: readonly string[]): Promise<string[]> {
  if (checkIds.length === 0) return [];
  const rows = await query<{ check_id: string }>(
    `SELECT DISTINCT check_id FROM ledger
     WHERE check_id IN (${list(checkIds.length)}) AND event_type = 'impersonation.started'`,
    ...checkIds,
  );
  return rows.map((r) => String(r.check_id));
}

/** P14 (development only): one finished check by key, whatever its age. */
export async function findFinishedCheckByKey(
  issueKey: string,
): Promise<{ id: string; issueId: string; status: string; demo: boolean } | null> {
  const rows = await query<{ id: string; issue_id: string; status: string; demo: unknown }>(
    'SELECT id, issue_id, status, demo FROM checks WHERE issue_key = ? LIMIT 1',
    issueKey,
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: String(r.id),
    issueId: String(r.issue_id),
    status: String(r.status),
    demo: r.demo === true || r.demo === 1 || r.demo === '1',
  };
}
