// Retention (D73). Pure rules for which finished checks the daily purge deletes. The SQL in
// src/forge/sql/retention.ts says the same thing; tests run both on the same boundary.
//
// Only finished checks go (verified, denied, withdrawn: locked isn't finished, D5), never demo
// checks (they have their own Remove), and only when both the creation and the last change are
// strictly before the cutoff. A check changed exactly at the cutoff is kept.
import type { CheckStatus } from './types';

export const DAY_MS = 86_400_000;

/** Checks purged per batch: one pending record, one ledger entry. */
export const RETENTION_BATCH = 50;

/** Batches per sweep, and the time they may take, inside the sweep's own budget. */
export const RETENTION_MAX_BATCHES = 20;
export const RETENTION_BUDGET_MS = 3 * 60_000;

export const PURGEABLE_STATUSES: readonly CheckStatus[] = ['verified', 'denied', 'withdrawn'];

export function retentionCutoff(nowMs: number, days: number): number {
  return nowMs - days * DAY_MS;
}

export interface RetentionFacts {
  status: string;
  demo: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export function isPurgeable(check: RetentionFacts, cutoffMs: number): boolean {
  return (
    (PURGEABLE_STATUSES as readonly string[]).includes(check.status) &&
    !check.demo &&
    check.createdAtMs < cutoffMs &&
    check.updatedAtMs < cutoffMs
  );
}

/** What one batch removed, for retention.purged (counts only, no personal data). */
export interface PurgeCounts {
  checks: number;
  signals: number;
  factors: number;
  callerNumbers: number;
  cues: number;
  overrides: number;
  /** Checks that changed after they were listed (reopened), so were left alone. */
  skipped: number;
}

export function emptyPurgeCounts(): PurgeCounts {
  return { checks: 0, signals: 0, factors: 0, callerNumbers: 0, cues: 0, overrides: 0, skipped: 0 };
}

export function addPurgeCounts(a: PurgeCounts, b: PurgeCounts): PurgeCounts {
  return {
    checks: a.checks + b.checks,
    signals: a.signals + b.signals,
    factors: a.factors + b.factors,
    callerNumbers: a.callerNumbers + b.callerNumbers,
    cues: a.cues + b.cues,
    overrides: a.overrides + b.overrides,
    skipped: a.skipped + b.skipped,
  };
}

/** A batch's ledger event id: the same batch resumed after a crash writes the same entry once. */
export function purgeEventId(cutoffMs: number, checkIds: readonly string[]): string {
  const first = checkIds[0] ?? '-';
  return `retention.purged:${cutoffMs}:${first}:${checkIds.length}`;
}

/** The preview the admin page shows before turning retention on or shortening it. */
export function retentionPreviewText(count: number, days: number, capped: boolean): string {
  const n = capped ? `More than ${count}` : `About ${count}`;
  const noun = count === 1 && !capped ? 'finished check is' : 'finished checks are';
  return (
    `${n} ${noun} older than ${days} days and will be purged over the next daily runs. ` +
    'The ledger keeps every entry.'
  );
}
