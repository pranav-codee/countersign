// Forge KVS: the policy, small caches, the backfill's progress and the ledger's head anchor.
import { kvs } from '@forge/kvs';
import type { ChainHead } from '../../core/ledger';
import { normalisePolicy, type Policy } from '../../core/policy';
import type { SweepPart, SweepPartRun } from '../../core/sweepParts';

const POLICY_KEY = 'policy';
const LEDGER_HEAD_KEY = 'ledger:head';
const VERIFY_PROGRESS_KEY = 'ledger:verify-progress';
const APP_ACCOUNT_KEY = 'cache:app-account-id';
const TYPE_FIELD_KEY = 'cache:request-type-field-id';
const BACKFILL_KEY = 'backfill:state';

/** The stored policy, or the default (monitor mode, nothing mapped) on a fresh install. */
export async function getPolicy(): Promise<Policy> {
  return normalisePolicy(await kvs.get<unknown>(POLICY_KEY));
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

/**
 * Writes a key only if it does not exist yet (kvs-api page, keyPolicy FAIL_IF_EXISTS). Returns
 * false when the key was already there. The error for an existing key is not documented, so
 * any failure is checked by reading the key back: present means "already there", absent means
 * a real error, which is rethrown.
 */
export async function setIfAbsent<T>(key: string, value: T, ttlDays?: number): Promise<boolean> {
  try {
    await kvs.set(key, value, {
      keyPolicy: 'FAIL_IF_EXISTS',
      ...(ttlDays ? { ttl: { value: ttlDays, unit: 'DAYS' as const } } : {}),
    });
    return true;
  } catch (error) {
    if ((await kvs.get(key)) !== undefined) return false;
    throw error;
  }
}

/** The change couldn't be written to the ledger, so it wasn't made (audit C16). */
export class NotRecordedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotRecordedError';
  }
}

const STALE_CLAIM_MS = 60_000;

/**
 * Saves a new policy (finding 16). The version is claimed once under its own key, so two admins
 * saving at the same time cannot both claim it; then the live key is updated. A claim left by a
 * save that died before updating the live key is skipped once it is a minute old. Returns the
 * saved policy with its final version.
 *
 * `record` writes the ledger entry. It runs after the claim and before the live key, so a change
 * is never live without its entry (audit C16). If it fails, the old settings stay in force. The
 * claim stays too, because the entry may have been written before the failure and its id carries
 * the version: the next save, a minute later, uses the version after it.
 */
export async function putPolicy(
  draft: Policy,
  current: Policy,
  record: (next: Policy) => Promise<void>,
): Promise<Policy> {
  let version = current.version + 1;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const next: Policy = { ...draft, version };
    if (await setIfAbsent(`policy:v${version}`, next)) {
      try {
        await record(next);
      } catch (error) {
        console.error(
          `Policy change not recorded version=${version}: ${error instanceof Error ? error.name : 'error'}`,
        );
        throw new NotRecordedError(
          "The settings weren't saved, because the change couldn't be written to the ledger. Wait a minute, then save again.",
        );
      }
      await kvs.set(POLICY_KEY, next);
      return next;
    }
    const claim = await kvs.get<Policy>(`policy:v${version}`);
    const live = normalisePolicy(await kvs.get<unknown>(POLICY_KEY));
    const stale =
      live.version < version &&
      typeof claim?.updatedAtMs === 'number' &&
      Date.now() - claim.updatedAtMs > STALE_CLAIM_MS;
    if (!stale) {
      throw new ConflictError(
        'Someone else saved the settings at the same time. Reload the page and try again.',
      );
    }
    version += 1;
  }
  throw new ConflictError('The settings could not be saved. Reload the page and try again.');
}

export async function getCachedAppAccountId(): Promise<string | null> {
  return (await kvs.get<string>(APP_ACCOUNT_KEY)) ?? null;
}

export async function setCachedAppAccountId(id: string): Promise<void> {
  await kvs.set(APP_ACCOUNT_KEY, id);
}

export async function getCachedTypeFieldId(): Promise<string | null> {
  return (await kvs.get<string>(TYPE_FIELD_KEY)) ?? null;
}

export async function setCachedTypeFieldId(id: string): Promise<void> {
  await kvs.set(TYPE_FIELD_KEY, id);
}

// ---------- the ledger's head anchor (D28) ----------

export async function putLedgerHead(head: ChainHead): Promise<void> {
  await kvs.set(LEDGER_HEAD_KEY, head);
}

export async function getLedgerHead(): Promise<ChainHead | null> {
  return (await kvs.get<ChainHead>(LEDGER_HEAD_KEY)) ?? null;
}

export interface VerifyProgress {
  last: ChainHead;
  checked: number;
  startedAtMs: number;
}

export async function getVerifyProgress(): Promise<VerifyProgress | null> {
  return (await kvs.get<VerifyProgress>(VERIFY_PROGRESS_KEY)) ?? null;
}

export async function putVerifyProgress(progress: VerifyProgress | null): Promise<void> {
  if (progress) await kvs.set(VERIFY_PROGRESS_KEY, progress);
  else await kvs.delete(VERIFY_PROGRESS_KEY);
}

export async function getKey<T>(key: string): Promise<T | null> {
  return (await kvs.get<T>(key)) ?? null;
}

export interface BackfillState {
  runId: string;
  reason: 'install' | 'mapping';
  /** Set by 1.1: pages are recorded once each under backfillPageKey (D30). */
  v?: 2;
  /** For mapping runs: the request types whose mapping changed. Empty means all mapped types. */
  typeIds: string[];
  projectIds: string[];
  nextPageToken: string | null;
  pages: number;
  classified: number;
  queued: number;
  done: boolean;
  startedAtMs: number;
  updatedAtMs: number;
  lastError: string | null;
}

export async function getBackfillState(): Promise<BackfillState | null> {
  return (await kvs.get<BackfillState>(BACKFILL_KEY)) ?? null;
}

export async function putBackfillState(state: BackfillState): Promise<void> {
  await kvs.set(BACKFILL_KEY, state);
}

// ---------- audit B, F5: where each paged sweep list stopped ----------

export type SweepListName = 'reconcile' | 'watched' | 'unchecked';

export interface StoredSweepCursor {
  atMs: number;
  id: string;
}

const sweepCursorKey = (name: SweepListName): string => `sweep:cursor:${name}`;

/** Null means start from the oldest row. A malformed value starts over too. */
export async function getSweepCursor(name: SweepListName): Promise<StoredSweepCursor | null> {
  const v = await kvs.get<unknown>(sweepCursorKey(name));
  if (typeof v !== 'object' || v === null) return null;
  const { atMs, id } = v as Record<string, unknown>;
  return typeof atMs === 'number' && Number.isFinite(atMs) && typeof id === 'string'
    ? { atMs, id }
    : null;
}

export async function putSweepCursor(
  name: SweepListName,
  cursor: StoredSweepCursor | null,
): Promise<void> {
  if (cursor) await kvs.set(sweepCursorKey(name), cursor);
  else await kvs.delete(sweepCursorKey(name));
}

// ---------- when each sweep part last ran, and when the gate was last seen (D83) ----------

export async function putSweepPart(name: SweepPart, run: SweepPartRun): Promise<void> {
  await kvs.set(`sweep:part:${name}`, run);
}

export async function getSweepPart(name: SweepPart): Promise<SweepPartRun | null> {
  const v = await kvs.get<unknown>(`sweep:part:${name}`);
  if (typeof v !== 'object' || v === null) return null;
  const { atMs, failed } = v as Record<string, unknown>;
  return typeof atMs === 'number' && Number.isFinite(atMs)
    ? { atMs, failed: failed === true }
    : null;
}

const gateSeenKey = (requestTypeId: string): string => `gate:seen:${requestTypeId}`;

export async function putGateSeen(requestTypeId: string, atMs: number): Promise<void> {
  await kvs.set(gateSeenKey(requestTypeId), atMs);
}

export async function getGateSeen(requestTypeId: string): Promise<number | null> {
  const v = await kvs.get<unknown>(gateSeenKey(requestTypeId));
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// ---------- campaign lockdown (D64) ----------

const LOCKDOWN_KEY = 'radar:lockdown';

export async function getLockdownState(): Promise<unknown> {
  return (await kvs.get<unknown>(LOCKDOWN_KEY)) ?? null;
}

export async function putLockdownState(state: unknown): Promise<void> {
  await kvs.set(LOCKDOWN_KEY, state);
}

export async function clearLockdownState(): Promise<void> {
  await kvs.delete(LOCKDOWN_KEY);
}

/** Starts a lockdown only if none is stored (two radar jobs can't both start one). */
export async function claimLockdownState(state: unknown): Promise<boolean> {
  return setIfAbsent(LOCKDOWN_KEY, state);
}
