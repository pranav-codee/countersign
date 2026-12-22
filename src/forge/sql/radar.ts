// The radar's four counts (D63), each an indexed range read. Demo checks never count. What a
// rule matched on (a number hash, a phrase id) stays in this function: only check ids leave.
import { DENIAL_EVENTS } from '../../core/types';
import { EVIDENCE_IDS, RULES, windowStart, type RuleCount } from '../../core/radar';
import { exec, num, query } from './db';

/** Rows read per rule. Thresholds are small, so a capped count still decides the rule. */
const CAP = 50;

/** Every count's ids come newest first, so a campaign's evidence holds the newest checks (D69). */
const ids = (rows: { id: unknown }[]) => rows.map((r) => String(r.id));

/** R1: checks on privileged people created in the window. */
export async function countPrivilegedBurst(nowMs: number): Promise<RuleCount> {
  const rows = await query<{ id: unknown }>(
    `SELECT c.id FROM checks c JOIN directory d ON d.account_id = c.subject_account_id
     WHERE c.created_at_ms >= ? AND c.demo = FALSE AND d.privileged = TRUE
     ORDER BY c.created_at_ms DESC LIMIT ${CAP}`,
    windowStart('R1', nowMs),
  );
  return { rule: 'R1', count: rows.length, checkIds: ids(rows).slice(0, EVIDENCE_IDS) };
}

/** R2: the number a caller gave most often, by distinct subjects, in the window. */
export async function countSharedNumber(nowMs: number): Promise<RuleCount> {
  const since = windowStart('R2', nowMs);
  const top = await query<{ number_hash: unknown; subjects: unknown }>(
    `SELECT n.number_hash, COUNT(DISTINCT c.subject_account_id) AS subjects
     FROM caller_numbers n JOIN checks c ON c.id = n.check_id
     WHERE n.created_at_ms >= ? AND c.demo = FALSE AND c.subject_account_id IS NOT NULL
     GROUP BY n.number_hash ORDER BY subjects DESC LIMIT 1`,
    since,
  );
  const best = top[0];
  if (!best || num(best.subjects) < RULES.R2.threshold) {
    return { rule: 'R2', count: best ? num(best.subjects) : 0, checkIds: [] };
  }
  const rows = await query<{ id: unknown; last_ms: unknown }>(
    `SELECT n.check_id AS id, MAX(n.created_at_ms) AS last_ms
     FROM caller_numbers n JOIN checks c ON c.id = n.check_id
     WHERE n.number_hash = ? AND n.created_at_ms >= ? AND c.demo = FALSE
     GROUP BY n.check_id ORDER BY last_ms DESC LIMIT ${EVIDENCE_IDS}`,
    String(best.number_hash),
    since,
  );
  return { rule: 'R2', count: num(best.subjects), checkIds: ids(rows) };
}

/** R3: the phrase id seen in the most checks in the window. */
export async function countRepeatedPhrase(nowMs: number): Promise<RuleCount> {
  const since = windowStart('R3', nowMs);
  const top = await query<{ phrase_id: unknown; n: unknown }>(
    `SELECT q.phrase_id, COUNT(*) AS n FROM check_cues q JOIN checks c ON c.id = q.check_id
     WHERE q.created_at_ms >= ? AND c.demo = FALSE
     GROUP BY q.phrase_id ORDER BY n DESC LIMIT 1`,
    since,
  );
  const best = top[0];
  if (!best || num(best.n) < RULES.R3.threshold) {
    return { rule: 'R3', count: best ? num(best.n) : 0, checkIds: [] };
  }
  const rows = await query<{ id: unknown }>(
    `SELECT q.check_id AS id FROM check_cues q JOIN checks c ON c.id = q.check_id
     WHERE q.phrase_id = ? AND q.created_at_ms >= ? AND c.demo = FALSE
     ORDER BY q.created_at_ms DESC LIMIT ${EVIDENCE_IDS}`,
    String(best.phrase_id),
    since,
  );
  return { rule: 'R3', count: num(best.n), checkIds: ids(rows) };
}

/** R4: distinct checks denied in the window, by any of the denial entries. */
export async function countDenials(nowMs: number): Promise<RuleCount> {
  const rows = await query<{ id: unknown; last_ms: unknown }>(
    `SELECT l.check_id AS id, MAX(l.created_at_ms) AS last_ms
     FROM ledger l JOIN checks c ON c.id = l.check_id
     WHERE l.event_type IN (${DENIAL_EVENTS.map(() => '?').join(', ')})
       AND l.created_at_ms >= ? AND c.demo = FALSE
     GROUP BY l.check_id ORDER BY last_ms DESC LIMIT ${CAP}`,
    ...DENIAL_EVENTS,
    windowStart('R4', nowMs),
  );
  return { rule: 'R4', count: rows.length, checkIds: ids(rows).slice(0, EVIDENCE_IDS) };
}

export async function radarCounts(nowMs: number): Promise<RuleCount[]> {
  return Promise.all([
    countPrivilegedBurst(nowMs),
    countSharedNumber(nowMs),
    countRepeatedPhrase(nowMs),
    countDenials(nowMs),
  ]);
}

/** The request keys of a campaign's checks, for its security request. */
export async function issueKeysFor(checkIds: readonly string[]): Promise<string[]> {
  if (checkIds.length === 0) return [];
  const rows = await query<{ issue_key: unknown }>(
    `SELECT issue_key FROM checks WHERE id IN (${checkIds.map(() => '?').join(', ')})
     ORDER BY created_at_ms`,
    ...checkIds,
  );
  return rows.map((r) => String(r.issue_key)).filter((k) => k && k !== 'null');
}

/** Open live checks, newest first, for the lockdown's immediate raise. */
export async function listOpenCheckIds(limit: number): Promise<string[]> {
  const rows = await query<{ id: unknown }>(
    `SELECT id FROM checks WHERE status = 'open' AND demo = FALSE
     ORDER BY created_at_ms DESC LIMIT ${Math.floor(limit)}`,
  );
  return ids(rows);
}

/** check_cues: a check's phrase ids, written once (INSERT IGNORE on the key). */
export async function insertCheckCues(
  checkId: string,
  phraseIds: readonly string[],
  nowMs: number,
): Promise<void> {
  if (phraseIds.length === 0) return;
  await exec(
    `INSERT IGNORE INTO check_cues (check_id, phrase_id, created_at_ms)
     VALUES ${phraseIds.map(() => '(?, ?, ?)').join(', ')}`,
    ...phraseIds.flatMap((p) => [checkId, p, nowMs]),
  );
}
