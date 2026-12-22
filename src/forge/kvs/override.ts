// KVS records for an override (D86). The reason waits here for the approver, because anyone who can
// edit comments could change the one on the request; it goes once the override is decided or ends,
// and the one-day limit is cleanup. The security request's key is the shared record in
// kvs/impersonation.ts, under the override's own ref.
import { kvs } from '@forge/kvs';
import { overrideRef } from '../../core/override';
import { deleteImpersonationKeys } from './impersonation';

const REASON_TTL_DAYS = 1;
const reasonKey = (overrideId: string) => `override-reason:${overrideId}`;

export async function putOverrideReason(overrideId: string, reason: string): Promise<void> {
  await kvs.set(
    reasonKey(overrideId),
    { reason },
    { ttl: { value: REASON_TTL_DAYS, unit: 'DAYS' } },
  );
}

export async function getOverrideReason(overrideId: string): Promise<string | null> {
  const v = await kvs.get<unknown>(reasonKey(overrideId));
  const reason = (v as { reason?: unknown } | null | undefined)?.reason;
  return typeof reason === 'string' ? reason : null;
}

export async function deleteOverrideReason(overrideId: string): Promise<void> {
  await kvs.delete(reasonKey(overrideId));
}

/** D73: a purged check's override leaves nothing behind. */
export async function deleteOverrideKeys(overrideId: string): Promise<void> {
  await Promise.all([
    deleteOverrideReason(overrideId),
    deleteImpersonationKeys(overrideRef(overrideId)),
  ]);
}
