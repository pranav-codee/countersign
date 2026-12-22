// KVS state for personal-data reporting (D71), erasure (D72) and retention (D73). Forge SQL has no
// transactions, so each multi-statement job writes what it is about to do first and clears it
// when done; the next sweep finishes anything left (the directory removal's pattern, finding 10).
import { kvs } from '@forge/kvs';
import { normaliseCycle, type PrivacyCycle } from '../../core/privacy';
import { setIfAbsent } from './store';

const CYCLE_KEY = 'privacy:cycle';
const ERASING_KEY = 'privacy:erasing';
const RETENTION_PENDING_KEY = 'retention:pending';
const RETENTION_DAY_TTL_DAYS = 2;

export async function getPrivacyCycle(): Promise<PrivacyCycle> {
  return normaliseCycle(await kvs.get<unknown>(CYCLE_KEY));
}

export async function putPrivacyCycle(cycle: PrivacyCycle): Promise<void> {
  await kvs.set(CYCLE_KEY, cycle);
}

/** Closed accounts whose erasure has started but not been confirmed finished. */
export async function getErasing(): Promise<string[]> {
  const raw = await kvs.get<unknown>(ERASING_KEY);
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];
}

export async function putErasing(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) await kvs.delete(ERASING_KEY);
  else await kvs.set(ERASING_KEY, [...ids]);
}

export interface PendingPurge {
  checks: { id: string; issueId: string }[];
  cutoffMs: number;
  days: number;
}

export async function getPendingPurge(): Promise<PendingPurge | null> {
  const raw = await kvs.get<unknown>(RETENTION_PENDING_KEY);
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const checks = Array.isArray(r.checks)
    ? r.checks.filter(
        (c): c is { id: string; issueId: string } =>
          typeof c === 'object' &&
          c !== null &&
          typeof (c as { id?: unknown }).id === 'string' &&
          typeof (c as { issueId?: unknown }).issueId === 'string',
      )
    : [];
  if (checks.length === 0 || typeof r.cutoffMs !== 'number' || typeof r.days !== 'number') {
    return null;
  }
  return { checks, cutoffMs: r.cutoffMs, days: r.days };
}

export async function putPendingPurge(pending: PendingPurge | null): Promise<void> {
  if (pending) await kvs.set(RETENTION_PENDING_KEY, pending);
  else await kvs.delete(RETENTION_PENDING_KEY);
}

const retentionDayKey = (day: string) => `sweep:retention:${day}`;

/** True once today's purge found nothing left (D67 amended: each daily job has its own mark). */
export async function retentionDoneFor(day: string): Promise<boolean> {
  return (await kvs.get<unknown>(retentionDayKey(day))) !== undefined;
}

export async function markRetentionDone(day: string, nowMs: number): Promise<void> {
  await setIfAbsent(retentionDayKey(day), { doneAtMs: nowMs }, RETENTION_DAY_TTL_DAYS);
}
