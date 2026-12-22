// The overrides table (v012, D86). Forge SQL has no transactions, so every step is one conditional
// UPDATE that names the state it expects, and the gate opens last: only finishApproval writes
// 'approved'. The rules are in core/override.ts; these statements hold the races.
import {
  LIVE_OVERRIDE_STATUSES,
  OVERRIDE_STATUSES,
  type GateOverride,
  type Override,
  type OverrideHistoryItem,
  type OverrideNotice,
  type OverrideStatus,
  type OverrideUse,
} from '../../core/override';
import { isTier, type Tier } from '../../core/types';
import { bool, exec, isMissingTable, num, numOrNull, query } from './db';

interface Row {
  id: string;
  check_id: string;
  slot: unknown;
  status: string;
  subject_account_id: string | null;
  request_type_id: string | null;
  tier: string;
  asked_by_account_id: string | null;
  decided_by_account_id: string | null;
  demo: unknown;
  reason_length: unknown;
  security_issue_key: string | null;
  asked_at_ms: unknown;
  ask_ends_at_ms: unknown;
  decided_at_ms: unknown;
  ends_at_ms: unknown;
  used_at_ms: unknown;
  used_event_id: string | null;
  used_to_status_id: string | null;
  owner_asked_at_ms: unknown;
  security_decided_at_ms: unknown;
  security_used_at_ms: unknown;
  owner_used_at_ms: unknown;
}

const COLUMNS = `id, check_id, slot, status, subject_account_id, request_type_id, tier,
  asked_by_account_id, decided_by_account_id, demo, reason_length, security_issue_key, asked_at_ms,
  ask_ends_at_ms, decided_at_ms, ends_at_ms, used_at_ms, used_event_id, used_to_status_id,
  owner_asked_at_ms, security_decided_at_ms, security_used_at_ms, owner_used_at_ms`;

function toOverride(r: Row): Override {
  return {
    id: String(r.id),
    checkId: String(r.check_id),
    slot: numOrNull(r.slot),
    // A status this version doesn't know counts as ended, so it can never be approved or used.
    status: (OVERRIDE_STATUSES as readonly string[]).includes(r.status)
      ? (r.status as OverrideStatus)
      : 'void',
    subjectAccountId: r.subject_account_id,
    requestTypeId: r.request_type_id,
    tier: isTier(r.tier) ? r.tier : null,
    askedByAccountId: r.asked_by_account_id,
    decidedByAccountId: r.decided_by_account_id,
    demo: bool(r.demo),
    reasonLength: num(r.reason_length),
    securityKey: r.security_issue_key,
    askedAtMs: num(r.asked_at_ms),
    askEndsAtMs: numOrNull(r.ask_ends_at_ms),
    decidedAtMs: numOrNull(r.decided_at_ms),
    endsAtMs: numOrNull(r.ends_at_ms),
    usedAtMs: numOrNull(r.used_at_ms),
    usedEventId: r.used_event_id,
    usedToStatusId: r.used_to_status_id,
    ownerAskedAtMs: numOrNull(r.owner_asked_at_ms),
    securityDecidedAtMs: numOrNull(r.security_decided_at_ms),
    securityUsedAtMs: numOrNull(r.security_used_at_ms),
    ownerUsedAtMs: numOrNull(r.owner_used_at_ms),
  };
}

const marks = (xs: readonly unknown[]): string => xs.map(() => '?').join(', ');

/**
 * The check is still the one the override was asked for: open, nobody said no, neither the reporter
 * nor the type has changed, same person, same type.
 */
const sameCheck = (tier: string): string => `EXISTS (SELECT 1 FROM checks c
     WHERE c.id = overrides.check_id
       AND c.status = 'open' AND c.reporter_changed_at_ms IS NULL AND c.type_changed_at_ms IS NULL
       AND c.subject_account_id = overrides.subject_account_id
       AND c.request_type_id = overrides.request_type_id${tier})
   AND NOT EXISTS (SELECT 1 FROM factors f
     WHERE f.check_id = overrides.check_id AND f.status = 'denied')`;
const CHECK_UNCHANGED = sameCheck('');
/** And still at the tier read for this approval. Takes one parameter, the tier. */
const CHECK_AT_TIER = sameCheck(' AND c.tier = ?');

// ---------- asking ----------

/** The ask, in a slot the unique key lets only one take. Throws a duplicate-key error otherwise. */
export async function insertOverride(o: {
  id: string;
  checkId: string;
  slot: number;
  subjectAccountId: string;
  requestTypeId: string;
  tier: Tier;
  askedByAccountId: string;
  demo: boolean;
  reasonLength: number;
  nowMs: number;
}): Promise<void> {
  await exec(
    `INSERT INTO overrides (id, check_id, slot, status, subject_account_id, request_type_id, tier,
       asked_by_account_id, demo, reason_length, asked_at_ms, updated_at_ms)
     VALUES (?, ?, ?, 'asking', ?, ?, ?, ?, ?, ?, ?, ?)`,
    o.id,
    o.checkId,
    o.slot,
    o.subjectAccountId,
    o.requestTypeId,
    o.tier,
    o.askedByAccountId,
    o.demo,
    o.reasonLength,
    o.nowMs,
    o.nowMs,
  );
}

export async function setOverrideSecurityKey(id: string, key: string): Promise<void> {
  await exec('UPDATE overrides SET security_issue_key = ? WHERE id = ?', key, id);
}

/** The last step of an ask: only now can it be approved. False when the check changed meanwhile. */
export async function finishAsk(id: string, askEndsAtMs: number, nowMs: number): Promise<boolean> {
  return (
    (await exec(
      `UPDATE overrides SET status = 'asked', ask_ends_at_ms = ?, updated_at_ms = ?
       WHERE id = ? AND status = 'asking' AND ${CHECK_UNCHANGED}`,
      askEndsAtMs,
      nowMs,
      id,
    )) > 0
  );
}

/** An ask that could not be made: its slot is given back, so it doesn't use up one of the two. */
export async function failAsk(id: string, nowMs: number): Promise<boolean> {
  return (
    (await exec(
      `UPDATE overrides SET status = 'failed', slot = NULL, updated_at_ms = ?
       WHERE id = ? AND status = 'asking'`,
      nowMs,
      id,
    )) > 0
  );
}

// ---------- deciding ----------

/**
 * Step one of an approval: one admin claims it. The same admin may press Approve again after a
 * crash; anyone else is too late. The gate doesn't accept 'approving'.
 */
export async function beginApproval(
  id: string,
  approverId: string,
  tier: Tier,
  nowMs: number,
): Promise<boolean> {
  return (
    (await exec(
      `UPDATE overrides SET status = 'approving', decided_by_account_id = ?, decided_at_ms = ?,
         tier = ?, updated_at_ms = ?
       WHERE id = ? AND ask_ends_at_ms >= ?
         AND (status = 'asked' OR (status = 'approving' AND decided_by_account_id = ?))
         AND ${CHECK_AT_TIER}`,
      approverId,
      nowMs,
      tier,
      nowMs,
      id,
      nowMs,
      approverId,
      tier,
    )) > 0
  );
}

/** Step two, after the ledger entry: the gate opens, for the person who asked, until endsAtMs. */
export async function finishApproval(
  id: string,
  approverId: string,
  tier: Tier,
  endsAtMs: number,
  nowMs: number,
): Promise<boolean> {
  return (
    (await exec(
      `UPDATE overrides SET status = 'approved', ends_at_ms = ?, updated_at_ms = ?
       WHERE id = ? AND status = 'approving' AND decided_by_account_id = ? AND ${CHECK_AT_TIER}`,
      endsAtMs,
      nowMs,
      id,
      approverId,
      tier,
    )) > 0
  );
}

export async function refuseOverride(
  id: string,
  approverId: string,
  nowMs: number,
): Promise<boolean> {
  return (
    (await exec(
      `UPDATE overrides SET status = 'refused', decided_by_account_id = ?, decided_at_ms = ?,
         updated_at_ms = ?
       WHERE id = ? AND status = 'asked'`,
      approverId,
      nowMs,
      nowMs,
      id,
    )) > 0
  );
}

// ---------- ending ----------

/** Ends a live override. False when it was no longer live, so only one caller records the end. */
export async function endOverride(
  id: string,
  to: 'withdrawn' | 'expired' | 'void',
  nowMs: number,
  from: readonly OverrideStatus[] = LIVE_OVERRIDE_STATUSES,
): Promise<boolean> {
  return (
    (await exec(
      `UPDATE overrides SET status = ?, updated_at_ms = ?
       WHERE id = ? AND status IN (${marks(from)})`,
      to,
      nowMs,
      id,
      ...from,
    )) > 0
  );
}

/**
 * The gate let a request through on it. Once only: the first event wins, and a second one is told.
 * Any status, because the pass really happened even if someone ended the override a moment later.
 */
export async function markOverrideUsed(
  id: string,
  use: { eventId: string; atMs: number; toStatusId: string | null },
  nowMs: number,
): Promise<boolean> {
  return (
    (await exec(
      `UPDATE overrides SET status = 'used', used_at_ms = ?, used_event_id = ?,
         used_to_status_id = ?, updated_at_ms = ?
       WHERE id = ? AND used_event_id IS NULL`,
      use.atMs,
      use.eventId,
      use.toStatusId,
      nowMs,
      id,
    )) > 0
  );
}

const NOTICE_COLUMNS: Record<OverrideNotice, string> = {
  owner_asked: 'owner_asked_at_ms',
  security_decided: 'security_decided_at_ms',
  security_used: 'security_used_at_ms',
  owner_used: 'owner_used_at_ms',
};

export async function markNoticeSent(
  id: string,
  notice: OverrideNotice,
  atMs: number,
): Promise<void> {
  await exec(`UPDATE overrides SET ${NOTICE_COLUMNS[notice]} = ? WHERE id = ?`, atMs, id);
}

// ---------- reading ----------

export async function getOverride(id: string): Promise<Override | null> {
  const rows = await query<Row>(`SELECT ${COLUMNS} FROM overrides WHERE id = ?`, id);
  return rows[0] ? toOverride(rows[0]) : null;
}

/** A check's overrides, oldest first (two at most, plus any that failed). */
export async function listOverrides(checkId: string): Promise<Override[]> {
  const rows = await query<Row>(
    `SELECT ${COLUMNS} FROM overrides WHERE check_id = ? ORDER BY asked_at_ms, id`,
    checkId,
  );
  return rows.map(toOverride);
}

/**
 * The gate's one extra read: the approved override with what its check says now, in one statement.
 * core/override.ts compares them.
 */
export async function readGateOverride(checkId: string): Promise<GateOverride | null> {
  const rows = await query<{
    id: string;
    status: string;
    ends_at_ms: unknown;
    tier: string;
    asked_by_account_id: string | null;
    subject_account_id: string | null;
    request_type_id: string | null;
    check_subject: string | null;
    check_type: string | null;
    category: string;
    reporter_at: unknown;
    type_at: unknown;
  }>(
    `SELECT o.id, o.status, o.ends_at_ms, o.tier, o.asked_by_account_id, o.subject_account_id,
       o.request_type_id, c.subject_account_id AS check_subject, c.request_type_id AS check_type,
       c.category AS category, c.reporter_changed_at_ms AS reporter_at,
       c.type_changed_at_ms AS type_at
     FROM overrides o JOIN checks c ON c.id = o.check_id
     WHERE o.check_id = ? AND o.status = 'approved'
     ORDER BY o.asked_at_ms DESC LIMIT 1`,
    checkId,
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: String(r.id),
    status: r.status,
    endsAtMs: numOrNull(r.ends_at_ms),
    tier: isTier(r.tier) ? r.tier : null,
    askedByAccountId: r.asked_by_account_id,
    subjectAccountId: r.subject_account_id,
    requestTypeId: r.request_type_id,
    check: {
      subjectAccountId: r.check_subject,
      requestTypeId: r.check_type,
      category: r.category,
      reporterChanged: numOrNull(r.reporter_at) !== null,
      typeChanged: numOrNull(r.type_at) !== null,
    },
  };
}

/**
 * 4c: this person has a check that was denied since `sinceMs`, on any request. Both the check's row
 * and its denied factors are read, because a denial writes them one after the other.
 */
export async function deniedSince(subjectAccountId: string, sinceMs: number): Promise<boolean> {
  const rows = await query<{ n: unknown }>(
    `SELECT 1 AS n FROM checks c
     WHERE c.subject_account_id = ?
       AND ((c.status = 'denied' AND c.updated_at_ms >= ?)
         OR EXISTS (SELECT 1 FROM factors f
                    WHERE f.check_id = c.id AND f.status = 'denied' AND f.finished_at_ms >= ?))
     LIMIT 1`,
    subjectAccountId,
    sinceMs,
    sinceMs,
  );
  return rows.length > 0;
}

/** What the approver sees about the person: the last 30 days, this request left out. */
export async function subjectHistory(
  subjectAccountId: string,
  exceptCheckId: string,
  sinceMs: number,
  limit: number,
): Promise<OverrideHistoryItem[]> {
  const n = Math.floor(limit);
  const [checks, overrides] = await Promise.all([
    query<{ issue_key: string; status: string; at_ms: unknown }>(
      `SELECT issue_key, status, updated_at_ms AS at_ms FROM checks
       WHERE subject_account_id = ? AND id <> ? AND status IN ('denied', 'locked', 'withdrawn')
         AND updated_at_ms >= ?
       ORDER BY updated_at_ms DESC LIMIT ${n}`,
      subjectAccountId,
      exceptCheckId,
      sinceMs,
    ),
    query<{ issue_key: string; at_ms: unknown }>(
      `SELECT c.issue_key, o.asked_at_ms AS at_ms FROM overrides o JOIN checks c ON c.id = o.check_id
       WHERE o.subject_account_id = ? AND o.check_id <> ? AND o.asked_at_ms >= ?
         AND o.ask_ends_at_ms IS NOT NULL
       ORDER BY o.asked_at_ms DESC LIMIT ${n}`,
      subjectAccountId,
      exceptCheckId,
      sinceMs,
    ),
  ]);
  return [
    ...checks.map((r) => ({
      kind: r.status as OverrideHistoryItem['kind'],
      issueKey: String(r.issue_key),
      atMs: num(r.at_ms),
    })),
    ...overrides.map((r) => ({
      kind: 'override' as const,
      issueKey: String(r.issue_key),
      atMs: num(r.at_ms),
    })),
  ]
    .sort((a, b) => b.atMs - a.atMs)
    .slice(0, n);
}

/** Overrides asked for since `sinceMs`, for the security request. Live and demo apart. */
export async function countOverridesSince(sinceMs: number, demo: boolean): Promise<number> {
  const rows = await query<{ n: unknown }>(
    `SELECT COUNT(*) AS n FROM overrides
     WHERE asked_at_ms >= ? AND demo = ? AND status <> 'failed'`,
    sinceMs,
    demo,
  );
  return num(rows[0]?.n);
}

/**
 * D90: whether an override was ever asked for on this check, and whether one was used: "This
 * wasn't me" then stays open on the owner's page. Before v012 has run there is none.
 */
export async function overrideOnCheck(checkId: string): Promise<'asked' | 'used' | null> {
  try {
    const rows = await query<{ used_at_ms: unknown }>(
      'SELECT used_at_ms FROM overrides WHERE check_id = ? AND ask_ends_at_ms IS NOT NULL',
      checkId,
    );
    if (rows.length === 0) return null;
    return rows.some((r) => numOrNull(r.used_at_ms) !== null) ? 'used' : 'asked';
  } catch (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
}

/** D43: when the check's overrides were used, and the status each let the request move to. */
export async function listOverrideUses(checkId: string): Promise<OverrideUse[]> {
  const rows = await query<{ used_at_ms: unknown; used_to_status_id: string | null }>(
    `SELECT used_at_ms, used_to_status_id FROM overrides
     WHERE check_id = ? AND used_event_id IS NOT NULL AND used_at_ms IS NOT NULL`,
    checkId,
  );
  return rows.map((r) => ({ usedAtMs: num(r.used_at_ms), toStatusId: r.used_to_status_id }));
}

/** For the sweep: everything still live, and everything asked for since `sinceMs`. */
export async function listOverridesToSweep(sinceMs: number, limit: number): Promise<Override[]> {
  const rows = await query<Row>(
    `SELECT ${COLUMNS} FROM overrides
     WHERE status IN (${marks(LIVE_OVERRIDE_STATUSES)}) OR asked_at_ms >= ?
     ORDER BY asked_at_ms LIMIT ${Math.floor(limit)}`,
    ...LIVE_OVERRIDE_STATUSES,
    sinceMs,
  );
  return rows.map(toOverride);
}

/** The ids of some checks' overrides, for the KVS keys that go with them (D73). */
export async function overrideIdsOf(checkIds: readonly string[]): Promise<string[]> {
  if (checkIds.length === 0) return [];
  const rows = await query<{ id: string }>(
    `SELECT id FROM overrides WHERE check_id IN (${marks(checkIds)})`,
    ...checkIds,
  );
  return rows.map((r) => String(r.id));
}
