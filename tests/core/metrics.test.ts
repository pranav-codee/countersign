// Phase 3 (D61, D62): days in a zone, the daily rollup and the dashboard's Overview, pure.
import { describe, expect, it } from 'vitest';
import {
  ALL_PROJECTS,
  addDays,
  buildOverview,
  coveragePercent,
  dayBounds,
  dayOf,
  daysBetween,
  durationText,
  MAX_RANGE_DAYS,
  median,
  METRICS,
  rollupDay,
  type DayFacts,
} from '../../src/core/metrics';

const HOUR = 3_600_000;
const NY = 'America/New_York';

const none: DayFacts = { created: [], gate: [], denied: [], verified: [], passed: [] };

describe('days in a time zone', () => {
  it('a plain day is 24 hours from local midnight', () => {
    const { startMs, endMs } = dayBounds('2026-12-14', NY);
    expect(new Date(startMs).toISOString()).toBe('2026-12-14T05:00:00.000Z');
    expect(endMs - startMs).toBe(24 * HOUR);
  });

  it('the spring-forward day is 23 hours, the fall-back day 25', () => {
    const spring = dayBounds('2026-03-08', NY);
    expect(spring.endMs - spring.startMs).toBe(23 * HOUR);
    expect(new Date(spring.startMs).toISOString()).toBe('2026-03-08T05:00:00.000Z');
    const fall = dayBounds('2026-11-01', NY);
    expect(fall.endMs - fall.startMs).toBe(25 * HOUR);
    expect(new Date(fall.endMs).toISOString()).toBe('2026-11-02T05:00:00.000Z');
  });

  it('days tile without gaps or overlaps across a DST change', () => {
    let day = '2026-03-06';
    for (let i = 0; i < 4; i += 1) {
      const next = addDays(day, 1);
      expect(dayBounds(day, NY).endMs).toBe(dayBounds(next, NY).startMs);
      day = next;
    }
  });

  it('a zone east of UTC: Kolkata midnight is 18:30 UTC the day before', () => {
    const { startMs } = dayBounds('2026-12-14', 'Asia/Kolkata');
    expect(new Date(startMs).toISOString()).toBe('2026-12-13T18:30:00.000Z');
  });

  it('dayOf names the local day, and every instant of a day maps back to it', () => {
    const { startMs, endMs } = dayBounds('2026-11-01', NY);
    expect(dayOf(startMs, NY)).toBe('2026-11-01');
    expect(dayOf(endMs - 1, NY)).toBe('2026-11-01');
    expect(dayOf(endMs, NY)).toBe('2026-11-02');
  });

  it('addDays crosses months and years; daysBetween is inclusive and capped at 90', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysBetween('2026-12-01', '2026-12-03')).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
    ]);
    expect(daysBetween('2025-01-01', '2026-12-31')).toHaveLength(MAX_RANGE_DAYS);
  });

  it('refuses a malformed day', () => {
    expect(() => dayBounds('14/12/2026', NY)).toThrow();
  });
});

describe('median and coverage', () => {
  it('median of odd, even and empty lists', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(3);
    expect(median([])).toBeNull();
  });

  it('coverage is null with nothing completed: "no data", never 0% (D61)', () => {
    expect(coveragePercent(0, 0)).toBeNull();
    expect(coveragePercent(3, 1)).toBe(75);
    expect(coveragePercent(0, 2)).toBe(0);
  });
});

describe('rollupDay', () => {
  const facts: DayFacts = {
    created: [
      { projectId: '10001', tier: 'high' },
      { projectId: '10001', tier: 'low' },
      { projectId: '10002', tier: 'critical' },
    ],
    gate: [
      { projectId: '10001', eventType: 'gate.blocked' },
      { projectId: null, eventType: 'gate.would_block' },
      { projectId: '10002', eventType: 'gate.bypassed' },
      { projectId: '10001', eventType: 'gate.monitored' },
      { projectId: '10001', eventType: 'gate.finished_passed' },
    ],
    denied: [{ projectId: '10002' }],
    verified: [
      { projectId: '10001', ttvMs: 60_000 },
      { projectId: '10001', ttvMs: 180_000 },
      { projectId: '10002', ttvMs: 600_000 },
    ],
    passed: [
      { projectId: '10001', type: 'owner_check' },
      { projectId: '10002', type: 'teammate_vouch' },
      { projectId: '10002', type: 'lockout_report' },
    ],
  };
  const rows = rollupDay('2026-12-14', facts);
  const value = (project: string, metric: string) =>
    rows.find((r) => r.projectId === project && r.metric === metric)?.value;

  it('writes every metric for every project and the site total, zeros included', () => {
    expect(new Set(rows.map((r) => r.projectId))).toEqual(
      new Set([ALL_PROJECTS, '10001', '10002']),
    );
    expect(rows).toHaveLength(3 * METRICS.length);
    expect(rows.every((r) => r.source === 'live' && r.day === '2026-12-14')).toBe(true);
    expect(value('10002', 'tier_low')).toBe(0);
  });

  it('site totals add up, and an entry with no project counts only there', () => {
    expect(value(ALL_PROJECTS, 'checks_created')).toBe(3);
    expect(value(ALL_PROJECTS, 'blocked')).toBe(2);
    expect(value('10001', 'blocked')).toBe(1);
    expect(value(ALL_PROJECTS, 'completed_unverified')).toBe(2);
    expect(value(ALL_PROJECTS, 'denials')).toBe(1);
    expect(value(ALL_PROJECTS, 'verified')).toBe(3);
    expect(value(ALL_PROJECTS, 'tier_critical')).toBe(1);
  });

  it('a used override is an unverified completion, and counted as an override (D90)', () => {
    const day = rollupDay('2026-12-16', {
      ...none,
      gate: [{ projectId: '10001', eventType: 'override.used' }],
      verified: [{ projectId: '10001', ttvMs: 1 }],
    });
    const of = (metric: string) =>
      day.find((r) => r.projectId === '10001' && r.metric === metric)?.value;
    expect([of('overrides'), of('completed_unverified')]).toEqual([1, 1]);
    const { totals } = buildOverview(
      ['2026-12-16'],
      day.filter((r) => r.projectId === ALL_PROJECTS),
    );
    expect(totals).toMatchObject({ overrides: 1, coverage: 50 });
    expect(value(ALL_PROJECTS, 'overrides')).toBe(0);
  });

  it('Cancel on a closed check (gate.finished_passed) is not an unverified completion', () => {
    expect(value('10001', 'completed_unverified')).toBe(1);
  });

  it('time to verify is the median per project, with its count', () => {
    expect(value('10001', 'ttv_median_ms')).toBe(120_000);
    expect(value('10001', 'ttv_count')).toBe(2);
    expect(value(ALL_PROJECTS, 'ttv_median_ms')).toBe(180_000);
  });

  it('counts only the factor types the dashboard shows', () => {
    expect(value('10002', 'factor_teammate_vouch')).toBe(1);
    expect(rows.some((r) => r.metric.includes('lockout_report'))).toBe(false);
  });

  it('an empty day still writes the site total, all zeros, so a rerun overwrites', () => {
    const empty = rollupDay('2026-12-13', none);
    expect(empty).toHaveLength(METRICS.length);
    expect(empty.every((r) => r.value === 0 && r.projectId === ALL_PROJECTS)).toBe(true);
  });

  it('metric names fit metrics_daily.metric (VARCHAR 32, D54)', () => {
    expect(METRICS.every((m) => m.length <= 32)).toBe(true);
  });
});

describe('buildOverview', () => {
  const days = ['2026-12-13', '2026-12-14'];
  const rows = [
    { day: '2026-12-13', metric: 'verified', value: 3 },
    { day: '2026-12-13', metric: 'completed_unverified', value: 1 },
    { day: '2026-12-13', metric: 'ttv_median_ms', value: 60_000 },
    { day: '2026-12-13', metric: 'ttv_count', value: 3 },
    { day: '2026-12-14', metric: 'ttv_median_ms', value: 300_000 },
    { day: '2026-12-14', metric: 'ttv_count', value: 1 },
    { day: '2026-12-14', metric: 'blocked', value: 4 },
    { day: '2026-12-14', metric: 'tier_high', value: 2 },
    { day: '2026-12-14', metric: 'factor_owner_check', value: 2 },
  ];

  it('totals over the range, with coverage and a count-weighted time to verify', () => {
    const o = buildOverview(days, rows);
    expect(o.hasData).toBe(true);
    expect(o.totals.coverage).toBe(75);
    expect(o.totals.blocked).toBe(4);
    expect(o.totals.ttvMedianMs).toBe(120_000);
  });

  it('a day with nothing completed has no coverage point, but still a denials point', () => {
    const o = buildOverview(days, rows);
    const day14 = o.coverageSeries.filter((p) => p.day === '2026-12-14');
    expect(day14.map((p) => p.series)).toEqual(['Denials']);
  });

  it('series are long-format rows for the charts, one per day (and tier)', () => {
    const o = buildOverview(days, rows);
    expect(o.blockedSeries).toEqual([
      { day: '2026-12-13', value: 0 },
      { day: '2026-12-14', value: 4 },
    ]);
    expect(o.tierSeries).toHaveLength(days.length * 4);
    expect(o.tierSeries).toContainEqual({ day: '2026-12-14', tier: 'High', value: 2 });
    expect(o.factorMix).toEqual([{ type: 'owner_check', label: 'Owner check', value: 2 }]);
  });

  it('no rows: no data, coverage and time to verify null', () => {
    const o = buildOverview(days, []);
    expect(o.hasData).toBe(false);
    expect(o.totals.coverage).toBeNull();
    expect(o.totals.ttvMedianMs).toBeNull();
  });
});

describe('durationText', () => {
  it('reads as seconds, minutes or hours', () => {
    expect(durationText(null)).toBe('No data');
    expect(durationText(35_000)).toBe('35 s');
    expect(durationText(240_000)).toBe('4 min');
    expect(durationText(65 * 60_000)).toBe('1 h 5 min');
    expect(durationText(120 * 60_000)).toBe('2 h');
  });
});
