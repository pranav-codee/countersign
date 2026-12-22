import type { AsyncEvent } from '@forge/events';
import { queueBaselineIfNeeded } from './directory';
import { resumeStaleBackfill, startBackfill } from './events';
import { getBackfillState, getPolicy } from './kvs/store';
import { migrationsQueue } from './queues';
import { describeError } from './sql/db';
import { readLedgerHead, writeLedger } from './sql/ledger';
import { migrations } from './sql/migrations';
import { voidTruncatedApprovals } from './sql/records';

// Schema migrations run from an async consumer (15-minute limit) rather than in the trigger.
// Two producers push to the queue:
// - the installed/upgraded lifecycle trigger. avi:forge:upgraded:app fires only on a major
//   version, so on its own a migration shipped in a minor deploy would never run;
// - an hourly scheduled trigger that covers minor and patch deploys and retries failures.
// migrationRunner skips operations that have already run, so extra runs are cheap.
// The admin page's "Run upgrade now" pushes the same job (D22).

// Forge SQL takes 25 schema requests a minute and a fresh install needs more, so the window covers
// three such minutes (audit C38). The consumer may run for 15.
const RETRY_WINDOW_MS = 3 * 60_000;
const RETRY_DELAY_MS = 10_000;

export async function enqueueMigrations(): Promise<void> {
  const { jobId } = await migrationsQueue.push({ body: { reason: 'lifecycle' } });
  console.log(`Migrations queued, job ${jobId}`);
}

/**
 * D54: voids the approvals Forge SQL truncated to 'awaiting_approve' before v007. Ordinary SQL,
 * not a migration, so a failure never leaves a migration pending: it is logged and the next
 * migration run (hourly, or Run upgrade now) tries again. Never throws.
 */
export async function repairFactorStatuses(): Promise<void> {
  try {
    const rows = await voidTruncatedApprovals();
    console.log(`Factor status repair rows=${rows}`);
  } catch (error) {
    console.warn(`Factor status repair failed: ${describeError(error)}`);
  }
}

/**
 * D85 (audit C34): the first entry of every new ledger, so an auditor can see when this
 * installation began. Reinstalling the app starts a new, empty ledger. Ledgers that already have
 * entries are left alone. A failure is logged; the next migration run tries again.
 */
async function recordLedgerStart(): Promise<void> {
  try {
    if ((await readLedgerHead()) !== null) return;
    await writeLedger({
      eventId: 'ledger.started',
      checkId: null,
      issueId: null,
      eventType: 'ledger.started',
      actorAccountId: null,
      data: {},
    });
  } catch (error) {
    console.warn(`Ledger start not recorded: ${describeError(error)}`);
  }
}

/**
 * After the schema is current: mark where a new ledger begins, queue the directory baseline until it has run once (D40), then
 * start the install backfill once, or resume a stalled one.
 */
async function afterMigrations(): Promise<void> {
  await recordLedgerStart();
  try {
    await queueBaselineIfNeeded();
  } catch (error) {
    console.warn(`Directory baseline not queued: ${describeError(error)}`);
  }
  const policy = await getPolicy();
  if (Object.keys(policy.mappings).length === 0) return;
  const state = await getBackfillState();
  if (!state) {
    await startBackfill(policy, 'install', [], []);
    return;
  }
  await resumeStaleBackfill();
}

export async function runMigrations(event: AsyncEvent): Promise<void> {
  const deadline = Date.now() + RETRY_WINDOW_MS;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const applied = await migrations.run();
      const all = await migrations.list();
      console.log(
        `Migrations applied: ${applied.length > 0 ? applied.join(', ') : 'none new'}; ` +
          `recorded: ${all.map((m) => m.name).join(', ')} (job ${event.jobId})`,
      );
      await repairFactorStatuses();
      try {
        await afterMigrations();
      } catch (error) {
        console.warn(`Backfill check after migrations failed: ${describeError(error)}`);
      }
      return;
    } catch (error) {
      lastError = error;
      console.warn(`Migration attempt failed, retrying: ${describeError(error)}`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
  // Throwing hands the event back to the async events API, which retries it later.
  throw lastError instanceof Error ? lastError : new Error(describeError(lastError));
}
