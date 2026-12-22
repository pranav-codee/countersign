// Personal-data reporting (D71) and closed-account erasure (D72) in Forge SQL. Every read is a
// keyset page over an index; every erasure statement is idempotent, so a crash part way is
// finished by running the whole erasure again.
import { emptyErasure, type ErasureCounts, type SourceId } from '../../core/privacy';
import { exec, num, query } from './db';

interface Source {
  /** For the logs only. */
  name: string;
  table: string;
  column: string;
  /** When the id was stored there; the oldest wins (the guide's updatedAt). */
  created: string;
}

/**
 * Every column that holds an account id, each read through an index. factors.subject_account_id
 * always equals its check's subject (a check's subject never changes), so checks covers it. The
 * ledger holds people refs, not account ids (D39); refs are in people_refs.
 */
export const PRIVACY_SOURCES: readonly Source[] = [
  { name: 'people_refs', table: 'people_refs', column: 'account_id', created: 'created_at_ms' },
  { name: 'directory', table: 'directory', column: 'account_id', created: 'created_at_ms' },
  {
    name: 'managers',
    table: 'directory',
    column: 'manager_account_id',
    created: 'created_at_ms',
  },
  { name: 'subjects', table: 'checks', column: 'subject_account_id', created: 'created_at_ms' },
  { name: 'approvers', table: 'factors', column: 'approver_account_id', created: 'created_at_ms' },
  { name: 'senders', table: 'factors', column: 'sent_by_account_id', created: 'created_at_ms' },
  // D86: the person an override was for, who asked, and who decided.
  {
    name: 'override_subjects',
    table: 'overrides',
    column: 'subject_account_id',
    created: 'asked_at_ms',
  },
  {
    name: 'override_askers',
    table: 'overrides',
    column: 'asked_by_account_id',
    created: 'asked_at_ms',
  },
  {
    name: 'override_approvers',
    table: 'overrides',
    column: 'decided_by_account_id',
    created: 'asked_at_ms',
  },
];

/** One source's next distinct ids after the cursor, ascending, with the oldest time each. */
export async function readSourcePage(
  source: Source,
  cursor: string | null,
  limit: number,
): Promise<SourceId[]> {
  const rows = await query<{ account_id: string; created: unknown }>(
    `SELECT ${source.column} AS account_id, MIN(${source.created}) AS created
     FROM ${source.table}
     WHERE ${source.column} > ?
     GROUP BY ${source.column}
     ORDER BY ${source.column}
     LIMIT ${Math.floor(limit)}`,
    cursor ?? '',
  );
  return rows.map((r) => ({ accountId: String(r.account_id), createdAtMs: num(r.created) }));
}

/** When each id last answered "updated" (privacy_refreshed), for the ones asked about. */
export async function readRefreshed(ids: readonly string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await query<{ account_id: string; refreshed_at_ms: unknown }>(
    `SELECT account_id, refreshed_at_ms FROM privacy_refreshed
     WHERE account_id IN (${ids.map(() => '?').join(', ')})`,
    ...ids,
  );
  return new Map(rows.map((r) => [String(r.account_id), num(r.refreshed_at_ms)] as const));
}

/**
 * "updated": Countersign keeps no profile data to fetch again, so it records when it was told,
 * and the next cycle reports from then. Delete then insert (two statements, no upsert needed):
 * if the insert is lost, the next report uses the older time, which is harmless.
 */
export async function recordRefreshed(ids: readonly string[], nowMs: number): Promise<void> {
  if (ids.length === 0) return;
  const placeholders = ids.map(() => '?').join(', ');
  await exec(`DELETE FROM privacy_refreshed WHERE account_id IN (${placeholders})`, ...ids);
  await exec(
    `INSERT IGNORE INTO privacy_refreshed (account_id, refreshed_at_ms)
     VALUES ${ids.map(() => '(?, ?)').join(', ')}`,
    ...ids.flatMap((id) => [id, nowMs]),
  );
}

/**
 * D72: removes or unlinks everything Countersign stores about a closed account, and never edits
 * the ledger. Order matters for a crash part way: the statements that find rows through the
 * check's subject run before the subject is nulled, so running it again finishes the job.
 */
export async function eraseAccount(accountId: string, nowMs: number): Promise<ErasureCounts> {
  const counts = emptyErasure();
  counts.accounts = 1;
  counts.callerNumbers = await exec(
    `DELETE FROM caller_numbers
     WHERE check_id IN (SELECT id FROM checks WHERE subject_account_id = ?)`,
    accountId,
  );
  counts.factorReferences += await exec(
    `UPDATE factors SET subject_account_id = NULL
     WHERE check_id IN (SELECT id FROM checks WHERE subject_account_id = ?)
       AND subject_account_id = ?`,
    accountId,
    accountId,
  );
  // A waiting approval sent to this person can no longer be answered (answerManagerApproval needs
  // the approver on the row); reconcile expires it with its own entry.
  counts.factorReferences += await exec(
    'UPDATE factors SET approver_account_id = NULL WHERE approver_account_id = ?',
    accountId,
  );
  counts.factorReferences += await exec(
    'UPDATE factors SET sent_by_account_id = NULL WHERE sent_by_account_id = ?',
    accountId,
  );
  // D86: an override bound to a closed account can't match at the gate any more (null never does).
  for (const column of ['subject_account_id', 'asked_by_account_id', 'decided_by_account_id']) {
    counts.overrideReferences += await exec(
      `UPDATE overrides SET ${column} = NULL WHERE ${column} = ?`,
      accountId,
    );
  }
  // "No recorded requester": nothing re-derives a subject, so an open check stays blocked.
  counts.checkSubjects = await exec(
    'UPDATE checks SET subject_account_id = NULL WHERE subject_account_id = ?',
    accountId,
  );
  // "No manager on file": no manager approval is offered for these people (D35).
  counts.managerLinks = await exec(
    'UPDATE directory SET manager_account_id = NULL, updated_at_ms = ? WHERE manager_account_id = ?',
    nowMs,
    accountId,
  );
  counts.directoryRows = await exec('DELETE FROM directory WHERE account_id = ?', accountId);
  // The ledger keeps "ref:<uuid>"; with no account behind it, it reads "Erased person" (D39).
  counts.peopleRefs = await exec(
    'UPDATE people_refs SET account_id = NULL, erased_at_ms = ? WHERE account_id = ?',
    nowMs,
    accountId,
  );
  await exec('DELETE FROM privacy_refreshed WHERE account_id = ?', accountId);
  return counts;
}

// ---------- development only (P13) ----------

/** Atlassian's published closed test account (user privacy guide, "Testing"). Not a person. */
export const CLOSED_TEST_ACCOUNT = '5be24ba3f91c106033269289';

/**
 * P13: a directory row for the closed test account (source 'test', no number stored, a fictional
 * 555-01xx shown masked). Its people ref comes from the seed's own ledger entry (storedActor), so
 * the erasure has a ledger row to turn into "Erased person".
 */
export async function seedClosedTestAccount(nowMs: number): Promise<void> {
  await exec(
    `INSERT IGNORE INTO directory
       (account_id, manager_account_id, phone_enc, phone_masked, phone_hash, privileged, source,
        created_at_ms, updated_at_ms)
     VALUES (?, NULL, NULL, ?, NULL, FALSE, 'test', ?, ?)`,
    CLOSED_TEST_ACCOUNT,
    '•••-0199',
    nowMs,
    nowMs,
  );
}

/** What the seed left: whether the directory row and the ref are still there. */
export async function closedTestAccountState(): Promise<{ directory: boolean; ref: boolean }> {
  const [dir, ref] = await Promise.all([
    query<{ n: unknown }>('SELECT 1 AS n FROM directory WHERE account_id = ?', CLOSED_TEST_ACCOUNT),
    query<{ n: unknown }>(
      'SELECT 1 AS n FROM people_refs WHERE account_id = ?',
      CLOSED_TEST_ACCOUNT,
    ),
  ]);
  return { directory: dir.length > 0, ref: ref.length > 0 };
}

/** P13's Remove: deletes the seeded row; the ref is unlinked, as an erasure would. */
export async function removeClosedTestAccount(nowMs: number): Promise<void> {
  await exec("DELETE FROM directory WHERE account_id = ? AND source = 'test'", CLOSED_TEST_ACCOUNT);
  await exec(
    'UPDATE people_refs SET account_id = NULL, erased_at_ms = ? WHERE account_id = ?',
    nowMs,
    CLOSED_TEST_ACCOUNT,
  );
}
