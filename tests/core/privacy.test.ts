// Personal-data reporting's rules (D71): every stored id once a cycle, at most 90 a call, never
// more often than every 7 days, and only the ids asked about can be erased.
import { describe, expect, it } from 'vitest';
import {
  CYCLE_PERIOD_MS,
  DEFAULT_RETRY_AFTER_MS,
  initialCycle,
  isReportableId,
  kvsSource,
  mergeSources,
  nextCycleAtMs,
  nextStep,
  normaliseCycle,
  PRIVACY_BATCH,
  reportedUpdatedAt,
  retryAfterMs,
  sortAnswers,
  startCycle,
  type PrivacyCycle,
  type SourceId,
} from '../../src/core/privacy';

const APP = 'app-account';
const ids = (...list: string[]): SourceId[] =>
  list.map((accountId) => ({ accountId, createdAtMs: 5 }));

/** A source as SQL reads it: distinct ids after the cursor, ascending, at most `limit`. */
function sqlPage(all: readonly SourceId[], cursor: string | null, limit: number): SourceId[] {
  const byId = new Map<string, number>();
  for (const r of all) {
    if (cursor !== null && !(r.accountId > cursor)) continue;
    byId.set(r.accountId, Math.min(byId.get(r.accountId) ?? Infinity, r.createdAtMs));
  }
  return [...byId.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, limit)
    .map((accountId) => ({ accountId, createdAtMs: byId.get(accountId) ?? 0 }));
}

/** Runs a whole cycle over the sources, returning every batch reported. */
function walk(sources: SourceId[][], limit: number): string[][] {
  const batches: string[][] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 1000; i += 1) {
    const pages = sources.map((s) => sqlPage(s, cursor, limit));
    const batch = mergeSources(pages, cursor, limit, APP);
    if (batch.ids.length > 0) batches.push(batch.ids.map((b) => b.accountId));
    expect(batch.ids.length).toBeLessThanOrEqual(limit);
    cursor = batch.cursor;
    if (batch.last) return batches;
  }
  throw new Error('the cycle never finished');
}

describe('which ids are reported', () => {
  it('skips unknown, the app itself, refs and anything not an account id', () => {
    expect(isReportableId('5be24ad8b1653240376955d2', APP)).toBe(true);
    expect(isReportableId('557058:f58131cb-b67d-43c7-b30d-6b58d40bd077', APP)).toBe(true);
    expect(isReportableId('qm:a713c8ea-1075-4e30:5ad6d3581db05e2a66fa80b', APP)).toBe(true);
    expect(isReportableId('unknown', APP)).toBe(false);
    expect(isReportableId(APP, APP)).toBe(false);
    expect(isReportableId('ref:3f9a0000-0000-4000-8000-000000000001', APP)).toBe(false);
    expect(isReportableId('', APP)).toBe(false);
    expect(isReportableId('a b', APP)).toBe(false);
    expect(isReportableId('x'.repeat(129), APP)).toBe(false);
  });
});

describe('the cycle merge (M)', () => {
  it('reports every id exactly once across sources and pages, with duplicates and mixed case', () => {
    const people = ids('a1', 'B2', 'c3', 'D4', 'e5', 'f6', 'unknown');
    const directory = ids('a1', 'c3', 'Z9', 'y8');
    const managers = ids('B2', 'B2', 'x7', APP);
    const subjects = ids('e5', 'w6', 'v5', 'u4', 'T3');
    const batches = walk([people, directory, managers, subjects], 3);
    const reported = batches.flat();
    const expected = [
      ...new Set([...people, ...directory, ...managers, ...subjects].map((i) => i.accountId)),
    ]
      .filter((id) => id !== 'unknown' && id !== APP)
      .sort();
    expect([...reported].sort()).toEqual(expected);
    expect(new Set(reported).size).toBe(reported.length);
    for (const b of batches) expect(b.length).toBeLessThanOrEqual(3);
  });

  it('never skips past a source that returned a full page', () => {
    // Source A has many small ids; source B a few large ones. Taking B's ids first would move
    // the cursor past A's unread ids.
    const a = ids(...Array.from({ length: 10 }, (_, i) => `a${String(i).padStart(2, '0')}`));
    const b = ids('z1', 'z2');
    const batches = walk([a, b], 4);
    expect(batches.flat()).toEqual([...a.map((i) => i.accountId), 'z1', 'z2']);
  });

  it('dates an id stored in several places by its oldest time', () => {
    const batch = mergeSources(
      [[{ accountId: 'a', createdAtMs: 50 }], [{ accountId: 'a', createdAtMs: 20 }]],
      null,
      PRIVACY_BATCH,
      APP,
    );
    expect(batch.ids).toEqual([{ accountId: 'a', createdAtMs: 20 }]);
    expect(batch.last).toBe(true);
  });

  it('moves past ids it never reports, so a page of them cannot stall the cycle', () => {
    const batch = mergeSources([ids('unknown', APP)], null, 2, APP);
    expect(batch.ids).toEqual([]);
    expect(batch.skipped).toBe(2);
    expect(batch.cursor).toBe('unknown');
    expect(batch.last).toBe(false);
  });

  it('reads the KVS source as a sorted page after the cursor', () => {
    expect(kvsSource(['m', 'b', 'm', 'x'], 7, 'c', 2)).toEqual([
      { accountId: 'm', createdAtMs: 7 },
      { accountId: 'x', createdAtMs: 7 },
    ]);
  });
});

describe('cycle timing (M)', () => {
  const DAY = 86_400_000;
  const T = Date.UTC(2026, 11, 15);
  const finished = (atMs: number): PrivacyCycle => ({
    ...startCycle(initialCycle(), atMs - DAY),
    finishedAtMs: atMs,
    state: 'idle',
  });

  it('starts the first cycle at once', () => {
    expect(nextStep(initialCycle(), T)).toEqual({ kind: 'start' });
  });

  it('starts no new cycle within 7 days of the last finish; starts one at 7 days', () => {
    const c = finished(T);
    expect(nextStep(c, T + CYCLE_PERIOD_MS - 1)).toEqual({
      kind: 'not_due',
      nextAtMs: T + CYCLE_PERIOD_MS,
    });
    expect(nextStep(c, T + CYCLE_PERIOD_MS)).toEqual({ kind: 'start' });
    expect(nextCycleAtMs(c)).toBe(T + CYCLE_PERIOD_MS);
  });

  it('carries on a cycle in progress, including the second and later ones', () => {
    const second = startCycle(finished(T), T + 8 * DAY);
    expect(second.finishedAtMs).toBe(T);
    expect(nextStep(second, T + 8 * DAY + 1)).toEqual({ kind: 'continue' });
    expect(nextCycleAtMs(second)).toBeNull();
  });

  it('waits for a Retry-After or a consent retry before anything else', () => {
    const c = { ...startCycle(initialCycle(), T), waitUntilMs: T + 1000 };
    expect(nextStep(c, T + 999)).toEqual({ kind: 'wait', untilMs: T + 1000 });
    expect(nextStep(c, T + 1000)).toEqual({ kind: 'continue' });
  });

  it('reads Retry-After as seconds or a date, else an hour', () => {
    expect(retryAfterMs('120', T)).toBe(120_000);
    expect(retryAfterMs(new Date(T + 30_000).toUTCString(), T)).toBe(30_000);
    expect(retryAfterMs(null, T)).toBe(DEFAULT_RETRY_AFTER_MS);
    expect(retryAfterMs('soon', T)).toBe(DEFAULT_RETRY_AFTER_MS);
  });

  it('reads anything unreadable as no cycle yet', () => {
    expect(normaliseCycle(null)).toEqual(initialCycle());
    expect(normaliseCycle({ state: 'bogus', cycle: -1, counts: 'x' })).toEqual(initialCycle());
  });
});

describe('answers', () => {
  it('only ids that were asked about count; closed wins over updated', () => {
    const sorted = sortAnswers(
      ['a', 'b', 'c'],
      [
        { accountId: 'a', status: 'closed' },
        { accountId: 'b', status: 'updated' },
        { accountId: 'c', status: 'updated' },
        { accountId: 'c', status: 'closed' },
        { accountId: 'not-asked', status: 'closed' },
        { accountId: 'b', status: 'something-else' },
        { status: 'closed' },
      ],
    );
    expect(sorted).toEqual({ closed: ['a', 'c'], updated: ['b'] });
  });

  it('dates updatedAt from the last refresh, else the oldest stored time, never in the future', () => {
    expect(reportedUpdatedAt(1000, null, 5000)).toBe(new Date(1000).toISOString());
    expect(reportedUpdatedAt(1000, 3000, 5000)).toBe(new Date(3000).toISOString());
    expect(reportedUpdatedAt(9000, null, 5000)).toBe(new Date(5000).toISOString());
  });
});
