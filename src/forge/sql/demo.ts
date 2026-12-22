// Step 12's demo checks (D68): marked demo only for issue ids the setup itself created (kept in
// KVS), never from anything on the issue; and removed with every row that belongs to them.
import { exec, isMissingTable, query } from './db';

/** Marks the check of an issue the setup created. Whichever runs first, this or assess. */
export async function markCheckDemo(issueId: string): Promise<boolean> {
  return (await exec('UPDATE checks SET demo = TRUE WHERE issue_id = ?', issueId)) > 0;
}

export interface DemoCheckRefs {
  checkIds: string[];
  /** The issue of each check, in the same order as checkIds. */
  issueIds: string[];
  confirmationKeys: string[];
  /** Confirmation request keys by check id, so removal deletes only those of deleted requests. */
  confirmationsByCheck?: Record<string, string[]>;
}

/** The demo checks and their confirmation requests, before removal. */
export async function listDemoChecks(): Promise<DemoCheckRefs> {
  const checks = await query<{ id: string; issue_id: string }>(
    'SELECT id, issue_id FROM checks WHERE demo = TRUE',
  );
  const ids = checks.map((c) => String(c.id));
  if (ids.length === 0) {
    return { checkIds: [], issueIds: [], confirmationKeys: [], confirmationsByCheck: {} };
  }
  const confirmations = await query<{ check_id: string; confirmation_issue_key: string | null }>(
    `SELECT check_id, confirmation_issue_key FROM factors
     WHERE check_id IN (${ids.map(() => '?').join(', ')}) AND confirmation_issue_key IS NOT NULL`,
    ...ids,
  );
  const byCheck: Record<string, string[]> = {};
  for (const c of confirmations) {
    (byCheck[String(c.check_id)] ??= []).push(String(c.confirmation_issue_key));
  }
  return {
    checkIds: ids,
    issueIds: checks.map((c) => String(c.issue_id)),
    confirmationKeys: confirmations.map((c) => String(c.confirmation_issue_key)),
    confirmationsByCheck: byCheck,
  };
}

/**
 * Deletes the demo checks' rows: signals, factors, caller numbers, cues, overrides,
 * classifications, then the checks. Only rows of checks marked demo (M). Ledger rows stay: the ledger is append-only.
 */
export async function deleteDemoChecks(refs: DemoCheckRefs): Promise<number> {
  if (refs.checkIds.length === 0) return 0;
  const inChecks = `IN (${refs.checkIds.map(() => '?').join(', ')})`;
  const demoOnly = `SELECT id FROM checks WHERE demo = TRUE AND id ${inChecks}`;
  for (const table of ['signals', 'factors', 'caller_numbers', 'check_cues']) {
    await exec(`DELETE FROM ${table} WHERE check_id IN (${demoOnly})`, ...refs.checkIds);
  }
  try {
    await exec(`DELETE FROM overrides WHERE check_id IN (${demoOnly})`, ...refs.checkIds);
  } catch (error) {
    // Before v012 has run there is no such table, and so nothing to remove.
    if (!isMissingTable(error)) throw error;
  }
  if (refs.issueIds.length > 0) {
    await exec(
      `DELETE FROM classifications WHERE issue_id IN (SELECT issue_id FROM checks WHERE demo = TRUE AND id ${inChecks})`,
      ...refs.checkIds,
    );
  }
  return exec(`DELETE FROM checks WHERE demo = TRUE AND id ${inChecks}`, ...refs.checkIds);
}
