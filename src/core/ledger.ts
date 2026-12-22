// The hash-chained ledger (D16). Each row stores prev_hash and
// hash = SHA-256(prev_hash + canonical JSON of the row without its hash).
// Plain SHA-256, so anyone can verify an export without the app. It detects edits to rows and
// deletions in the middle of the chain. Deleting rows at the end is detected only against the
// head anchor kept in KVS (D28). It cannot detect a full rewrite of the chain by someone with
// write access to the app's database (only the app itself has that). See DECISIONS.md D16.
import { createHash } from 'crypto';
import { canonicalJson, type JsonObject } from './canonicalJson';

export { canonicalJson, type JsonObject, type JsonValue } from './canonicalJson';

export const GENESIS_HASH = '0'.repeat(64);

export interface LedgerFields {
  eventId: string;
  checkId: string | null;
  issueId: string | null;
  eventType: string;
  actorAccountId: string | null;
  data: JsonObject;
  createdAtMs: number;
}

export interface LedgerRow extends LedgerFields {
  seq: number;
  prevHash: string;
  hash: string;
}

export interface ChainHead {
  seq: number;
  hash: string;
}

/** The object that is hashed: every column except hash. */
export function hashedBody(row: Omit<LedgerRow, 'hash'>): JsonObject {
  return {
    seq: row.seq,
    eventId: row.eventId,
    checkId: row.checkId,
    issueId: row.issueId,
    eventType: row.eventType,
    actorAccountId: row.actorAccountId,
    data: row.data,
    createdAtMs: row.createdAtMs,
    prevHash: row.prevHash,
  };
}

export function chainHash(prevHash: string, body: JsonObject): string {
  return createHash('sha256')
    .update(prevHash + canonicalJson(body), 'utf8')
    .digest('hex');
}

/** The next row after head (or the first row when head is null). */
export function buildEntry(head: ChainHead | null, fields: LedgerFields): LedgerRow {
  const seq = head ? head.seq + 1 : 1;
  const prevHash = head ? head.hash : GENESIS_HASH;
  const partial = { ...fields, seq, prevHash };
  return { ...partial, hash: chainHash(prevHash, hashedBody(partial)) };
}

export interface VerifyResult {
  ok: boolean;
  checked: number;
  firstBadSeq?: number;
  reason?: string;
  last: ChainHead | null;
}

/**
 * Verifies rows in seq order. With no start, the rows must begin at seq 1 with the genesis
 * prev_hash. With a start (the last row of the previous page), they must continue from it.
 */
export function verifyChain(rows: readonly LedgerRow[], start?: ChainHead | null): VerifyResult {
  let expectedSeq = start ? start.seq + 1 : 1;
  let expectedPrev = start ? start.hash : GENESIS_HASH;
  let checked = 0;
  let last: ChainHead | null = start ?? null;
  for (const row of rows) {
    const fail = (reason: string): VerifyResult => ({
      ok: false,
      checked,
      firstBadSeq: row.seq,
      reason,
      last,
    });
    if (row.seq !== expectedSeq) {
      return fail(
        `expected seq ${expectedSeq}, found ${row.seq} (a row is missing or out of order)`,
      );
    }
    if (row.prevHash !== expectedPrev) {
      return fail('prev_hash does not match the previous row');
    }
    let recomputed: string;
    try {
      recomputed = chainHash(row.prevHash, hashedBody(row));
    } catch (error) {
      return fail(`row cannot be hashed: ${error instanceof Error ? error.message : 'unknown'}`);
    }
    if (recomputed !== row.hash) {
      return fail('hash does not match the row contents');
    }
    checked += 1;
    last = { seq: row.seq, hash: row.hash };
    expectedSeq = row.seq + 1;
    expectedPrev = row.hash;
  }
  return { ok: true, checked, last };
}

export interface LedgerStore {
  readHead(): Promise<ChainHead | null>;
  /** Inserts the row. 'duplicate' when a unique key (seq or event id) already exists. */
  insert(row: LedgerRow): Promise<'inserted' | 'duplicate'>;
  eventExists(eventId: string): Promise<boolean>;
}

export interface AppendResult {
  status: 'appended' | 'already_recorded';
  row: LedgerRow | null;
}

export const MAX_APPEND_TRIES = 5;
export const BACKOFF_MIN_MS = 20;
export const BACKOFF_MAX_MS = 200;

/** A random wait between BACKOFF_MIN_MS and BACKOFF_MAX_MS. random() returns [0, 1). */
export function backoffMs(random: () => number): number {
  return Math.floor(BACKOFF_MIN_MS + random() * (BACKOFF_MAX_MS - BACKOFF_MIN_MS));
}

export interface AppendOptions {
  build?: (head: ChainHead | null, fields: LedgerFields) => LedgerRow;
  maxTries?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Appends one entry. On a duplicate key: if the event id is already recorded, the append is
 * done (idempotent retries). Otherwise another writer took the seq, so after a short random
 * wait the head is read again and prev_hash and hash are recomputed from that fresh head; old
 * values are never reused.
 */
export async function appendEntry(
  store: LedgerStore,
  fields: LedgerFields,
  options: AppendOptions = {},
): Promise<AppendResult> {
  const build = options.build ?? buildEntry;
  const maxTries = options.maxTries ?? MAX_APPEND_TRIES;
  const sleep = options.sleep ?? realSleep;
  const random = options.random ?? Math.random;
  for (let attempt = 1; attempt <= maxTries; attempt += 1) {
    const head = await store.readHead();
    const row = build(head, fields);
    const outcome = await store.insert(row);
    if (outcome === 'inserted') return { status: 'appended', row };
    if (await store.eventExists(fields.eventId)) return { status: 'already_recorded', row: null };
    if (attempt < maxTries) await sleep(backoffMs(random));
  }
  throw new LedgerContentionError(fields.eventId, maxTries);
}

/** Every try lost the seq to another writer. The caller logs it and its event is retried. */
export class LedgerContentionError extends Error {
  constructor(
    readonly eventId: string,
    readonly tries: number,
  ) {
    super(`Ledger append failed after ${tries} tries (seq contention)`);
    this.name = 'LedgerContentionError';
  }
}

export interface AnchorCheck {
  ok: boolean;
  reason?: string;
}

/**
 * D28: the chain must reach the head stored in KVS after each append, and the row at that seq
 * must carry the stored hash. This catches rows deleted from the end, which the chain alone
 * cannot see. The anchor may lag the real head (two writers), never lead it.
 */
export function checkAnchor(
  anchor: ChainHead | null,
  last: ChainHead | null,
  hashAtAnchorSeq: string | null,
): AnchorCheck {
  if (!anchor) return { ok: true };
  if (!last || last.seq < anchor.seq) {
    return {
      ok: false,
      reason: `the chain ends at seq ${last?.seq ?? 0}, but seq ${anchor.seq} was written: rows at the end are missing`,
    };
  }
  if (hashAtAnchorSeq !== anchor.hash) {
    return { ok: false, reason: `row ${anchor.seq} does not match the recorded head` };
  }
  return { ok: true };
}
