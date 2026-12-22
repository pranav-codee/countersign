// Retention's rule (D73): only finished, non-demo checks older than the period on both times.
// The SQL says the same; tests/forge/retentionSql.test.ts runs it on the same boundary.
import { describe, expect, it } from 'vitest';
import {
  addPurgeCounts,
  DAY_MS,
  emptyPurgeCounts,
  isPurgeable,
  purgeEventId,
  retentionCutoff,
  retentionPreviewText,
} from '../../src/core/retention';

const NOW = Date.UTC(2026, 11, 15, 12);
const CUTOFF = retentionCutoff(NOW, 90);
const fact = (over: Partial<Parameters<typeof isPurgeable>[0]> = {}) => ({
  status: 'verified',
  demo: false,
  createdAtMs: CUTOFF - 10 * DAY_MS,
  updatedAtMs: CUTOFF - 1,
  ...over,
});

describe('the purge boundary (M)', () => {
  it('cuts off exactly the period before now', () => {
    expect(CUTOFF).toBe(NOW - 90 * DAY_MS);
  });

  it('keeps a check changed exactly at the cutoff; purges one changed a millisecond before', () => {
    expect(isPurgeable(fact({ updatedAtMs: CUTOFF }), CUTOFF)).toBe(false);
    expect(isPurgeable(fact({ updatedAtMs: CUTOFF - 1 }), CUTOFF)).toBe(true);
  });

  it('needs the creation before the cutoff too', () => {
    expect(isPurgeable(fact({ createdAtMs: CUTOFF }), CUTOFF)).toBe(false);
    expect(isPurgeable(fact({ createdAtMs: CUTOFF - 1 }), CUTOFF)).toBe(true);
  });

  it('never purges open, locked or demo checks, however old', () => {
    for (const status of ['open', 'locked']) {
      expect(isPurgeable(fact({ status }), CUTOFF)).toBe(false);
    }
    expect(isPurgeable(fact({ demo: true }), CUTOFF)).toBe(false);
    for (const status of ['verified', 'denied', 'withdrawn']) {
      expect(isPurgeable(fact({ status }), CUTOFF)).toBe(true);
    }
  });
});

describe('batch records', () => {
  it('gives a resumed batch the same event id, and a different batch another', () => {
    expect(purgeEventId(CUTOFF, ['a', 'b'])).toBe(purgeEventId(CUTOFF, ['a', 'b']));
    expect(purgeEventId(CUTOFF, ['a', 'b'])).not.toBe(purgeEventId(CUTOFF, ['c', 'd']));
    expect(purgeEventId(CUTOFF, ['a', 'b'])).not.toBe(purgeEventId(CUTOFF + 1, ['a', 'b']));
  });

  it('adds counts', () => {
    const one = {
      checks: 1,
      signals: 2,
      factors: 3,
      callerNumbers: 4,
      cues: 5,
      overrides: 7,
      skipped: 6,
    };
    expect(addPurgeCounts(emptyPurgeCounts(), one)).toEqual(one);
    expect(addPurgeCounts(one, one).cues).toBe(10);
    expect(addPurgeCounts(one, one).overrides).toBe(14);
  });

  it('words the preview, capped or not', () => {
    expect(retentionPreviewText(1, 90, false)).toBe(
      'About 1 finished check is older than 90 days and will be purged over the next daily runs. The ledger keeps every entry.',
    );
    expect(retentionPreviewText(10000, 365, true)).toContain('More than 10000 finished checks are');
  });
});
