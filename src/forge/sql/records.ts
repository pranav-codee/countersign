// Typed queries for classifications, checks, signals and factors.
// Writes are idempotent (INSERT IGNORE on natural keys) or conditional (UPDATE ... WHERE state)
// with affectedRows checked by the caller, because Forge SQL has no transactions.
import type {
  Category,
  CheckStatus,
  ClassificationSource,
  FactorStatus,
  FactorType,
  Signal,
  Tier,
} from '../../core/types';
import { DIRECTORY_ROOTED } from '../../core/proof';
import type { PassMarks } from '../../core/proofLife';
import type { SubjectSource } from '../../core/subject';
import { DENIAL_EVENTS, isTier } from '../../core/types';
import { bool, exec, isSchemaError, num, numOrNull, query } from './db';

// ---------- classifications ----------

export interface Classification {
  issueId: string;
  issueKey: string;
  projectId: string;
  requestTypeId: string | null;
  mapped: boolean;
  category: Category | null;
  source: ClassificationSource;
  classifiedAtMs: number;
}

interface ClassificationRow {
  issue_id: string;
  issue_key: string;
  project_id: string;
  request_type_id: string | null;
  mapped: unknown;
  category: string | null;
  source: string;
  classified_at_ms: unknown;
}

function toClassification(r: ClassificationRow): Classification {
  return {
    issueId: r.issue_id,
    issueKey: r.issue_key,
    projectId: r.project_id,
    requestTypeId: r.request_type_id,
    mapped: bool(r.mapped),
    category: (r.category as Category | null) ?? null,
    source: r.source as Classification['source'],
    classifiedAtMs: num(r.classified_at_ms),
  };
}

export async function getClassification(issueId: string): Promise<Classification | null> {
  const rows = await query<ClassificationRow>(
    `SELECT issue_id, issue_key, project_id, request_type_id, mapped, category, source, classified_at_ms
     FROM classifications WHERE issue_id = ?`,
    issueId,
  );
  return rows[0] ? toClassification(rows[0]) : null;
}

/** Writes a classification only if none exists (sticky). Returns true when it was written. */
export async function insertClassification(c: Classification): Promise<boolean> {
  const affected = await exec(
    `INSERT IGNORE INTO classifications
       (issue_id, issue_key, project_id, request_type_id, mapped, category, source, classified_at_ms, updated_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    c.issueId,
    c.issueKey,
    c.projectId,
    c.requestTypeId,
    c.mapped,
    c.category,
    c.source,
    c.classifiedAtMs,
    c.classifiedAtMs,
  );
  return affected > 0;
}

/** Changes an unmapped classification to mapped (D14: unmapped to mapped re-classifies). */
export async function markClassificationMapped(
  issueId: string,
  requestTypeId: string,
  category: Category,
  source: Classification['source'],
  nowMs: number,
): Promise<boolean> {
  const affected = await exec(
    `UPDATE classifications SET mapped = TRUE, request_type_id = ?, category = ?, source = ?, updated_at_ms = ?
     WHERE issue_id = ? AND mapped = FALSE`,
    requestTypeId,
    category,
    source,
    nowMs,
    issueId,
  );
  return affected > 0;
}

/** D82: the request moved from one sensitive type to another. */
export async function setClassificationType(
  issueId: string,
  requestTypeId: string,
  category: Category,
  nowMs: number,
): Promise<void> {
  await exec(
    `UPDATE classifications SET request_type_id = ?, category = ?, updated_at_ms = ?
     WHERE issue_id = ? AND mapped = TRUE`,
    requestTypeId,
    category,
    nowMs,
    issueId,
  );
}

/** An admin unmapped the type: the classification follows (open checks still decide the gate). */
export async function markClassificationUnmapped(issueId: string, nowMs: number): Promise<boolean> {
  const affected = await exec(
    `UPDATE classifications SET mapped = FALSE, category = NULL, source = 'mapping', updated_at_ms = ?
     WHERE issue_id = ? AND mapped = TRUE`,
    nowMs,
    issueId,
  );
  return affected > 0;
}

// ---------- the validator's single read (D14) ----------

export interface GateRow {
  mapped: boolean | null;
  checkId: string | null;
  /** Raw values: the validator decides what an unreadable row means (finding 6). */
  status: string | null;
  tier: Tier | null;
  tierValid: boolean;
  /** F2: the floor ("This wasn't me" sets Critical); null when none. */
  tierFloor: Tier | null;
  /** False when a floor is stored but isn't a tier: unreadable, like an unreadable tier. */
  tierFloorValid: boolean;
  passedTypes: string[];
  hasDeniedFactor: boolean;
  /** Types of the denied factors: wording only (owner check vs manager approval). */
  deniedTypes: string[];
  /** F2: the sum of the check's stored signal points, applied or not. */
  signalPoints: number;
  /** D48: the directory-change signals that scored points. */
  freshRoots: string[];
}

/**
 * D48: the signal keys that mark a factor as resting on a fresh directory value. Listed in the
 * statement as literals, so the gate stays one statement.
 */
export const FRESH_ROOT_SQL_KEYS: readonly string[] = DIRECTORY_ROOTED.map((r) => r.signalKey);

/**
 * Classification and check for one issue in one statement, so the validator reads once. Names
 * only tables and columns migration v002 created (fix 2): `signals` and `checks.tier_floor`
 * are v002.
 */
/**
 * D73: when retention purged this request's check, or null. Throws on a missing column (before
 * v010), so each caller decides what that means; purgedAtOrNull treats it as not purged.
 */
export async function readPurgedAt(issueId: string): Promise<number | null> {
  const rows = await query<{ purged_at_ms: unknown }>(
    'SELECT purged_at_ms FROM classifications WHERE issue_id = ?',
    issueId,
  );
  return numOrNull(rows[0]?.purged_at_ms ?? null);
}

/** readPurgedAt, with "not purged" before v010 has run (nothing can have been purged then). */
export async function purgedAtOrNull(issueId: string): Promise<number | null> {
  try {
    return await readPurgedAt(issueId);
  } catch (error) {
    if (isSchemaError(error)) return null;
    throw error;
  }
}

export async function readGateRow(issueId: string): Promise<GateRow> {
  const rootList = FRESH_ROOT_SQL_KEYS.map((k) => `'${k}'`).join(', ');
  const rows = await query<{
    mapped: unknown;
    check_id: string | null;
    status: string | null;
    tier: string | null;
    tier_floor: string | null;
    passed_types: string | null;
    denied_factors: unknown;
    denied_types: string | null;
    signal_points: unknown;
    fresh_roots: string | null;
  }>(
    `SELECT cl.mapped AS mapped, ck.id AS check_id, ck.status AS status, ck.tier AS tier,
       ck.tier_floor AS tier_floor,
       (SELECT GROUP_CONCAT(DISTINCT f.type) FROM factors f
          WHERE f.check_id = ck.id AND f.status = 'passed') AS passed_types,
       (SELECT COUNT(*) FROM factors f
          WHERE f.check_id = ck.id AND f.status = 'denied') AS denied_factors,
       (SELECT GROUP_CONCAT(DISTINCT f.type) FROM factors f
          WHERE f.check_id = ck.id AND f.status = 'denied') AS denied_types,
       (SELECT SUM(CASE WHEN s.points > 0 THEN s.points ELSE 0 END) FROM signals s
          WHERE s.check_id = ck.id) AS signal_points,
       (SELECT GROUP_CONCAT(DISTINCT s.signal_key) FROM signals s
          WHERE s.check_id = ck.id AND s.points > 0 AND s.signal_key IN (${rootList})) AS fresh_roots
     FROM (SELECT ? AS issue_id) AS q
     LEFT JOIN classifications cl ON cl.issue_id = q.issue_id
     LEFT JOIN checks ck ON ck.issue_id = q.issue_id`,
    issueId,
  );
  const r = rows[0];
  if (!r) {
    return {
      mapped: null,
      checkId: null,
      status: null,
      tier: null,
      tierValid: false,
      tierFloor: null,
      tierFloorValid: true,
      passedTypes: [],
      hasDeniedFactor: false,
      deniedTypes: [],
      signalPoints: 0,
      freshRoots: [],
    };
  }
  const floorRaw = r.tier_floor;
  return {
    mapped: r.mapped === null || r.mapped === undefined ? null : bool(r.mapped),
    checkId: r.check_id,
    status: typeof r.status === 'string' && r.status.length > 0 ? r.status : null,
    tier: isTier(r.tier) ? r.tier : null,
    tierValid: isTier(r.tier),
    tierFloor: isTier(floorRaw) ? floorRaw : null,
    tierFloorValid: floorRaw === null || floorRaw === undefined || isTier(floorRaw),
    passedTypes: r.passed_types ? r.passed_types.split(',') : [],
    hasDeniedFactor: num(r.denied_factors) > 0,
    deniedTypes: r.denied_types ? r.denied_types.split(',') : [],
    signalPoints:
      r.signal_points === null || r.signal_points === undefined ? 0 : num(r.signal_points),
    freshRoots: r.fresh_roots ? r.fresh_roots.split(',').sort() : [],
  };
}

// ---------- checks ----------

export interface Check {
  id: string;
  issueId: string;
  issueKey: string;
  projectId: string;
  requestTypeId: string | null;
  subjectAccountId: string | null;
  subjectSource: SubjectSource | null;
  category: Category;
  channel: string | null;
  score: number;
  tier: Tier;
  tierFloor: Tier | null;
  policyVersion: number;
  status: CheckStatus;
  ownerChecksSent: number;
  createdAtMs: number;
  updatedAtMs: number;
  /** D33: when "Caller can't sign in" was marked; null when it isn't (who marked it is in the ledger). */
  cantSignInAtMs: number | null;
  /** D23-demo: set by step 12's demo data only. Relaxes the approval separation rules. */
  demo: boolean;
}

interface CheckRow {
  id: string;
  issue_id: string;
  issue_key: string;
  project_id: string;
  request_type_id: string | null;
  subject_account_id: string | null;
  subject_source: string | null;
  category: string;
  channel: string | null;
  score: unknown;
  tier: string;
  tier_floor: string | null;
  policy_version: unknown;
  status: string;
  owner_checks_sent: unknown;
  created_at_ms: unknown;
  updated_at_ms: unknown;
  cant_sign_in_at_ms: unknown;
  demo: unknown;
}

const CHECK_COLUMNS = `id, issue_id, issue_key, project_id, request_type_id, subject_account_id,
  subject_source, category, channel, score, tier, tier_floor, policy_version, status, owner_checks_sent,
  created_at_ms, updated_at_ms, cant_sign_in_at_ms, demo`;

const SUBJECT_SOURCES: readonly string[] = ['created_event', 'changelog', 'unchanged', 'current'];

function toCheck(r: CheckRow): Check {
  return {
    id: r.id,
    issueId: r.issue_id,
    issueKey: r.issue_key,
    projectId: r.project_id,
    requestTypeId: r.request_type_id,
    subjectAccountId: r.subject_account_id,
    subjectSource:
      r.subject_source && SUBJECT_SOURCES.includes(r.subject_source)
        ? (r.subject_source as SubjectSource)
        : null,
    category: r.category as Category,
    channel: r.channel,
    score: num(r.score),
    tier: isTier(r.tier) ? r.tier : 'critical',
    tierFloor: isTier(r.tier_floor) ? r.tier_floor : null,
    policyVersion: num(r.policy_version),
    status: r.status as CheckStatus,
    ownerChecksSent: num(r.owner_checks_sent),
    createdAtMs: num(r.created_at_ms),
    updatedAtMs: num(r.updated_at_ms),
    cantSignInAtMs: numOrNull(r.cant_sign_in_at_ms),
    demo: bool(r.demo),
  };
}

export async function getCheckByIssue(issueId: string): Promise<Check | null> {
  const rows = await query<CheckRow>(
    `SELECT ${CHECK_COLUMNS} FROM checks WHERE issue_id = ?`,
    issueId,
  );
  return rows[0] ? toCheck(rows[0]) : null;
}

export async function getCheck(id: string): Promise<Check | null> {
  const rows = await query<CheckRow>(`SELECT ${CHECK_COLUMNS} FROM checks WHERE id = ?`, id);
  return rows[0] ? toCheck(rows[0]) : null;
}

/** Inserts a check unless the issue already has one. Returns true when this call created it. */
export async function insertCheck(c: Check): Promise<boolean> {
  const affected = await exec(
    `INSERT IGNORE INTO checks (${CHECK_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    c.id,
    c.issueId,
    c.issueKey,
    c.projectId,
    c.requestTypeId,
    c.subjectAccountId,
    c.subjectSource,
    c.category,
    c.channel,
    c.score,
    c.tier,
    c.tierFloor,
    c.policyVersion,
    c.status,
    c.ownerChecksSent,
    c.createdAtMs,
    c.updatedAtMs,
    c.cantSignInAtMs,
    c.demo,
  );
  return affected > 0;
}

/** Moves a check from one status to another; false if it was not in the expected status. */
export async function setCheckStatus(
  id: string,
  from: readonly CheckStatus[],
  to: CheckStatus,
  nowMs: number,
): Promise<boolean> {
  const placeholders = from.map(() => '?').join(', ');
  const affected = await exec(
    `UPDATE checks SET status = ?, updated_at_ms = ? WHERE id = ? AND status IN (${placeholders})`,
    to,
    nowMs,
    id,
    ...from,
  );
  return affected > 0;
}

/**
 * Verification (D24): only from the given status and only at the tier the proof was judged
 * against, so a tier that rose in the meantime stops it.
 */
export async function setCheckStatusAtTier(
  id: string,
  from: CheckStatus,
  to: CheckStatus,
  tier: Tier,
  nowMs: number,
): Promise<boolean> {
  const affected = await exec(
    'UPDATE checks SET status = ?, updated_at_ms = ? WHERE id = ? AND status = ? AND tier = ?',
    to,
    nowMs,
    id,
    from,
    tier,
  );
  return affected > 0;
}

/**
 * "This wasn't me" (finding 3): status, tier and floor in one conditional statement, written
 * before the factor, so a failure part-way leaves the check denied (the safe half).
 *
 * `late` (D90): the owner answering after an override was asked for. A withdrawn check is denied
 * too then, or withdrawing it would take the owner's "no" away after the override was used.
 */
export async function denyCheck(
  id: string,
  score: number,
  nowMs: number,
  late = false,
): Promise<boolean> {
  const affected = await exec(
    `UPDATE checks SET status = 'denied', tier = 'critical', tier_floor = 'critical',
       score = GREATEST(score, ?), updated_at_ms = ?
     WHERE id = ? AND status IN ('open', 'locked', 'verified'${late ? ", 'withdrawn'" : ''})`,
    score,
    nowMs,
    id,
  );
  return affected > 0;
}

/** D81, D82: what the gate asks of a verified check. Needs v011; before it, a schema error. */
export async function readPassMarks(checkId: string): Promise<PassMarks> {
  const rows = await query<{ last_passed: unknown; reporter: unknown; type: unknown }>(
    `SELECT (SELECT MAX(f.finished_at_ms) FROM factors f
               WHERE f.check_id = c.id AND f.status = 'passed') AS last_passed,
       c.reporter_changed_at_ms AS reporter, c.type_changed_at_ms AS type
     FROM checks c WHERE c.id = ?`,
    checkId,
  );
  const r = rows[0];
  if (!r) throw new Error('The check was not found');
  return {
    lastPassedAtMs: numOrNull(r.last_passed),
    reporterChanged: numOrNull(r.reporter) !== null,
    typeChanged: numOrNull(r.type) !== null,
  };
}

/** D82: sets or clears (null) the mark that blocks a check. updated_at_ms stays: not an answer. */
export async function markRequestChanged(
  checkId: string,
  what: 'reporter' | 'type',
  atMs: number | null,
): Promise<void> {
  await exec(
    what === 'reporter'
      ? 'UPDATE checks SET reporter_changed_at_ms = ? WHERE id = ?'
      : 'UPDATE checks SET type_changed_at_ms = ? WHERE id = ?',
    atMs,
    checkId,
  );
}

/** D82: when each mark was set, or null. Needs v011. */
export async function readChangeMarks(
  checkId: string,
): Promise<{ reporterAtMs: number | null; typeAtMs: number | null }> {
  const rows = await query<{ reporter: unknown; type: unknown }>(
    'SELECT reporter_changed_at_ms AS reporter, type_changed_at_ms AS type FROM checks WHERE id = ?',
    checkId,
  );
  return {
    reporterAtMs: numOrNull(rows[0]?.reporter),
    typeAtMs: numOrNull(rows[0]?.type),
  };
}

/** D82: clears a mark only if it is still the one that was read; a newer change keeps its own. */
export async function clearRequestChanged(
  checkId: string,
  what: 'reporter' | 'type',
  markedAtMs: number,
): Promise<boolean> {
  const affected = await exec(
    what === 'reporter'
      ? 'UPDATE checks SET reporter_changed_at_ms = NULL WHERE id = ? AND reporter_changed_at_ms = ?'
      : 'UPDATE checks SET type_changed_at_ms = NULL WHERE id = ? AND type_changed_at_ms = ?',
    checkId,
    markedAtMs,
  );
  return affected > 0;
}

/** D82: the sweep's one read per open request: who was verified, and whether a change is marked. */
export async function readReporterMark(
  issueId: string,
): Promise<{ subjectAccountId: string | null; marked: boolean } | null> {
  const rows = await query<{ subject_account_id: string | null; reporter: unknown }>(
    'SELECT subject_account_id, reporter_changed_at_ms AS reporter FROM checks WHERE issue_id = ?',
    issueId,
  );
  const r = rows[0];
  return r
    ? { subjectAccountId: r.subject_account_id, marked: numOrNull(r.reporter) !== null }
    : null;
}

/**
 * D82: an open check follows the request to its new sensitive type, but only if nobody has
 * answered. One statement, so an answer that arrives meanwhile keeps the check blocked.
 */
export async function retypeCheck(
  checkId: string,
  requestTypeId: string,
  category: Category,
  nowMs: number,
): Promise<boolean> {
  const affected = await exec(
    `UPDATE checks SET request_type_id = ?, category = ?, type_changed_at_ms = NULL, updated_at_ms = ?
     WHERE id = ? AND status = 'open'
       AND NOT EXISTS (SELECT 1 FROM factors f WHERE f.check_id = checks.id AND f.status = 'passed')`,
    requestTypeId,
    category,
    nowMs,
    checkId,
  );
  return affected > 0;
}

/** Audit B, F5: where a paged sweep list stopped: the last row's creation time and id. */
export interface SweepCursor {
  atMs: number;
  id: string;
}

/** Rows after the cursor, in (created_at_ms, id) order. Both columns are bound parameters. */
function afterCursor(
  atColumn: string,
  idColumn: string,
  cursor: SweepCursor | null,
): { sql: string; params: (string | number)[] } {
  if (!cursor) return { sql: '1 = 1', params: [] };
  return {
    sql: `(${atColumn} > ? OR (${atColumn} = ? AND ${idColumn} > ?))`,
    params: [cursor.atMs, cursor.atMs, cursor.id],
  };
}

/**
 * Checks the hourly sweep reconciles: any with an active factor, and ones changed lately.
 * Oldest first after the cursor (audit B, F5), so every such check is reached in turn.
 */
export async function listChecksToReconcile(
  sinceMs: number,
  cursor: SweepCursor | null,
  limit: number,
): Promise<{ id: string; createdAtMs: number }[]> {
  const after = afterCursor('ck.created_at_ms', 'ck.id', cursor);
  const rows = await query<{ id: string; created_at_ms: unknown }>(
    `SELECT ck.id AS id, ck.created_at_ms AS created_at_ms FROM checks ck
     WHERE (EXISTS (SELECT 1 FROM factors f WHERE f.check_id = ck.id
                    AND f.status IN ('awaiting_owner', 'code_issued', 'awaiting_approver'))
            OR (ck.status IN ('open', 'verified', 'locked', 'denied') AND ck.updated_at_ms >= ?))
       AND ${after.sql}
     ORDER BY ck.created_at_ms, ck.id LIMIT ${Math.floor(limit)}`,
    sinceMs,
    ...after.params,
  );
  return rows.map((r) => ({ id: r.id, createdAtMs: num(r.created_at_ms) }));
}

/**
 * Step 6: denied checks whose impersonation response isn't done and hasn't used its tries. Only
 * checks denied (by the ledger) at or after the cutover, so denials from before step 6 never get
 * a response; withdrawn and locked checks are never listed.
 */
export async function listImpersonationRepairs(
  cutoverAtMs: number,
  maxTries: number,
  limit: number,
): Promise<string[]> {
  const types = DENIAL_EVENTS.map(() => '?').join(', ');
  const rows = await query<{ id: string }>(
    `SELECT ck.id AS id FROM checks ck
     WHERE ck.status = 'denied'
       AND EXISTS (SELECT 1 FROM ledger l WHERE l.check_id = ck.id
                   AND l.event_type IN (${types}) AND l.created_at_ms >= ?)
       AND NOT EXISTS (SELECT 1 FROM ledger d WHERE d.event_id = CONCAT('impersonation.done:', ck.id))
       AND (SELECT COUNT(*) FROM ledger s WHERE s.check_id = ck.id
            AND s.event_type = 'impersonation.started') < ?
     ORDER BY ck.updated_at_ms, ck.id LIMIT ${Math.floor(limit)}`,
    ...DENIAL_EVENTS,
    cutoverAtMs,
    maxTries,
  );
  return rows.map((r) => r.id);
}

/**
 * Audit B, F4: mapped classifications that have no check (scoring failed until the queue gave
 * up). Oldest first after the cursor, any request status: the sweep assesses them, and D43 then
 * sees the check like any other.
 */
export async function listMappedWithoutCheck(
  cursor: SweepCursor | null,
  limit: number,
): Promise<{ issueId: string; issueKey: string; classifiedAtMs: number }[]> {
  const after = afterCursor('cl.classified_at_ms', 'cl.issue_id', cursor);
  // D73: a purged request keeps its classification, marked, and never gets a new check. Before
  // v010 has run the column is missing; nothing can have been purged then, so the list is read
  // without the mark.
  const list = (purgeMark: string) =>
    query<{ issue_id: string; issue_key: string; classified_at_ms: unknown }>(
      `SELECT cl.issue_id AS issue_id, cl.issue_key AS issue_key, cl.classified_at_ms AS classified_at_ms
       FROM classifications cl
       WHERE cl.mapped = TRUE${purgeMark}
         AND NOT EXISTS (SELECT 1 FROM checks ck WHERE ck.issue_id = cl.issue_id)
         AND ${after.sql}
       ORDER BY cl.classified_at_ms, cl.issue_id LIMIT ${Math.floor(limit)}`,
      ...after.params,
    );
  let rows: Awaited<ReturnType<typeof list>>;
  try {
    rows = await list(' AND cl.purged_at_ms IS NULL');
  } catch (error) {
    if (!isSchemaError(error)) throw error;
    rows = await list('');
  }
  return rows.map((r) => ({
    issueId: r.issue_id,
    issueKey: r.issue_key,
    classifiedAtMs: num(r.classified_at_ms),
  }));
}

/**
 * The rank of a tier in SQL, lowest first, matching TIERS in core/types.ts (a test compares the
 * two). FIELD() gives 0 for NULL or an unknown value, so anything known outranks it.
 */
export const TIER_RANK_SQL = (column: string): string =>
  `FIELD(${column}, 'low', 'elevated', 'high', 'critical')`;

/**
 * Reconcile's score and tier (audit finding 4). Risk only goes up, and the statement itself
 * enforces it: two reconciles working from different reads can arrive in any order, and the
 * later write must never lower what the earlier one stored. Each column is compared only with
 * its own stored value, so the result doesn't depend on the order SET assignments are applied.
 */
export async function setCheckScore(
  id: string,
  score: number,
  tier: Tier,
  tierFloor: Tier | null,
  nowMs: number,
): Promise<void> {
  await exec(
    `UPDATE checks SET
       score = GREATEST(score, ?),
       tier = CASE WHEN ${TIER_RANK_SQL('?')} > ${TIER_RANK_SQL('tier')} THEN ? ELSE tier END,
       tier_floor = CASE WHEN ${TIER_RANK_SQL('?')} > ${TIER_RANK_SQL('tier_floor')} THEN ? ELSE tier_floor END,
       updated_at_ms = ?
     WHERE id = ?`,
    score,
    tier,
    tier,
    tierFloor,
    tierFloor,
    nowMs,
    id,
  );
}

/** Claims the next owner check slot; false if another request got there first. */
export async function claimOwnerCheckSlot(
  id: string,
  expectedSent: number,
  nowMs: number,
): Promise<boolean> {
  const affected = await exec(
    `UPDATE checks SET owner_checks_sent = owner_checks_sent + 1, updated_at_ms = ?
     WHERE id = ? AND status = 'open' AND owner_checks_sent = ?`,
    nowMs,
    id,
    expectedSent,
  );
  return affected > 0;
}

/**
 * D33: marks or clears "Caller can't sign in" on an open check. Conditional on the current mark,
 * so a double click records one change. Returns false when nothing changed.
 */
export async function setCantSignIn(
  id: string,
  atMs: number | null,
  nowMs: number,
): Promise<boolean> {
  const affected = await exec(
    `UPDATE checks SET cant_sign_in_at_ms = ?, updated_at_ms = ?
     WHERE id = ? AND status = 'open' AND cant_sign_in_at_ms IS ${atMs === null ? 'NOT NULL' : 'NULL'}`,
    atMs,
    nowMs,
    id,
  );
  return affected > 0;
}

export async function releaseOwnerCheckSlot(id: string, nowMs: number): Promise<void> {
  await exec(
    `UPDATE checks SET owner_checks_sent = owner_checks_sent - 1, updated_at_ms = ?
     WHERE id = ? AND owner_checks_sent > 0`,
    nowMs,
    id,
  );
}

// ---------- signals ----------

interface SignalRow {
  signal_key: string;
  points: unknown;
  available: unknown;
  reason: string;
}

export async function listSignals(checkId: string): Promise<Signal[]> {
  const rows = await query<SignalRow>(
    'SELECT signal_key, points, available, reason FROM signals WHERE check_id = ? ORDER BY created_at_ms, signal_key',
    checkId,
  );
  return rows.map((r) => ({
    key: r.signal_key,
    points: num(r.points),
    available: bool(r.available),
    reason: r.reason,
  }));
}

/**
 * Audit B, F2: a signal with points that was added or raised after the check row was written
 * marks the row as changed, so the hourly sweep reconciles it even if the caller's own
 * reconcile failed. (While a check is created its signals come first and there is no row yet;
 * the update then changes nothing.)
 */
async function touchCheck(checkId: string, nowMs: number): Promise<void> {
  await exec(
    'UPDATE checks SET updated_at_ms = ? WHERE id = ? AND updated_at_ms < ?',
    nowMs,
    checkId,
    nowMs,
  );
}

/** INSERT IGNORE: a signal is written once per check and key, so retries are harmless. */
export async function insertSignal(checkId: string, s: Signal, nowMs: number): Promise<boolean> {
  const affected = await exec(
    `INSERT IGNORE INTO signals (check_id, signal_key, points, available, reason, created_at_ms)
     VALUES (?, ?, ?, ?, ?, ?)`,
    checkId,
    s.key,
    s.points,
    s.available,
    s.reason.slice(0, 255),
    nowMs,
  );
  if (affected > 0 && s.points > 0) await touchCheck(checkId, nowMs);
  return affected > 0;
}

/**
 * Raises a signal that is already stored with fewer points (D42 at send time: a check scored
 * before the manager changed has the signal at 0). Only ever raises, never lowers. Returns true
 * when the stored points went up or the signal was added.
 */
export async function raiseSignal(checkId: string, s: Signal, nowMs: number): Promise<boolean> {
  if (await insertSignal(checkId, s, nowMs)) return true;
  const affected = await exec(
    `UPDATE signals SET points = ?, available = ?, reason = ?
     WHERE check_id = ? AND signal_key = ? AND points < ?`,
    s.points,
    s.available,
    s.reason.slice(0, 255),
    checkId,
    s.key,
    s.points,
  );
  if (affected > 0) await touchCheck(checkId, nowMs);
  return affected > 0;
}

// ---------- factors ----------

export interface Factor {
  id: string;
  checkId: string;
  type: FactorType;
  status: FactorStatus;
  /** Null once the account was closed and erased (D72, v010). */
  subjectAccountId: string | null;
  confirmationIssueId: string | null;
  confirmationIssueKey: string | null;
  codeHash: string | null;
  codeExpiresAtMs: number | null;
  codesIssued: number;
  attempts: number;
  sentByAccountId: string | null;
  /** When an active factor expires (D26); null on rows written before 1.1. */
  expiresAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
  finishedAtMs: number | null;
  /** The person an approval was sent to (step 4); null for owner checks. */
  approverAccountId: string | null;
  /** An approval's number within its check (1 or 2); null for owner checks and failed sends. */
  slot: number | null;
}

interface FactorRow {
  id: string;
  check_id: string;
  type: string;
  status: string;
  subject_account_id: string | null;
  confirmation_issue_id: string | null;
  confirmation_issue_key: string | null;
  code_hash: string | null;
  code_expires_at_ms: unknown;
  codes_issued: unknown;
  attempts: unknown;
  sent_by_account_id: string | null;
  expires_at_ms: unknown;
  created_at_ms: unknown;
  updated_at_ms: unknown;
  finished_at_ms: unknown;
  approver_account_id: string | null;
  slot: unknown;
}

const FACTOR_COLUMNS = `id, check_id, type, status, subject_account_id, confirmation_issue_id,
  confirmation_issue_key, code_hash, code_expires_at_ms, codes_issued, attempts, sent_by_account_id,
  expires_at_ms, created_at_ms, updated_at_ms, finished_at_ms, approver_account_id, slot`;

function toFactor(r: FactorRow): Factor {
  return {
    id: r.id,
    checkId: r.check_id,
    type: r.type as FactorType,
    status: r.status as FactorStatus,
    subjectAccountId: r.subject_account_id,
    confirmationIssueId: r.confirmation_issue_id,
    confirmationIssueKey: r.confirmation_issue_key,
    codeHash: r.code_hash,
    codeExpiresAtMs: numOrNull(r.code_expires_at_ms),
    codesIssued: num(r.codes_issued),
    attempts: num(r.attempts),
    sentByAccountId: r.sent_by_account_id,
    expiresAtMs: numOrNull(r.expires_at_ms),
    createdAtMs: num(r.created_at_ms),
    updatedAtMs: num(r.updated_at_ms),
    finishedAtMs: numOrNull(r.finished_at_ms),
    approverAccountId: r.approver_account_id ?? null,
    slot: numOrNull(r.slot),
  };
}

export async function listFactors(checkId: string): Promise<Factor[]> {
  const rows = await query<FactorRow>(
    `SELECT ${FACTOR_COLUMNS} FROM factors WHERE check_id = ? ORDER BY created_at_ms`,
    checkId,
  );
  return rows.map(toFactor);
}

export async function getFactor(id: string): Promise<Factor | null> {
  const rows = await query<FactorRow>(`SELECT ${FACTOR_COLUMNS} FROM factors WHERE id = ?`, id);
  return rows[0] ? toFactor(rows[0]) : null;
}

export async function getFactorByConfirmationKey(issueKey: string): Promise<Factor | null> {
  const rows = await query<FactorRow>(
    `SELECT ${FACTOR_COLUMNS} FROM factors WHERE confirmation_issue_key = ?`,
    issueKey,
  );
  return rows[0] ? toFactor(rows[0]) : null;
}

export async function getFactorByConfirmationIssueId(issueId: string): Promise<Factor | null> {
  const rows = await query<FactorRow>(
    `SELECT ${FACTOR_COLUMNS} FROM factors WHERE confirmation_issue_id = ?`,
    issueId,
  );
  return rows[0] ? toFactor(rows[0]) : null;
}

/**
 * D43 (audit finding 3; audit B, F1, F5): the checks the sweep watches, oldest first after the
 * cursor. Open and locked checks, and denied and withdrawn ones that Cancel hasn't closed, with
 * no bypass and no monitored entry yet. The sweep asks Jira which of their requests are Done.
 */
export async function listWatchedChecks(
  cursor: SweepCursor | null,
  limit: number,
): Promise<
  { id: string; issueId: string; issueKey: string; status: CheckStatus; createdAtMs: number }[]
> {
  const after = afterCursor('c.created_at_ms', 'c.id', cursor);
  const rows = await query<{
    id: string;
    issue_id: string;
    issue_key: string;
    status: string;
    created_at_ms: unknown;
  }>(
    `SELECT c.id, c.issue_id, c.issue_key, c.status, c.created_at_ms FROM checks c
     WHERE c.status IN ('open', 'locked', 'denied', 'withdrawn')
       AND NOT EXISTS (SELECT 1 FROM ledger l WHERE l.event_id = CONCAT('gate.bypassed:', c.id))
       AND NOT EXISTS (SELECT 1 FROM ledger l WHERE l.event_id = CONCAT('gate.monitored:', c.id))
       AND NOT (c.status IN ('denied', 'withdrawn') AND EXISTS
                (SELECT 1 FROM ledger l WHERE l.event_id = CONCAT('gate.finished_passed:', c.id)))
       AND ${after.sql}
     ORDER BY c.created_at_ms, c.id LIMIT ${Math.floor(limit)}`,
    ...after.params,
  );
  return rows.map((r) => ({
    id: r.id,
    issueId: r.issue_id,
    issueKey: r.issue_key,
    status: r.status as CheckStatus,
    createdAtMs: num(r.created_at_ms),
  }));
}

/**
 * Waiting factors whose confirmation request exists, newest first: the sweep re-reads each
 * request's reporter, in case the event for a reporter change was lost (audit finding 2).
 */
export async function listActiveConfirmationFactors(limit: number): Promise<Factor[]> {
  const rows = await query<FactorRow>(
    `SELECT ${FACTOR_COLUMNS} FROM factors
     WHERE status IN ('awaiting_owner', 'code_issued', 'awaiting_approver')
       AND confirmation_issue_id IS NOT NULL AND confirmation_issue_key IS NOT NULL
     ORDER BY created_at_ms DESC LIMIT ${Math.floor(limit)}`,
  );
  return rows.map(toFactor);
}

export async function insertFactor(f: Factor): Promise<void> {
  await exec(
    `INSERT INTO factors (${FACTOR_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    f.id,
    f.checkId,
    f.type,
    f.status,
    f.subjectAccountId,
    f.confirmationIssueId,
    f.confirmationIssueKey,
    f.codeHash,
    f.codeExpiresAtMs,
    f.codesIssued,
    f.attempts,
    f.sentByAccountId,
    f.expiresAtMs,
    f.createdAtMs,
    f.updatedAtMs,
    f.finishedAtMs,
    f.approverAccountId,
    f.slot,
  );
}

/**
 * A failed send gives its slot back, so it doesn't use one of the two: approvals (step 4) and
 * owner checks (audit finding 9).
 */
export async function releaseFactorSlot(factorId: string, nowMs: number): Promise<void> {
  await exec('UPDATE factors SET slot = NULL, updated_at_ms = ? WHERE id = ?', nowMs, factorId);
}

export async function setFactorConfirmationIssue(
  id: string,
  issueId: string,
  issueKey: string,
  nowMs: number,
): Promise<void> {
  await exec(
    `UPDATE factors SET confirmation_issue_id = ?, confirmation_issue_key = ?, updated_at_ms = ?
     WHERE id = ?`,
    issueId,
    issueKey,
    nowMs,
    id,
  );
}

/**
 * The owner chose Yes: awaiting_owner -> code_issued with the first code. Only inside the response
 * window (D26, audit finding 8): an owner check past its deadline can't be revived before
 * reconcile has expired it.
 */
export async function issueFirstCode(
  id: string,
  codeHash: string,
  expiresAtMs: number,
  deadlineMs: number,
  nowMs: number,
): Promise<boolean> {
  const affected = await exec(
    `UPDATE factors SET status = 'code_issued', code_hash = ?, code_expires_at_ms = ?, codes_issued = 1,
       expires_at_ms = ?, updated_at_ms = ?
     WHERE id = ? AND status = 'awaiting_owner'
       AND (expires_at_ms IS NULL OR expires_at_ms >= ?)`,
    codeHash,
    expiresAtMs,
    deadlineMs,
    nowMs,
    id,
    nowMs,
  );
  return affected > 0;
}

/**
 * A replacement code. Keeps the attempt count; conditional on the number of codes so far, and on
 * the factor's deadline not having passed (D26, audit finding 8).
 */
export async function reissueCode(
  id: string,
  codeHash: string,
  expiresAtMs: number,
  expectedCodesIssued: number,
  maxCodes: number,
  deadlineMs: number,
  nowMs: number,
): Promise<boolean> {
  const affected = await exec(
    `UPDATE factors SET code_hash = ?, code_expires_at_ms = ?, codes_issued = codes_issued + 1,
       expires_at_ms = ?, updated_at_ms = ?
     WHERE id = ? AND status = 'code_issued' AND codes_issued = ? AND codes_issued < ?
       AND (expires_at_ms IS NULL OR expires_at_ms >= ?)`,
    codeHash,
    expiresAtMs,
    deadlineMs,
    nowMs,
    id,
    expectedCodesIssued,
    maxCodes,
    nowMs,
  );
  return affected > 0;
}

/**
 * Records a code submission outcome. Conditional on the state that was checked (status,
 * attempts and the code hash), so two concurrent submissions cannot both pass or both
 * spend the same attempt.
 */
export async function recordCodeOutcome(
  f: Factor,
  next: { status: FactorStatus; attempts: number; clearCode: boolean },
  nowMs: number,
): Promise<boolean> {
  const finished = next.status !== 'code_issued';
  const affected = await exec(
    `UPDATE factors SET status = ?, attempts = ?, code_hash = ${next.clearCode ? 'NULL' : 'code_hash'},
       updated_at_ms = ?, finished_at_ms = ?
     WHERE id = ? AND status = 'code_issued' AND attempts = ? AND code_hash = ?`,
    next.status,
    next.attempts,
    nowMs,
    finished ? nowMs : null,
    f.id,
    f.attempts,
    f.codeHash ?? '',
  );
  return affected > 0;
}

/**
 * Claims the closing of a factor's confirmation request, so only one worker transitions it
 * (two reconciles at once would otherwise both try, and the loser would record a false
 * "could not be closed"). A claim older than staleMs is taken over, so a worker that stopped
 * mid-close doesn't block the sweep for good.
 */
export async function claimConfirmationClose(
  factorId: string,
  nowMs: number,
  staleMs: number,
): Promise<boolean> {
  const affected = await exec(
    `UPDATE factors SET close_claimed_at_ms = ?
     WHERE id = ? AND (close_claimed_at_ms IS NULL OR close_claimed_at_ms < ?)`,
    nowMs,
    factorId,
    nowMs - staleMs,
  );
  return affected > 0;
}

/** Ends a factor from one of the given statuses (deny, void, expire, approve). */
/**
 * The approver's answer to a manager approval (step 4 review, fix 1). One statement, so the
 * check and the write are atomic: the factor moves only while it still waits AND its approver is
 * still the subject's manager on file, read from the directory inside this same statement. An
 * import that changes the manager before this statement runs makes it affect no row; one that
 * commits after it is ordered after the answer. An earlier read of the directory (for the
 * refusal message) is never what lets an answer through. The subject is the factor's own.
 * The response window is checked in the statement too (D26, audit finding 8).
 */
export async function answerManagerApproval(
  id: string,
  to: 'passed' | 'denied',
  nowMs: number,
): Promise<boolean> {
  const affected = await exec(
    `UPDATE factors SET status = ?, code_hash = NULL, updated_at_ms = ?, finished_at_ms = ?
     WHERE id = ? AND type = 'manager_approval' AND status = 'awaiting_approver'
       AND (expires_at_ms IS NULL OR expires_at_ms >= ?)
       AND approver_account_id IS NOT NULL
       AND approver_account_id = (SELECT d.manager_account_id FROM directory d
                                   WHERE d.account_id = factors.subject_account_id)`,
    to,
    nowMs,
    nowMs,
    id,
    nowMs,
  );
  return affected > 0;
}

/**
 * D60: the teammate's answer to a vouch, guarded: still waiting, not expired, and the viewer is
 * still its approver. The vouch has no directory tie, so that is the whole guard.
 */
export async function answerTeammateVouch(
  id: string,
  viewerAccountId: string,
  to: 'passed' | 'denied',
  nowMs: number,
): Promise<boolean> {
  if (!viewerAccountId) return false;
  const affected = await exec(
    `UPDATE factors SET status = ?, code_hash = NULL, updated_at_ms = ?, finished_at_ms = ?
     WHERE id = ? AND type = 'teammate_vouch' AND status = 'awaiting_approver'
       AND (expires_at_ms IS NULL OR expires_at_ms >= ?)
       AND approver_account_id = ?`,
    to,
    nowMs,
    nowMs,
    id,
    nowMs,
    viewerAccountId,
  );
  return affected > 0;
}

export async function finishFactor(
  id: string,
  from: readonly FactorStatus[],
  to: FactorStatus,
  nowMs: number,
): Promise<boolean> {
  const placeholders = from.map(() => '?').join(', ');
  const affected = await exec(
    `UPDATE factors SET status = ?, code_hash = NULL, updated_at_ms = ?, finished_at_ms = ?
     WHERE id = ? AND status IN (${placeholders})`,
    to,
    nowMs,
    nowMs,
    id,
    ...from,
  );
  return affected > 0;
}

/**
 * D54: before v007 widened factors.status, Forge SQL stored 'awaiting_approver' as
 * 'awaiting_approve' with no error. Each such row is an approval that was sent and whose request
 * reconcile has already closed, so it is voided. Its slot stays taken (it was a real send), and
 * reconcile repairs its missing factor.voided entry. Idempotent: a second run changes nothing.
 * Runs after the migration runner (lifecycle.ts); returns the number of rows changed.
 */
export async function voidTruncatedApprovals(): Promise<number> {
  return exec("UPDATE factors SET status = 'void' WHERE status = 'awaiting_approve'");
}
