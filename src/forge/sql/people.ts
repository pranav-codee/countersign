// People references (D39). One random ref per account, created on first use. Two writers that
// create the same account's ref at once both end up with the row that won the unique key.
import { randomUUID } from 'crypto';
import { exec, query } from './db';

async function findRef(accountId: string): Promise<string | null> {
  const rows = await query<{ ref: string }>(
    'SELECT ref FROM people_refs WHERE account_id = ?',
    accountId,
  );
  return rows[0]?.ref ?? null;
}

/** The account's ref, created if it has none. Throws when the table doesn't exist yet. */
export async function refForAccount(accountId: string): Promise<string> {
  const existing = await findRef(accountId);
  if (existing) return existing;
  await exec(
    'INSERT IGNORE INTO people_refs (ref, account_id, created_at_ms) VALUES (?, ?, ?)',
    randomUUID(),
    accountId,
    Date.now(),
  );
  const ref = await findRef(accountId);
  if (!ref) throw new Error('People reference insert did not persist');
  return ref;
}

/** ref to account id; an erased ref maps to null, an unknown ref is absent. */
export async function accountsForRefs(
  refs: readonly string[],
): Promise<Map<string, string | null>> {
  const unique = [...new Set(refs)];
  const out = new Map<string, string | null>();
  if (unique.length === 0) return out;
  const placeholders = unique.map(() => '?').join(', ');
  const rows = await query<{ ref: string; account_id: string | null }>(
    `SELECT ref, account_id FROM people_refs WHERE ref IN (${placeholders})`,
    ...unique,
  );
  for (const r of rows) out.set(r.ref, r.account_id);
  return out;
}
