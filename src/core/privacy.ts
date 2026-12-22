// Personal-data reporting (D71) and closed-account erasure (D72). Pure rules: which ids are
// reported, how a cycle walks every stored account id once, when the next cycle may start, and
// what an answer means. src/forge/privacy.ts runs them from the sweep's daily work.
//
// The user privacy guide: report at most 90 accounts per request, once per cycle (7 days unless a
// Cycle-Period header says otherwise; the Forge helper doesn't expose headers, so 7 days), with
// updatedAt the time the data was retrieved. "closed" means erase; "updated" means the copy is
// stale. Never report "unknown". The cycle is resumable: a keyset cursor over the sorted ids.

export const PRIVACY_BATCH = 90;
export const PRIVACY_MAX_CALLS = 20;
export const PRIVACY_BUDGET_MS = 3 * 60_000;
export const CYCLE_PERIOD_MS = 7 * 86_400_000;
/** After a 401 or 403 the scope's consent is missing; try again a day later. */
export const CONSENT_RETRY_MS = 86_400_000;
/** A 429 without a readable Retry-After waits this long. */
export const DEFAULT_RETRY_AFTER_MS = 60 * 60_000;
/**
 * When an id was stored, for ids KVS holds without a time (the demo people and seat): an early
 * date, so "updated" is never missed. 2020-01-01, the date P7 reported with.
 */
export const UNKNOWN_STORED_AT_MS = Date.UTC(2020, 0, 1);

const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;

/**
 * An id worth reporting: an Atlassian account id, not "unknown", not Countersign's own account,
 * and not a ledger ref (refs are ours, not Atlassian's).
 */
export function isReportableId(id: string, appAccountId: string | null): boolean {
  if (!ACCOUNT_ID.test(id)) return false;
  if (id === 'unknown') return false;
  if (id.startsWith('ref:')) return false;
  return id !== appAccountId;
}

/** One source's next ids after the cursor, ascending, with the oldest time each was stored. */
export interface SourceId {
  accountId: string;
  createdAtMs: number;
}

export interface MergedBatch {
  /** The ids to report this call, ascending, each once. */
  ids: SourceId[];
  /** Where the next call starts (the last id taken, reportable or not), or null if none. */
  cursor: string | null;
  /** Nothing is left after this batch: the cycle is finished once it is reported. */
  last: boolean;
  /** Ids taken but not reportable (moved past, never sent). */
  skipped: number;
}

/**
 * Merges every source's next ids after `cursor` into one batch of at most `limit`.
 *
 * Each SQL source returns at most `limit` distinct ids above the cursor in byte order (TiDB's
 * utf8mb4_bin, which for these ASCII ids is JavaScript's order). Taking the `limit` smallest of
 * the union is safe: a source that returned a full page holds `limit` ids at or below its last
 * one, so the union's `limit`-th smallest is never past it and nothing in between is skipped.
 * An id stored in several places is reported once, dated by its oldest time.
 */
export function mergeSources(
  sources: readonly (readonly SourceId[])[],
  cursor: string | null,
  limit: number,
  appAccountId: string | null,
): MergedBatch {
  const oldest = new Map<string, number>();
  let anyFull = false;
  for (const rows of sources) {
    if (rows.length >= limit) anyFull = true;
    for (const r of rows) {
      if (cursor !== null && !(r.accountId > cursor)) continue;
      const seen = oldest.get(r.accountId);
      if (seen === undefined || r.createdAtMs < seen) oldest.set(r.accountId, r.createdAtMs);
    }
  }
  const sorted = [...oldest.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const taken = sorted.slice(0, limit);
  const ids: SourceId[] = [];
  let skipped = 0;
  for (const accountId of taken) {
    if (isReportableId(accountId, appAccountId)) {
      ids.push({ accountId, createdAtMs: oldest.get(accountId) ?? 0 });
    } else {
      skipped += 1;
    }
  }
  return {
    ids,
    cursor: taken.length > 0 ? (taken[taken.length - 1] ?? null) : cursor,
    last: !anyFull && sorted.length <= limit,
    skipped,
  };
}

/** The ids a KVS source holds (demo people, the demo seat), as a sorted source page. */
export function kvsSource(
  ids: Iterable<string>,
  createdAtMs: number,
  cursor: string | null,
  limit: number,
): SourceId[] {
  return [...new Set(ids)]
    .filter((id) => cursor === null || id > cursor)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, limit)
    .map((accountId) => ({ accountId, createdAtMs }));
}

/**
 * updatedAt: when Countersign last refreshed its copy (an "updated" answer), otherwise when it
 * first stored the id (the oldest of its sources). Never in the future, never before 1970.
 */
export function reportedUpdatedAt(
  createdAtMs: number,
  refreshedAtMs: number | null,
  nowMs: number,
): string {
  const at = refreshedAtMs ?? createdAtMs;
  return new Date(Math.max(0, Math.min(at, nowMs))).toISOString();
}

export interface PrivacyCounts {
  reported: number;
  closed: number;
  updated: number;
  erased: number;
}

export type PrivacyState = 'idle' | 'running' | 'rate_limited' | 'consent_missing' | 'error';

/** Stored in KVS (privacy:cycle). */
export interface PrivacyCycle {
  /** 1 for the first cycle; 0 before any. */
  cycle: number;
  state: PrivacyState;
  /** The current cycle's start, or the last one's when idle. */
  startedAtMs: number | null;
  /** The last id reported in the current cycle; null at its start. */
  cursor: string | null;
  /** Sweep runs in the current cycle (for the ledger event ids). */
  run: number;
  /** When the last cycle finished; the next starts no sooner than 7 days after. */
  finishedAtMs: number | null;
  /** When any sweep last reported or tried to. */
  lastRunAtMs: number | null;
  /** Don't call before this (a 429's Retry-After, or a day after a consent failure). */
  waitUntilMs: number | null;
  /** The current cycle's counts (the last cycle's when idle). */
  counts: PrivacyCounts;
  /** A short, redacted reason for the last failure. */
  lastError: string | null;
}

export function emptyCounts(): PrivacyCounts {
  return { reported: 0, closed: 0, updated: 0, erased: 0 };
}

export function initialCycle(): PrivacyCycle {
  return {
    cycle: 0,
    state: 'idle',
    startedAtMs: null,
    cursor: null,
    run: 0,
    finishedAtMs: null,
    lastRunAtMs: null,
    waitUntilMs: null,
    counts: emptyCounts(),
    lastError: null,
  };
}

const STATES: readonly PrivacyState[] = [
  'idle',
  'running',
  'rate_limited',
  'consent_missing',
  'error',
];

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Reads whatever KVS holds; anything unreadable starts from nothing. */
export function normaliseCycle(raw: unknown): PrivacyCycle {
  if (typeof raw !== 'object' || raw === null) return initialCycle();
  const r = raw as Record<string, unknown>;
  const c =
    typeof r.counts === 'object' && r.counts !== null ? (r.counts as Record<string, unknown>) : {};
  const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);
  return {
    cycle: count(r.cycle),
    state: STATES.find((s) => s === r.state) ?? 'idle',
    startedAtMs: numberOrNull(r.startedAtMs),
    cursor: typeof r.cursor === 'string' && r.cursor.length > 0 ? r.cursor : null,
    run: count(r.run),
    finishedAtMs: numberOrNull(r.finishedAtMs),
    lastRunAtMs: numberOrNull(r.lastRunAtMs),
    waitUntilMs: numberOrNull(r.waitUntilMs),
    counts: {
      reported: count(c.reported),
      closed: count(c.closed),
      updated: count(c.updated),
      erased: count(c.erased),
    },
    lastError: typeof r.lastError === 'string' ? r.lastError.slice(0, 300) : null,
  };
}

export type CycleStep =
  | { kind: 'continue' }
  | { kind: 'start' }
  | { kind: 'wait'; untilMs: number }
  | { kind: 'not_due'; nextAtMs: number };

/**
 * What this sweep does. A cycle in progress carries on; a new one starts only 7 days after the
 * last finished (so no account is reported more often than once a cycle); a 429 or a consent
 * failure waits until its time.
 */
export function nextStep(cycle: PrivacyCycle, nowMs: number): CycleStep {
  if (cycle.waitUntilMs !== null && nowMs < cycle.waitUntilMs) {
    return { kind: 'wait', untilMs: cycle.waitUntilMs };
  }
  if (cycle.startedAtMs !== null && cycle.finishedAtMs === null) return { kind: 'continue' };
  if (cycle.startedAtMs !== null && cycle.finishedAtMs !== null) {
    if (cycle.finishedAtMs < cycle.startedAtMs) return { kind: 'continue' };
    const nextAtMs = cycle.finishedAtMs + CYCLE_PERIOD_MS;
    if (nowMs < nextAtMs) return { kind: 'not_due', nextAtMs };
  }
  return { kind: 'start' };
}

/** A new cycle from now. Counts restart; the previous finish time is kept until this one ends. */
export function startCycle(cycle: PrivacyCycle, nowMs: number): PrivacyCycle {
  return {
    ...cycle,
    cycle: cycle.cycle + 1,
    state: 'running',
    startedAtMs: nowMs,
    cursor: null,
    run: 0,
    waitUntilMs: null,
    counts: emptyCounts(),
    lastError: null,
  };
}

/** True while a cycle has started and not finished. */
export function cycleInProgress(cycle: PrivacyCycle): boolean {
  return (
    cycle.startedAtMs !== null &&
    (cycle.finishedAtMs === null || cycle.finishedAtMs < cycle.startedAtMs)
  );
}

/** When the next cycle may start: null while one is running or before the first. */
export function nextCycleAtMs(cycle: PrivacyCycle): number | null {
  if (cycleInProgress(cycle) || cycle.finishedAtMs === null) return null;
  return cycle.finishedAtMs + CYCLE_PERIOD_MS;
}

export interface SortedAnswers {
  closed: string[];
  updated: string[];
}

/**
 * The answers that matter. Only ids that were asked about count; anything else in the response
 * is ignored, so a malformed answer can never erase someone not reported.
 */
export function sortAnswers(
  asked: readonly string[],
  answers: readonly { accountId?: unknown; status?: unknown }[],
): SortedAnswers {
  const wanted = new Set(asked);
  const closed = new Set<string>();
  const updated = new Set<string>();
  for (const a of answers) {
    if (typeof a.accountId !== 'string' || !wanted.has(a.accountId)) continue;
    if (a.status === 'closed') closed.add(a.accountId);
    else if (a.status === 'updated') updated.add(a.accountId);
  }
  // A closed account is erased, whatever else it was reported as.
  for (const id of closed) updated.delete(id);
  return { closed: [...closed].sort(), updated: [...updated].sort() };
}

/** Retry-After as seconds or an HTTP date, else the default. */
export function retryAfterMs(header: string | null | undefined, nowMs: number): number {
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds) * 1000;
    const at = Date.parse(header);
    if (Number.isFinite(at)) return Math.max(0, at - nowMs);
  }
  return DEFAULT_RETRY_AFTER_MS;
}

/** What erasing one closed account removed, for privacy.erased (counts only). */
export interface ErasureCounts {
  accounts: number;
  directoryRows: number;
  managerLinks: number;
  callerNumbers: number;
  checkSubjects: number;
  factorReferences: number;
  overrideReferences: number;
  peopleRefs: number;
}

export function emptyErasure(): ErasureCounts {
  return {
    accounts: 0,
    directoryRows: 0,
    managerLinks: 0,
    callerNumbers: 0,
    checkSubjects: 0,
    factorReferences: 0,
    overrideReferences: 0,
    peopleRefs: 0,
  };
}

export function addErasure(a: ErasureCounts, b: ErasureCounts): ErasureCounts {
  return {
    accounts: a.accounts + b.accounts,
    directoryRows: a.directoryRows + b.directoryRows,
    managerLinks: a.managerLinks + b.managerLinks,
    callerNumbers: a.callerNumbers + b.callerNumbers,
    checkSubjects: a.checkSubjects + b.checkSubjects,
    factorReferences: a.factorReferences + b.factorReferences,
    overrideReferences: a.overrideReferences + b.overrideReferences,
    peopleRefs: a.peopleRefs + b.peopleRefs,
  };
}

/** The admin page's line for the reporting state. */
export function privacyStateText(cycle: PrivacyCycle, nowMs: number): string {
  switch (cycle.state) {
    case 'rate_limited':
      return cycle.waitUntilMs !== null && cycle.waitUntilMs > nowMs
        ? 'Waiting: Atlassian asked Countersign to slow down.'
        : 'Waiting to resume after a rate limit.';
    case 'consent_missing':
      return "Atlassian refused the report: the app's personal-data permission isn't approved on this site yet.";
    case 'error':
      return 'The last report failed and will be tried again in the next hourly sweep.';
    case 'running':
      return 'A reporting cycle is in progress.';
    case 'idle':
      return cycle.cycle === 0 ? 'Not run yet.' : 'Up to date.';
  }
}
