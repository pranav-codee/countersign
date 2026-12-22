// The ledger in Forge SQL. Hashing and the append rules live in src/core/ledger.ts.
import { randomUUID } from 'crypto';
import {
  appendEntry,
  canonicalJson,
  type ChainHead,
  type JsonObject,
  type LedgerFields,
  type LedgerRow,
  type LedgerStore,
  LedgerContentionError,
} from '../../core/ledger';
import { actorFromRef, refFromActor } from '../../core/peopleRef';
import type { RecordedEvent } from '../../core/reconcile';
import { putLedgerHead } from '../kvs/store';
import { describeError, exec, isDuplicateKey, isMissingTable, num, query } from './db';
import { refForAccount } from './people';

interface Row {
  seq: unknown;
  event_id: string;
  check_id: string | null;
  issue_id: string | null;
  event_type: string;
  actor_account_id: string | null;
  data: string;
  created_at_ms: unknown;
  prev_hash: string;
  hash: string;
}

const COLUMNS =
  'seq, event_id, check_id, issue_id, event_type, actor_account_id, data, created_at_ms, prev_hash, hash';

function toRow(r: Row): LedgerRow {
  let data: JsonObject;
  try {
    data = JSON.parse(r.data) as JsonObject;
  } catch {
    // Unparseable data can never hash correctly, so verifyChain will flag this row.
    data = { unparseable: r.data };
  }
  return {
    seq: num(r.seq),
    eventId: r.event_id,
    checkId: r.check_id,
    issueId: r.issue_id,
    eventType: r.event_type,
    actorAccountId: r.actor_account_id,
    data,
    createdAtMs: num(r.created_at_ms),
    prevHash: r.prev_hash,
    hash: r.hash,
  };
}

/** The newest row's seq and hash, or null for an empty ledger. */
export async function readLedgerHead(): Promise<ChainHead | null> {
  const rows = await query<{ seq: unknown; hash: string }>(
    'SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1',
  );
  const r = rows[0];
  return r ? { seq: num(r.seq), hash: r.hash } : null;
}

const store: LedgerStore = {
  readHead: readLedgerHead,
  async insert(row: LedgerRow): Promise<'inserted' | 'duplicate'> {
    try {
      await exec(
        `INSERT INTO ledger (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        row.seq,
        row.eventId,
        row.checkId,
        row.issueId,
        row.eventType,
        row.actorAccountId,
        canonicalJson(row.data),
        row.createdAtMs,
        row.prevHash,
        row.hash,
      );
      return 'inserted';
    } catch (error) {
      if (isDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  },
  async eventExists(eventId: string): Promise<boolean> {
    const rows = await query<{ n: unknown }>(
      'SELECT 1 AS n FROM ledger WHERE event_id = ?',
      eventId,
    );
    return rows.length > 0;
  },
};

export interface LedgerEvent {
  /**
   * Deterministic (finding 17): a retried or repeated write of the same fact is dropped. Only
   * events that are distinct each time they happen (gate attempts, refusals) use a random id.
   */
  eventId?: string;
  checkId: string | null;
  issueId: string | null;
  eventType: string;
  /** The person who acted. Stored as an opaque "ref:<uuid>" (D39), never as the account id. */
  actorAccountId: string | null;
  data: JsonObject;
}

/**
 * D39: the value stored in the ledger's actor column. Before migration v004 has run there is no
 * people_refs table, and the account id is stored as before, with a warning; any other error
 * fails the write so the caller retries.
 */
export async function storedActor(accountId: string | null): Promise<string | null> {
  if (!accountId) return null;
  if (refFromActor(accountId)) return accountId;
  try {
    return actorFromRef(await refForAccount(accountId));
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    console.warn('People references not available yet (upgrade pending): actor stored as before');
    return accountId;
  }
}

/**
 * Appends a ledger entry. Throws if the append fails, so the caller's queue event is retried
 * or the user sees an error: every state change must reach the ledger. Returns the appended row,
 * or null when the event id was already recorded (D74: an export's seal names its row).
 */
export async function writeLedger(event: LedgerEvent): Promise<LedgerRow | null> {
  const fields: LedgerFields = {
    eventId: event.eventId ?? randomUUID(),
    checkId: event.checkId,
    issueId: event.issueId,
    eventType: event.eventType,
    actorAccountId: null,
    data: event.data,
    createdAtMs: Date.now(),
  };
  try {
    fields.actorAccountId = await storedActor(event.actorAccountId);
    const result = await appendEntry(store, fields);
    console.log(
      `Ledger ${event.eventType} ${result.status} seq=${result.row?.seq ?? '-'} check=${event.checkId ?? '-'}`,
    );
    if (result.row) {
      // D28: the anchor lets verification see rows deleted from the end. It may lag (two
      // writers), which verification allows; a failure here never undoes the append.
      try {
        await putLedgerHead({ seq: result.row.seq, hash: result.row.hash });
      } catch (error) {
        console.warn(`Ledger head anchor not updated: ${describeError(error)}`);
      }
    }
    return result.row;
  } catch (error) {
    if (error instanceof LedgerContentionError) {
      console.warn(
        `Ledger append gave up after ${error.tries} tries event=${error.eventId} check=${event.checkId ?? '-'}`,
      );
    } else {
      console.error(
        `Ledger append failed for ${event.eventType} check=${event.checkId ?? '-'}: ${describeError(error)}`,
      );
    }
    throw error;
  }
}

/** The check's own entries (not gate attempts), for reconcile (D25). */
export async function listRecordedForCheck(checkId: string): Promise<RecordedEvent[]> {
  const rows = await query<{ event_id: string; event_type: string; data: string }>(
    `SELECT event_id, event_type, data FROM ledger
     WHERE check_id = ? AND event_type NOT LIKE 'gate.%' ORDER BY seq`,
    checkId,
  );
  return rows.map((r) => {
    let data: JsonObject = {};
    try {
      const parsed: unknown = JSON.parse(r.data);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        data = parsed as JsonObject;
      }
    } catch {
      data = {};
    }
    return { eventId: r.event_id, eventType: r.event_type, data };
  });
}

/** The hash stored at one seq, or null when there is no such row. */
export async function ledgerHashAt(seq: number): Promise<string | null> {
  const rows = await query<{ hash: string }>('SELECT hash FROM ledger WHERE seq = ?', seq);
  return rows[0]?.hash ?? null;
}

/** D85: when the app recorded an export's seal, or null when no such export.created entry exists. */
export async function exportSealedAt(seq: number, hash: string): Promise<number | null> {
  const rows = await query<{ created_at_ms: unknown }>(
    "SELECT created_at_ms FROM ledger WHERE seq = ? AND hash = ? AND event_type = 'export.created'",
    seq,
    hash,
  );
  return rows[0] ? num(rows[0].created_at_ms) : null;
}

export async function listLedgerForIssue(
  issueIds: readonly string[],
  limit = 100,
): Promise<LedgerRow[]> {
  if (issueIds.length === 0) return [];
  const placeholders = issueIds.map(() => '?').join(', ');
  const rows = await query<Row>(
    `SELECT ${COLUMNS} FROM ledger WHERE issue_id IN (${placeholders}) ORDER BY seq DESC LIMIT ${Math.floor(limit)}`,
    ...issueIds,
  );
  return rows.map(toRow);
}

export async function listLedgerForCheck(checkId: string, limit = 100): Promise<LedgerRow[]> {
  const rows = await query<Row>(
    `SELECT ${COLUMNS} FROM ledger WHERE check_id = ? ORDER BY seq DESC LIMIT ${Math.floor(limit)}`,
    checkId,
  );
  return rows.map(toRow);
}

/** A page of the chain in seq order, for verification and export. */
export async function readLedgerPage(afterSeq: number, pageSize: number): Promise<LedgerRow[]> {
  const rows = await query<Row>(
    `SELECT ${COLUMNS} FROM ledger WHERE seq > ? ORDER BY seq ASC LIMIT ${Math.floor(pageSize)}`,
    afterSeq,
  );
  return rows.map(toRow);
}

/**
 * D74: one page of an export, ascending, never past toSeq (rows appended after the export began
 * stay out). With issue ids, only that request's entries; without, the whole chain.
 */
export async function readExportPage(
  issueIds: readonly string[] | null,
  afterSeq: number,
  toSeq: number,
  pageSize: number,
): Promise<LedgerRow[]> {
  if (issueIds && issueIds.length === 0) return [];
  const byIssue = issueIds ? `issue_id IN (${issueIds.map(() => '?').join(', ')}) AND ` : '';
  const rows = await query<Row>(
    `SELECT ${COLUMNS} FROM ledger WHERE ${byIssue}seq > ? AND seq <= ?
     ORDER BY seq ASC LIMIT ${Math.floor(pageSize)}`,
    ...(issueIds ?? []),
    afterSeq,
    toSeq,
  );
  return rows.map(toRow);
}

/**
 * D74: how many of a request's entries are at or below toSeq, and the seq of the max-th (when
 * there are more than max), so a request export stops at a whole page boundary.
 */
export async function countRequestEntries(
  issueIds: readonly string[],
  toSeq: number,
  max: number,
): Promise<{ count: number; seqAtMax: number | null }> {
  if (issueIds.length === 0) return { count: 0, seqAtMax: null };
  const placeholders = issueIds.map(() => '?').join(', ');
  const counted = await query<{ n: unknown }>(
    `SELECT COUNT(*) AS n FROM ledger WHERE issue_id IN (${placeholders}) AND seq <= ?`,
    ...issueIds,
    toSeq,
  );
  const count = num(counted[0]?.n);
  if (count <= max) return { count, seqAtMax: null };
  const at = await query<{ seq: unknown }>(
    `SELECT seq FROM ledger WHERE issue_id IN (${placeholders}) AND seq <= ?
     ORDER BY seq ASC LIMIT 1 OFFSET ${Math.floor(max) - 1}`,
    ...issueIds,
    toSeq,
  );
  return { count, seqAtMax: at[0] ? num(at[0].seq) : null };
}

/** One entry by its event id, or null (D43: the panel's bypass banner). */
export async function getLedgerEntry(eventId: string): Promise<LedgerRow | null> {
  const rows = await query<Row>(`SELECT ${COLUMNS} FROM ledger WHERE event_id = ?`, eventId);
  return rows[0] ? toRow(rows[0]) : null;
}

/** The newest entries of one type, newest first (D43: the admin page's bypass list). */
export async function listLedgerByType(eventType: string, limit: number): Promise<LedgerRow[]> {
  const rows = await query<Row>(
    `SELECT ${COLUMNS} FROM ledger WHERE event_type = ? ORDER BY seq DESC LIMIT ${Math.floor(limit)}`,
    eventType,
  );
  return rows.map(toRow);
}

/**
 * The stored transitions of one request's gate entries of one type, with when each was written
 * (D43; audit B, F15 matches them against when the request entered its status).
 */
export async function listGateTransitions(
  issueId: string,
  eventType: string,
): Promise<{ transition: unknown; createdAtMs: number }[]> {
  const rows = await query<{ data: string; created_at_ms: unknown }>(
    'SELECT data, created_at_ms FROM ledger WHERE issue_id = ? AND event_type = ?',
    issueId,
    eventType,
  );
  const transitionOf = (data: string): unknown => {
    try {
      return (JSON.parse(data) as { transition?: unknown }).transition ?? null;
    } catch {
      return null;
    }
  };
  return rows.map((r) => ({ transition: transitionOf(r.data), createdAtMs: num(r.created_at_ms) }));
}

/** Whether an entry with this id exists (D43: re-checked just before a bypass is recorded). */
export async function ledgerEventExists(eventId: string): Promise<boolean> {
  const rows = await query<{ n: unknown }>('SELECT 1 AS n FROM ledger WHERE event_id = ?', eventId);
  return rows.length > 0;
}
