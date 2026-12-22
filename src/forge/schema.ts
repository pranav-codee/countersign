// The database upgrade window (step 4 review, fix 2). Between a deploy that adds a migration
// and the run that applies it (Run upgrade now, the install or upgrade trigger, or the hourly
// fallback), statements that name the new tables or columns fail. Screens then say "Database
// upgrade pending" instead of showing a raw SQL error. The gate doesn't use this: it fails
// closed on its own, with no extra read (validators.ts).
import { describeError, isSchemaError } from './sql/db';
import { EXPECTED_MIGRATIONS, migrations } from './sql/migrations';

/** Migrations this build expects that the runner hasn't recorded; null if it can't be read. */
export async function pendingMigrations(): Promise<string[] | null> {
  try {
    const applied = new Set((await migrations.list()).map((m) => m.name));
    return EXPECTED_MIGRATIONS.filter((name) => !applied.has(name));
  } catch (error) {
    console.warn(`Migration list unreadable: ${describeError(error)}`);
    return null;
  }
}

/**
 * True when this build's migration `name` hasn't run yet, or the runner can't be read (as before
 * the first run on a fresh install). For a change no SQL error reveals, such as a column that is
 * too narrow (D54): the caller refuses up front instead of waiting for a schema error.
 */
export async function isMigrationPending(name: string): Promise<boolean> {
  const pending = await pendingMigrations();
  return pending === null || pending.includes(name);
}

/**
 * True when `error` comes from a schema the upgrade hasn't finished: a missing table or column,
 * and the runner still has a migration to apply (or can't be read, as before the first run on a
 * fresh install). A missing column with every migration applied is a bug, not an upgrade, so it
 * returns false and the error surfaces as one. Costs a read only after a schema error.
 */
export async function isUpgradePending(error: unknown): Promise<boolean> {
  if (!isSchemaError(error)) return false;
  const pending = await pendingMigrations();
  return pending === null || pending.length > 0;
}
