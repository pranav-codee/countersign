// The directory table (D38): one row per person, with their manager, the number on file
// (encrypted, masked, keyed hash) and the privileged flag. Never logged.
import type { DirectorySource, ExistingEntry } from '../../core/directory';
import { bool, exec, num, numOrNull, query } from './db';

export interface DirectoryEntry {
  accountId: string;
  managerAccountId: string | null;
  phoneMasked: string | null;
  phoneHash: string | null;
  privileged: boolean;
  source: string;
  updatedAtMs: number;
}

interface Row {
  account_id: string;
  manager_account_id: string | null;
  phone_masked: string | null;
  phone_hash: string | null;
  privileged: unknown;
  source: string;
  updated_at_ms: unknown;
}

const COLUMNS =
  'account_id, manager_account_id, phone_masked, phone_hash, privileged, source, updated_at_ms';

function toEntry(r: Row): DirectoryEntry {
  return {
    accountId: r.account_id,
    managerAccountId: r.manager_account_id,
    phoneMasked: r.phone_masked,
    phoneHash: r.phone_hash,
    privileged: bool(r.privileged),
    source: r.source,
    updatedAtMs: num(r.updated_at_ms),
  };
}

export async function getDirectoryEntry(accountId: string): Promise<DirectoryEntry | null> {
  const rows = await query<Row>(`SELECT ${COLUMNS} FROM directory WHERE account_id = ?`, accountId);
  return rows[0] ? toEntry(rows[0]) : null;
}

export const DIRECTORY_LIST_LIMIT = 500;

export async function listDirectory(): Promise<{ entries: DirectoryEntry[]; capped: boolean }> {
  const rows = await query<Row>(
    `SELECT ${COLUMNS} FROM directory ORDER BY updated_at_ms DESC LIMIT ${DIRECTORY_LIST_LIMIT + 1}`,
  );
  return {
    entries: rows.slice(0, DIRECTORY_LIST_LIMIT).map(toEntry),
    capped: rows.length > DIRECTORY_LIST_LIMIT,
  };
}

/**
 * D41 and D42: when the person's number and manager were last set. A separate read, so the
 * entry above keeps working before migration v006 has run. Null when there is no row.
 */
export async function getDirectoryTimes(
  accountId: string,
): Promise<{ managerSetAtMs: number | null; phoneSetAtMs: number | null } | null> {
  const rows = await query<{ manager_set_at_ms: unknown; phone_set_at_ms: unknown }>(
    'SELECT manager_set_at_ms, phone_set_at_ms FROM directory WHERE account_id = ?',
    accountId,
  );
  const r = rows[0];
  return r
    ? { managerSetAtMs: numOrNull(r.manager_set_at_ms), phoneSetAtMs: numOrNull(r.phone_set_at_ms) }
    : null;
}

/**
 * The current rows for these accounts, to work out what an import changes. Imports wait for the
 * baseline, which runs only after migration v006, so the newer columns are there.
 */
export async function existingEntries(
  accountIds: readonly string[],
): Promise<Map<string, ExistingEntry>> {
  const out = new Map<string, ExistingEntry>();
  const unique = [...new Set(accountIds)];
  // 200 rows at most per import (MAX_IMPORT_ROWS), so one IN list is enough.
  if (unique.length === 0) return out;
  const rows = await query<Row & { manager_set_at_ms: unknown; phone_set_at_ms: unknown }>(
    `SELECT ${COLUMNS}, manager_set_at_ms, phone_set_at_ms FROM directory
     WHERE account_id IN (${unique.map(() => '?').join(', ')})`,
    ...unique,
  );
  for (const r of rows) {
    const e = toEntry(r);
    out.set(e.accountId, {
      accountId: e.accountId,
      managerAccountId: e.managerAccountId,
      phoneHash: e.phoneHash,
      privileged: e.privileged,
      phoneMasked: e.phoneMasked,
      managerSetAtMs: numOrNull(r.manager_set_at_ms),
      phoneSetAtMs: numOrNull(r.phone_set_at_ms),
    });
  }
  return out;
}

/** One page of the directory in account-id order, for the baseline (D40). */
export async function listDirectoryAfter(
  afterAccountId: string,
  limit: number,
): Promise<DirectoryEntry[]> {
  const rows = await query<Row>(
    `SELECT ${COLUMNS} FROM directory WHERE account_id > ? ORDER BY account_id LIMIT ${Math.floor(limit)}`,
    afterAccountId,
  );
  return rows.map(toEntry);
}

export interface DirectoryWrite {
  accountId: string;
  managerAccountId: string | null;
  phoneEnc: string | null;
  phoneMasked: string | null;
  phoneHash: string | null;
  privileged: boolean;
  source: DirectorySource;
  /** D42 and D41: null for the initial import and for values that never changed after it. */
  managerSetAtMs: number | null;
  phoneSetAtMs: number | null;
}

/**
 * Adds the row, or replaces every value of an existing one. Two statements, each safe to repeat:
 * a re-import after a failure part-way converges on the file's values.
 */
export async function upsertDirectoryEntry(w: DirectoryWrite, nowMs: number): Promise<void> {
  const inserted = await exec(
    `INSERT IGNORE INTO directory
     (account_id, manager_account_id, phone_enc, phone_masked, phone_hash, privileged, source,
      manager_set_at_ms, phone_set_at_ms, created_at_ms, updated_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    w.accountId,
    w.managerAccountId,
    w.phoneEnc,
    w.phoneMasked,
    w.phoneHash,
    w.privileged,
    w.source,
    w.managerSetAtMs,
    w.phoneSetAtMs,
    nowMs,
    nowMs,
  );
  if (inserted > 0) return;
  await exec(
    `UPDATE directory SET manager_account_id = ?, phone_enc = ?, phone_masked = ?, phone_hash = ?,
     privileged = ?, source = ?, manager_set_at_ms = ?, phone_set_at_ms = ?, updated_at_ms = ?
     WHERE account_id = ?`,
    w.managerAccountId,
    w.phoneEnc,
    w.phoneMasked,
    w.phoneHash,
    w.privileged,
    w.source,
    w.managerSetAtMs,
    w.phoneSetAtMs,
    nowMs,
    w.accountId,
  );
}

export async function removeDirectoryEntry(accountId: string): Promise<boolean> {
  return (await exec('DELETE FROM directory WHERE account_id = ?', accountId)) > 0;
}

/** D47: whether the directory has any row at all. A failed read throws (D44: retried). */
export async function directoryHasRows(): Promise<boolean> {
  const rows = await query<{ n: unknown }>('SELECT 1 AS n FROM directory LIMIT 1');
  return rows.length > 0;
}

/**
 * Step 5: the number on file for the callback's reveal: the ciphertext and its keyed hash. A
 * separate read, so the lists above never carry the ciphertext. Null when there is no row.
 */
export async function getPhoneOnFile(
  accountId: string,
): Promise<{ phoneEnc: string | null; phoneHash: string | null } | null> {
  const rows = await query<{ phone_enc: string | null; phone_hash: string | null }>(
    'SELECT phone_enc, phone_hash FROM directory WHERE account_id = ?',
    accountId,
  );
  const r = rows[0];
  return r ? { phoneEnc: r.phone_enc, phoneHash: r.phone_hash } : null;
}

/**
 * Step 5 (decision 3): how many other people's rows carry this keyed hash. Uses
 * idx_directory_phone_hash. Never says who.
 */
export async function countOtherRowsWithPhoneHash(
  phoneHash: string,
  accountId: string,
): Promise<number> {
  const rows = await query<{ n: unknown }>(
    'SELECT COUNT(*) AS n FROM directory WHERE phone_hash = ? AND account_id <> ?',
    phoneHash,
    accountId,
  );
  return rows[0] ? num(rows[0].n) : 0;
}

/**
 * The facts the three number signals read (D41, decisions 2 and 3), from a row and its times
 * already read. Undefined without a row or its times: the signals are then unavailable. A
 * failed count throws, so a scoring queue retries (D44).
 */
export async function phoneFactsFor(
  entry: Pick<DirectoryEntry, 'accountId' | 'phoneHash'> | null,
  times: { phoneSetAtMs: number | null } | null,
): Promise<{ hasNumber: boolean; setAtMs: number | null; sharedWith: number } | undefined> {
  if (!entry || !times) return undefined;
  const hash = entry.phoneHash;
  return {
    hasNumber: hash !== null,
    setAtMs: times.phoneSetAtMs,
    sharedWith: hash ? await countOtherRowsWithPhoneHash(hash, entry.accountId) : 0,
  };
}

/** A row exactly as stored (encrypted and hashed values only), for step 12's snapshots (D68). */
export interface StoredDirectoryRow {
  accountId: string;
  managerAccountId: string | null;
  phoneEnc: string | null;
  phoneMasked: string | null;
  phoneHash: string | null;
  privileged: boolean;
  source: string;
  managerSetAtMs: number | null;
  phoneSetAtMs: number | null;
}

export async function getStoredDirectoryRow(accountId: string): Promise<StoredDirectoryRow | null> {
  const rows = await query<{
    account_id: string;
    manager_account_id: string | null;
    phone_enc: string | null;
    phone_masked: string | null;
    phone_hash: string | null;
    privileged: unknown;
    source: string;
    manager_set_at_ms: unknown;
    phone_set_at_ms: unknown;
  }>(
    `SELECT account_id, manager_account_id, phone_enc, phone_masked, phone_hash, privileged, source,
            manager_set_at_ms, phone_set_at_ms
     FROM directory WHERE account_id = ?`,
    accountId,
  );
  const r = rows[0];
  return r
    ? {
        accountId: r.account_id,
        managerAccountId: r.manager_account_id,
        phoneEnc: r.phone_enc,
        phoneMasked: r.phone_masked,
        phoneHash: r.phone_hash,
        privileged: bool(r.privileged),
        source: r.source,
        managerSetAtMs: numOrNull(r.manager_set_at_ms),
        phoneSetAtMs: numOrNull(r.phone_set_at_ms),
      }
    : null;
}
