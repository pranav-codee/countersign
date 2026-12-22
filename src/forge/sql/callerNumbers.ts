// Step 6 (v008, D56): the numbers callers gave, as keyed hashes only. Nothing here ever sees a
// number in clear: the caller passes hashPhone's output.
import { exec, num, query } from './db';

export interface CallerNumberRow {
  id: string;
  checkId: string;
  numberHash: string;
  recordedByRef: string | null;
  createdAtMs: number;
}

export async function insertCallerNumber(row: CallerNumberRow): Promise<void> {
  await exec(
    `INSERT INTO caller_numbers (id, check_id, number_hash, recorded_by_ref, created_at_ms)
     VALUES (?, ?, ?, ?, ?)`,
    row.id,
    row.checkId,
    row.numberHash,
    row.recordedByRef,
    row.createdAtMs,
  );
}

/** How many numbers are recorded on this check (the response's "number remembered"). */
export async function countCallerNumbers(checkId: string): Promise<number> {
  const rows = await query<{ n: unknown }>(
    'SELECT COUNT(*) AS n FROM caller_numbers WHERE check_id = ?',
    checkId,
  );
  return num(rows[0]?.n ?? 0);
}

export async function hasCallerNumber(checkId: string, numberHash: string): Promise<boolean> {
  const rows = await query<{ n: unknown }>(
    'SELECT COUNT(*) AS n FROM caller_numbers WHERE check_id = ? AND number_hash = ?',
    checkId,
    numberHash,
  );
  return num(rows[0]?.n ?? 0) > 0;
}

/**
 * Other checks, denied, that recorded this number: "used in a reported impersonation". This
 * check's own rows never count, and neither do checks that aren't denied.
 */
export async function countDeniedElsewhere(numberHash: string, checkId: string): Promise<number> {
  const rows = await query<{ n: unknown }>(
    `SELECT COUNT(DISTINCT cn.check_id) AS n FROM caller_numbers cn
     JOIN checks ck ON ck.id = cn.check_id
     WHERE cn.number_hash = ? AND cn.check_id <> ? AND ck.status = 'denied'`,
    numberHash,
    checkId,
  );
  return num(rows[0]?.n ?? 0);
}
