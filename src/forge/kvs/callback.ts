// Step 5: this agent's last reveal of the number on file on one check (decision 4). It holds a
// per-check tag of the number, never the number. Recording an outcome needs a reveal of the
// current number in the last hour; the hour is enforced in code from atMs, and the KVS TTL only
// cleans up (kvs-api page: expired values can still be read for up to 48 hours).
import { kvs } from '@forge/kvs';

export interface RevealRecord {
  numberTag: string;
  atMs: number;
}

const key = (checkId: string, accountId: string) => `callback-reveal:${checkId}:${accountId}`;

export async function setReveal(
  checkId: string,
  accountId: string,
  record: RevealRecord,
): Promise<void> {
  await kvs.set(key(checkId, accountId), record, { ttl: { value: 2, unit: 'HOURS' } });
}

export async function getReveal(checkId: string, accountId: string): Promise<RevealRecord | null> {
  const r = await kvs.get<RevealRecord>(key(checkId, accountId));
  return r && typeof r.numberTag === 'string' && typeof r.atMs === 'number' ? r : null;
}
