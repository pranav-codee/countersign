// KVS records for the impersonation response (step 6, D56).
// - The lease: one run per check at a time. Written with FAIL_IF_EXISTS; a lease older than
//   15 minutes is stale in code (KVS doesn't delete exactly at expiry; the 1-day TTL is cleanup).
// - The security key: written right after the create returns, before the ledger entry, so a
//   retry finds it even while Jira's search hasn't indexed the new issue yet.
// - The reason an agent gave: kept only until the internal note is written (never ledgered or
//   logged); the 7-day TTL is cleanup.
// - The cutover: denials ledgered before it never get a response (pre-step-6 test checks).
import { kvs } from '@forge/kvs';
import { setIfAbsent } from './store';

export const LEASE_STALE_MS = 15 * 60 * 1000;
const LEASE_TTL_DAYS = 1;
const REASON_TTL_DAYS = 7;
const CUTOVER_KEY = 'impersonation-cutover';

const leaseKey = (checkId: string) => `impersonation-lease:${checkId}`;
const securityKey = (checkId: string) => `impersonation-security:${checkId}`;
const reasonKey = (checkId: string) => `impersonation-reason:${checkId}`;

interface Lease {
  takenAtMs: number;
}

function leaseAt(value: unknown): number | null {
  const t = (value as Partial<Lease> | null | undefined)?.takenAtMs;
  return typeof t === 'number' && Number.isFinite(t) ? t : null;
}

/**
 * Takes the check's lease. A stale lease (older than 15 minutes, or unreadable) is removed and
 * taken again with FAIL_IF_EXISTS, so of two runs that both found it stale only one gets it.
 */
export async function takeLease(checkId: string, nowMs: number): Promise<boolean> {
  if (await setIfAbsent<Lease>(leaseKey(checkId), { takenAtMs: nowMs }, LEASE_TTL_DAYS)) {
    return true;
  }
  const at = leaseAt(await kvs.get<unknown>(leaseKey(checkId)));
  if (at !== null && nowMs - at <= LEASE_STALE_MS) return false;
  await kvs.delete(leaseKey(checkId));
  return setIfAbsent<Lease>(leaseKey(checkId), { takenAtMs: nowMs }, LEASE_TTL_DAYS);
}

/** Releases the lease only if it is still the one this run took. */
export async function releaseLease(checkId: string, takenAtMs: number): Promise<void> {
  if (leaseAt(await kvs.get<unknown>(leaseKey(checkId))) === takenAtMs) {
    await kvs.delete(leaseKey(checkId));
  }
}

export async function getSecurityKey(checkId: string): Promise<string | null> {
  const v = await kvs.get<unknown>(securityKey(checkId));
  const key = (v as { key?: unknown } | null | undefined)?.key;
  return typeof key === 'string' && key.length > 0 ? key : null;
}

export async function putSecurityKey(checkId: string, key: string): Promise<void> {
  await setIfAbsent(securityKey(checkId), { key });
}

/**
 * D73: a purged check's keys. The security-request key has no TTL; the lease and reason expire on
 * their own but go too, so nothing of the check stays behind.
 */
export async function deleteImpersonationKeys(checkId: string): Promise<void> {
  await Promise.all([
    kvs.delete(securityKey(checkId)),
    kvs.delete(leaseKey(checkId)),
    kvs.delete(reasonKey(checkId)),
  ]);
}

export async function putReportReason(checkId: string, reason: string): Promise<void> {
  await kvs.set(reasonKey(checkId), { reason }, { ttl: { value: REASON_TTL_DAYS, unit: 'DAYS' } });
}

export async function getReportReason(checkId: string): Promise<string | null> {
  const v = await kvs.get<unknown>(reasonKey(checkId));
  const reason = (v as { reason?: unknown } | null | undefined)?.reason;
  return typeof reason === 'string' ? reason : null;
}

export async function deleteReportReason(checkId: string): Promise<void> {
  await kvs.delete(reasonKey(checkId));
}

/**
 * How far before the first read the cutover is put. The first enqueue runs just after the first
 * denial's ledger entry, so without a margin that denial would fall before the cutover and the
 * sweep could never repair it. A test check denied in the last 15 minutes before the deploy may
 * get a response too: that only adds risk.
 */
export const CUTOVER_MARGIN_MS = 15 * 60 * 1000;

/** The cutover, set the first time it is read. */
export async function impersonationCutover(nowMs: number): Promise<number> {
  await setIfAbsent(CUTOVER_KEY, nowMs - CUTOVER_MARGIN_MS);
  const stored = await kvs.get<unknown>(CUTOVER_KEY);
  return typeof stored === 'number' && Number.isFinite(stored) ? stored : nowMs - CUTOVER_MARGIN_MS;
}
