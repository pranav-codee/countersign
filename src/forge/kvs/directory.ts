// KVS records for the directory import on a queue and the baseline (D40, step 4).
// - The lock: one import (or the baseline) at a time. Written with FAIL_IF_EXISTS, so two admins
//   clicking at once can't both take it (kvs-api-secret page, keyPolicy).
// - The progress record: counts only, read by the admin page.
// - The job: the rows to write, stored with setSecret (encrypted at rest) in pieces of 100 rows,
//   because an encrypted value is limited to 128 KiB. It holds account ids, ciphertext, masks,
//   hashes and flags; never an email or a clear number.
import { kvs } from '@forge/kvs';
import type { DirectoryChange } from '../../core/directory';
import type { ImportCounts, ImportProgress } from '../../core/directoryText';
import type { JsonObject } from '../../core/ledger';
import { setIfAbsent } from './store';

const LOCK_KEY = 'directory:import:running';
const PROGRESS_KEY = 'directory:import';
const BASELINE_KEY = 'directory:baseline';
const BASELINE_PROGRESS_KEY = 'directory:baseline:progress';
const INITIAL_IMPORT_KEY = 'directory:initialImport';
const PENDING_REMOVAL_KEY = 'directory:pending-removal';

/** A lock outlives a stuck import by at most a day; the hourly sweep resumes it long before. */
const LOCK_TTL_DAYS = 1;

export const JOB_PIECE_ROWS = 100;

export interface ImportLock {
  /** The import's id, or "baseline". */
  owner: string;
  takenAtMs: number;
}

export async function takeImportLock(owner: string, nowMs: number): Promise<boolean> {
  return setIfAbsent<ImportLock>(LOCK_KEY, { owner, takenAtMs: nowMs }, LOCK_TTL_DAYS);
}

export async function getImportLock(): Promise<ImportLock | null> {
  return (await kvs.get<ImportLock>(LOCK_KEY)) ?? null;
}

/** Releases the lock only if this import (or the baseline) holds it. */
export async function releaseImportLock(owner: string): Promise<void> {
  const lock = await getImportLock();
  if (lock?.owner === owner) await kvs.delete(LOCK_KEY);
}

/**
 * Audit finding 10: a removal about to happen, written before the row is deleted, so a removal
 * whose ledger entry wasn't written is completed later under the same entry id. Removals hold
 * the import lock, so there is at most one. It names the person by account id only, as the
 * directory table itself does, and carries the ledger data already reduced to refs and masks.
 */
export interface PendingRemoval {
  intentId: string;
  accountId: string;
  actorAccountId: string | null;
  data: JsonObject;
  atMs: number;
}

export async function getPendingRemoval(): Promise<PendingRemoval | null> {
  return (await kvs.get<PendingRemoval>(PENDING_REMOVAL_KEY)) ?? null;
}

export async function putPendingRemoval(p: PendingRemoval): Promise<void> {
  await kvs.set(PENDING_REMOVAL_KEY, p);
}

/** Clears the record only if it is still this removal's. */
export async function clearPendingRemoval(intentId: string): Promise<void> {
  const current = await getPendingRemoval();
  if (current?.intentId === intentId) await kvs.delete(PENDING_REMOVAL_KEY);
}

export async function getImportProgress(): Promise<ImportProgress | null> {
  return (await kvs.get<ImportProgress>(PROGRESS_KEY)) ?? null;
}

export async function putImportProgress(p: ImportProgress): Promise<void> {
  await kvs.set(PROGRESS_KEY, p);
}

/** One row of an import job: everything the consumer writes, worked out by the resolver. */
export interface JobRow {
  accountId: string;
  managerAccountId: string | null;
  phoneEnc: string | null;
  phoneMasked: string | null;
  phoneHash: string | null;
  privileged: boolean;
  managerSetAtMs: number | null;
  phoneSetAtMs: number | null;
  changes: DirectoryChange[];
}

export interface JobMeta {
  importId: string;
  actorAccountId: string | null;
  createdAtMs: number;
  /** The first import after install, with no baseline rows: D41 and D42 exempt it. */
  initial: boolean;
  pieces: number;
  total: number;
  counts: ImportCounts;
}

const metaKey = (importId: string) => `directory:import:job:${importId}:meta`;
const pieceKey = (importId: string, n: number) => `directory:import:job:${importId}:${n}`;

export async function putJob(meta: JobMeta, rows: readonly JobRow[]): Promise<void> {
  for (let n = 0; n < meta.pieces; n += 1) {
    const piece = rows.slice(n * JOB_PIECE_ROWS, (n + 1) * JOB_PIECE_ROWS);
    await kvs.setSecret(pieceKey(meta.importId, n), { rows: piece });
  }
  // The meta is written last: a job without it is never run.
  await kvs.setSecret(metaKey(meta.importId), meta);
}

export async function getJobMeta(importId: string): Promise<JobMeta | null> {
  return (await kvs.getSecret<JobMeta>(metaKey(importId))) ?? null;
}

export async function getJobPiece(importId: string, n: number): Promise<JobRow[] | null> {
  const piece = await kvs.getSecret<{ rows: JobRow[] }>(pieceKey(importId, n));
  return piece?.rows ?? null;
}

export async function deleteJob(importId: string, pieces: number): Promise<void> {
  await kvs.deleteSecret(metaKey(importId));
  for (let n = 0; n < pieces; n += 1) await kvs.deleteSecret(pieceKey(importId, n));
}

// ---------- the baseline (D40) and the initial-import marker (D41, D42) ----------

export interface BaselineDone {
  doneAtMs: number;
  rows: number;
}

export async function getBaseline(): Promise<BaselineDone | null> {
  return (await kvs.get<BaselineDone>(BASELINE_KEY)) ?? null;
}

export async function putBaseline(b: BaselineDone): Promise<void> {
  await kvs.set(BASELINE_KEY, b);
}

export interface BaselineProgress {
  afterAccountId: string;
  rows: number;
}

export async function getBaselineProgress(): Promise<BaselineProgress | null> {
  return (await kvs.get<BaselineProgress>(BASELINE_PROGRESS_KEY)) ?? null;
}

export async function putBaselineProgress(p: BaselineProgress | null): Promise<void> {
  if (p) await kvs.set(BASELINE_PROGRESS_KEY, p);
  else await kvs.delete(BASELINE_PROGRESS_KEY);
}

export async function hasInitialImport(): Promise<boolean> {
  return (await kvs.get(INITIAL_IMPORT_KEY)) !== undefined;
}

/** Set once: by the baseline when it found rows, or by the first import otherwise. */
export async function markInitialImport(source: string, nowMs: number): Promise<void> {
  await setIfAbsent(INITIAL_IMPORT_KEY, { source, atMs: nowMs });
}
