// metrics_daily (v009): the rollup's reads and writes, and the dashboard's one read (D61, D62).
// Every read is an indexed range over at most a day (the rollup) or 90 days of site totals (the
// dashboard). Demo checks are left out of every live fact; demo history is written under source
// 'demo' only and never summed with live rows.
import {
  ALL_PROJECTS,
  BLOCK_EVENTS,
  UNVERIFIED_COMPLETION_EVENTS,
  type DayFacts,
  type MetricRow,
  type MetricSource,
  type StoredMetric,
} from '../../core/metrics';
import { DENIAL_EVENTS, TIERS, type Tier } from '../../core/types';
import { exec, num, query } from './db';

const list = (xs: readonly string[]) => xs.map(() => '?').join(', ');
const asProject = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const asTier = (v: unknown): Tier =>
  (TIERS as readonly string[]).includes(String(v)) ? (v as Tier) : 'low';

/** The facts of one local day [startMs, endMs), demo checks left out. */
export async function readDayFacts(startMs: number, endMs: number): Promise<DayFacts> {
  const gateTypes = [...BLOCK_EVENTS, ...UNVERIFIED_COMPLETION_EVENTS];
  const [created, gate, denied, verified, passed] = await Promise.all([
    query<{ project_id: unknown; tier: unknown }>(
      `SELECT project_id, tier FROM checks
       WHERE created_at_ms >= ? AND created_at_ms < ? AND demo = FALSE`,
      startMs,
      endMs,
    ),
    // An override entry of a demo check says so itself, because its check may be removed (D86).
    query<{ project_id: unknown; event_type: unknown }>(
      `SELECT c.project_id, l.event_type FROM ledger l LEFT JOIN checks c ON c.id = l.check_id
       WHERE l.event_type IN (${list(gateTypes)}) AND l.created_at_ms >= ? AND l.created_at_ms < ?
         AND (c.demo IS NULL OR c.demo = FALSE) AND l.data NOT LIKE '%"demo":true%'`,
      ...gateTypes,
      startMs,
      endMs,
    ),
    // A check counts on the day of its first denial entry, once.
    query<{ project_id: unknown }>(
      `SELECT c.project_id FROM checks c
       WHERE c.demo = FALSE
         AND c.id IN (SELECT l.check_id FROM ledger l
                      WHERE l.event_type IN (${list(DENIAL_EVENTS)})
                        AND l.created_at_ms >= ? AND l.created_at_ms < ?)
         AND NOT EXISTS (SELECT 1 FROM ledger e
                         WHERE e.check_id = c.id AND e.event_type IN (${list(DENIAL_EVENTS)})
                           AND e.created_at_ms < ?)`,
      ...DENIAL_EVENTS,
      startMs,
      endMs,
      ...DENIAL_EVENTS,
      startMs,
    ),
    // A check counts on the day it was first verified; a re-verification after a reopen doesn't.
    query<{ project_id: unknown; ttv_ms: unknown }>(
      `SELECT c.project_id, (l.created_at_ms - c.created_at_ms) AS ttv_ms
       FROM ledger l JOIN checks c ON c.id = l.check_id
       WHERE l.event_type = 'check.verified' AND l.created_at_ms >= ? AND l.created_at_ms < ?
         AND c.demo = FALSE
         AND NOT EXISTS (SELECT 1 FROM ledger e
                         WHERE e.check_id = l.check_id AND e.event_type = 'check.verified'
                           AND e.created_at_ms < l.created_at_ms)`,
      startMs,
      endMs,
    ),
    query<{ project_id: unknown; type: unknown }>(
      `SELECT c.project_id, f.type FROM factors f JOIN checks c ON c.id = f.check_id
       WHERE f.status = 'passed' AND f.finished_at_ms >= ? AND f.finished_at_ms < ?
         AND c.demo = FALSE`,
      startMs,
      endMs,
    ),
  ]);
  return {
    created: created.map((r) => ({ projectId: asProject(r.project_id), tier: asTier(r.tier) })),
    gate: gate.map((r) => ({
      projectId: asProject(r.project_id),
      eventType: String(r.event_type),
    })),
    denied: denied.map((r) => ({ projectId: asProject(r.project_id) })),
    verified: verified.map((r) => ({ projectId: asProject(r.project_id), ttvMs: num(r.ttv_ms) })),
    passed: passed.map((r) => ({ projectId: asProject(r.project_id), type: String(r.type) })),
  };
}

const BATCH = 50;

/**
 * Writes one day's rows for one source. REPLACE INTO makes a rerun overwrite, then rows the run
 * didn't write (a project with nothing left that day) are removed by their older time.
 */
export async function writeDay(
  day: string,
  source: MetricSource,
  rows: readonly MetricRow[],
  zone: string,
  nowMs: number,
): Promise<void> {
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    await exec(
      `REPLACE INTO metrics_daily (day, project_id, metric, source, value, zone, computed_at_ms)
       VALUES ${batch.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
      ...batch.flatMap((r) => [r.day, r.projectId, r.metric, r.source, r.value, zone, nowMs]),
    );
  }
  await exec(
    'DELETE FROM metrics_daily WHERE day = ? AND source = ? AND computed_at_ms < ?',
    day,
    source,
    nowMs,
  );
}

/** The dashboard's read: site totals of one source over a range of days. */
export async function readSiteMetrics(
  source: MetricSource,
  fromDay: string,
  toDay: string,
): Promise<StoredMetric[]> {
  const rows = await query<{ day: unknown; metric: unknown; value: unknown }>(
    `SELECT day, metric, value FROM metrics_daily
     WHERE source = ? AND day >= ? AND day <= ? AND project_id = ?`,
    source,
    fromDay,
    toDay,
    ALL_PROJECTS,
  );
  return rows.map((r) => ({ day: String(r.day), metric: String(r.metric), value: num(r.value) }));
}

/** Whether any row of a source exists, for the dashboard's default view. */
export async function hasMetrics(source: MetricSource): Promise<boolean> {
  const rows = await query<{ n: unknown }>(
    'SELECT COUNT(*) AS n FROM metrics_daily WHERE source = ? AND value > 0 LIMIT 1',
    source,
  );
  return num(rows[0]?.n) > 0;
}

/** Removes every row of a source (demo history's Remove). Returns how many went. */
export async function deleteSource(source: MetricSource): Promise<number> {
  return exec('DELETE FROM metrics_daily WHERE source = ?', source);
}
