// D65: the synthetic history is deterministic, all demo, and holds no personal data at all.
import { describe, expect, it } from 'vitest';
import { DEMO_DAYS, demoCampaigns, demoMetricRows } from '../../src/core/demoHistory';
import { ALL_PROJECTS, METRICS } from '../../src/core/metrics';
import { TIERS } from '../../src/core/types';

const TODAY = '2026-12-14';
const NOW = Date.UTC(2026, 11, 14, 12);

describe('demoMetricRows', () => {
  const rows = demoMetricRows(TODAY);

  it('is deterministic: the same day gives the same history', () => {
    expect(demoMetricRows(TODAY)).toEqual(rows);
    expect(demoMetricRows(TODAY, 7)).not.toEqual(rows);
  });

  it('30 days ending today, every metric, site totals only, all under source demo', () => {
    const days = [...new Set(rows.map((r) => r.day))];
    expect(days).toHaveLength(DEMO_DAYS);
    expect(days.at(-1)).toBe(TODAY);
    expect(rows).toHaveLength(DEMO_DAYS * METRICS.length);
    expect(rows.every((r) => r.source === 'demo' && r.projectId === ALL_PROJECTS)).toBe(true);
  });

  it('adds up: tiers sum to checks created, verified and unverified never exceed them', () => {
    for (const day of new Set(rows.map((r) => r.day))) {
      const v = (metric: string) =>
        rows.find((r) => r.day === day && r.metric === metric)?.value ?? 0;
      const tiers = TIERS.reduce((sum, t) => sum + v(`tier_${t}`), 0);
      expect(tiers).toBe(v('checks_created'));
      expect(v('verified') + v('completed_unverified') + v('denials')).toBeLessThanOrEqual(
        v('checks_created'),
      );
      expect(v('ttv_count')).toBe(v('verified'));
    }
  });

  it('holds no names, emails, account ids or phone numbers (only counts and durations)', () => {
    const json = JSON.stringify([rows, demoCampaigns(NOW)]);
    expect(json).not.toMatch(/@|ari:|712020|555|\+1|example\.com/);
    expect(rows.every((r) => Number.isInteger(r.value) && r.value >= 0)).toBe(true);
  });
});

describe('demoCampaigns', () => {
  it('two campaigns, ids that can never be live ones, no check ids, in the past', () => {
    const c = demoCampaigns(NOW);
    expect(c.map((x) => x.rule)).toEqual(['R1', 'R4']);
    expect(c.every((x) => x.id.startsWith('demo-') && x.id.length <= 64)).toBe(true);
    expect(c.every((x) => x.createdAtMs < NOW)).toBe(true);
    expect(c[0]?.endedAtMs).toBeGreaterThan(c[0]?.lockdownUntilMs ?? Infinity);
    expect(c[1]?.lockdownUntilMs).toBeNull();
  });
});
