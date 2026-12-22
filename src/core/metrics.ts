// The dashboard's numbers (PHASE3-PLAN section 9; D61, D62). Pure: days in a time zone, the
// daily rollup from the facts the sweep reads, and the series the dashboard draws.
//
// D61, coverage: of the sensitive requests that were completed, how many had a verified check.
// A verified check's resolution passes the gate silently, so "completed verified" is counted
// from check.verified; "completed unverified" is gate.bypassed (Enforce: done another way) plus
// gate.monitored (Monitor: completed while unverified). gate.finished_passed is not counted:
// it is Cancel on a denied or withdrawn check, which is the right outcome, not a gap. A used
// override (override.used, D90) is completed unverified too, so overrides lower the coverage.
import { TIERS, type Tier } from './types';

export const METRIC_SOURCES = ['live', 'demo'] as const;
export type MetricSource = (typeof METRIC_SOURCES)[number];

/** Every metric the rollup writes. A list, so the column-width test can read it (D54). */
export const FACTOR_METRIC_TYPES = [
  'owner_check',
  'manager_approval',
  'teammate_vouch',
  'callback',
] as const;
export type FactorMetricType = (typeof FACTOR_METRIC_TYPES)[number];

export const METRICS = [
  'checks_created',
  'blocked',
  'denials',
  'verified',
  'completed_unverified',
  'overrides',
  'ttv_median_ms',
  'ttv_count',
  ...TIERS.map((t) => `tier_${t}` as const),
  ...FACTOR_METRIC_TYPES.map((t) => `factor_${t}` as const),
] as const;
export type Metric = (typeof METRICS)[number];

/** The site total's project id. */
export const ALL_PROJECTS = '*';

/** The longest range the dashboard reads (PLAN.md's SQL limits). */
export const MAX_RANGE_DAYS = 90;
export const DEFAULT_RANGE_DAYS = 30;

export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// ---------- days in a time zone ----------

function zoneParts(ms: number, zone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
    second: get('second'),
  };
}

/** The local calendar day of an instant: "2026-12-14". */
export function dayOf(ms: number, zone: string): string {
  const p = zoneParts(ms, zone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** The zone's offset from UTC at an instant, in ms (local minus UTC). */
function offsetMs(ms: number, zone: string): number {
  const p = zoneParts(ms, zone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The instant a local wall-clock time happens; on a DST gap, the first instant after it. */
function localMidnight(year: number, month: number, day: number, zone: string): number {
  const wall = Date.UTC(year, month - 1, day);
  let guess = wall - offsetMs(wall, zone);
  // Two corrections settle any offset change between the guess and the answer.
  for (let i = 0; i < 2; i += 1) guess = wall - offsetMs(guess, zone);
  return guess;
}

function parseDay(day: string): { year: number; month: number; day: number } {
  if (!DAY_PATTERN.test(day)) throw new Error(`Not a day: ${day}`);
  const [y, m, d] = day.split('-').map(Number);
  return { year: y ?? 0, month: m ?? 0, day: d ?? 0 };
}

/** A day's start (inclusive) and end (exclusive) instants. 23 or 25 hours across DST. */
export function dayBounds(day: string, zone: string): { startMs: number; endMs: number } {
  const d = parseDay(day);
  const next = new Date(Date.UTC(d.year, d.month - 1, d.day + 1));
  return {
    startMs: localMidnight(d.year, d.month, d.day, zone),
    endMs: localMidnight(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), zone),
  };
}

/** The day before or after, by the calendar. */
export function addDays(day: string, n: number): string {
  const d = parseDay(day);
  return new Date(Date.UTC(d.year, d.month - 1, d.day + n)).toISOString().slice(0, 10);
}

/** Every day from `from` to `to`, inclusive, at most MAX_RANGE_DAYS. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let day = from; day <= to && out.length < MAX_RANGE_DAYS; day = addDays(day, 1)) {
    out.push(day);
  }
  return out;
}

// ---------- the rollup ----------

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : Math.round(((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2);
}

/** What the sweep reads for one day, demo checks already left out. Null project: unknown. */
export interface DayFacts {
  created: readonly { projectId: string | null; tier: Tier }[];
  /** Entries in the window: blocked or would-block, bypassed or monitored, override used. */
  gate: readonly { projectId: string | null; eventType: string }[];
  /** Checks denied in the window, one row per check. */
  denied: readonly { projectId: string | null }[];
  /** Checks first verified in the window, with how long it took from creation. */
  verified: readonly { projectId: string | null; ttvMs: number }[];
  /** Factors that passed in the window. */
  passed: readonly { projectId: string | null; type: string }[];
}

export interface MetricRow {
  day: string;
  projectId: string;
  metric: Metric;
  source: MetricSource;
  value: number;
}

export const BLOCK_EVENTS = ['gate.blocked', 'gate.would_block'] as const;
export const OVERRIDE_USED_EVENT = 'override.used';
export const UNVERIFIED_COMPLETION_EVENTS = [
  'gate.bypassed',
  'gate.monitored',
  OVERRIDE_USED_EVENT,
] as const;

/**
 * One day's rows: per project, and the site total under '*'. Every metric is written, zeros
 * included, so a recomputed day overwrites what an earlier run wrote (REPLACE INTO).
 */
export function rollupDay(
  day: string,
  facts: DayFacts,
  source: MetricSource = 'live',
): MetricRow[] {
  const projects = new Set<string>([ALL_PROJECTS]);
  const counts = new Map<string, Map<Metric, number>>();
  const ttv = new Map<string, number[]>();
  const add = (projectId: string | null, metric: Metric, n = 1) => {
    for (const p of projectId ? [projectId, ALL_PROJECTS] : [ALL_PROJECTS]) {
      projects.add(p);
      const m = counts.get(p) ?? new Map<Metric, number>();
      m.set(metric, (m.get(metric) ?? 0) + n);
      counts.set(p, m);
    }
  };
  for (const c of facts.created) {
    add(c.projectId, 'checks_created');
    add(c.projectId, `tier_${c.tier}`);
  }
  for (const g of facts.gate) {
    if ((BLOCK_EVENTS as readonly string[]).includes(g.eventType)) add(g.projectId, 'blocked');
    if ((UNVERIFIED_COMPLETION_EVENTS as readonly string[]).includes(g.eventType)) {
      add(g.projectId, 'completed_unverified');
    }
    if (g.eventType === OVERRIDE_USED_EVENT) add(g.projectId, 'overrides');
  }
  for (const d of facts.denied) add(d.projectId, 'denials');
  for (const v of facts.verified) {
    add(v.projectId, 'verified');
    for (const p of v.projectId ? [v.projectId, ALL_PROJECTS] : [ALL_PROJECTS]) {
      ttv.set(p, [...(ttv.get(p) ?? []), Math.max(0, v.ttvMs)]);
    }
  }
  for (const f of facts.passed) {
    if ((FACTOR_METRIC_TYPES as readonly string[]).includes(f.type)) {
      add(f.projectId, `factor_${f.type as FactorMetricType}`);
    }
  }
  const rows: MetricRow[] = [];
  for (const projectId of [...projects].sort()) {
    const m = counts.get(projectId) ?? new Map<Metric, number>();
    const times = ttv.get(projectId) ?? [];
    for (const metric of METRICS) {
      const value =
        metric === 'ttv_median_ms'
          ? (median(times) ?? 0)
          : metric === 'ttv_count'
            ? times.length
            : (m.get(metric) ?? 0);
      rows.push({ day, projectId, metric, source, value });
    }
  }
  return rows;
}

// ---------- what the dashboard draws ----------

export interface StoredMetric {
  day: string;
  metric: string;
  value: number;
}

/** Coverage as a whole percent, or null when nothing was completed ("no data", not 0%). */
export function coveragePercent(verified: number, completedUnverified: number): number | null {
  const total = verified + completedUnverified;
  return total === 0 ? null : Math.round((verified / total) * 100);
}

export interface Overview {
  days: string[];
  hasData: boolean;
  totals: {
    checksCreated: number;
    blocked: number;
    denials: number;
    verified: number;
    completedUnverified: number;
    overrides: number;
    coverage: number | null;
    ttvMedianMs: number | null;
  };
  /** Long format for UI Kit charts (the charts' data guidance). */
  coverageSeries: { day: string; series: string; value: number }[];
  blockedSeries: { day: string; value: number }[];
  tierSeries: { day: string; tier: string; value: number }[];
  factorMix: { type: string; label: string; value: number }[];
}

const FACTOR_LABELS: Record<FactorMetricType, string> = {
  owner_check: 'Owner check',
  manager_approval: 'Manager approval',
  teammate_vouch: 'Teammate vouch',
  callback: 'Callback',
};

const TIER_NAMES: Record<Tier, string> = {
  low: 'Low',
  elevated: 'Elevated',
  high: 'High',
  critical: 'Critical',
};

/**
 * The Overview from the site-total rows of one source. Live and demo are never summed: the
 * caller reads one source. The median time to verify over the range is the count-weighted mean
 * of the daily medians, which is what the rollup keeps.
 */
export function buildOverview(days: readonly string[], rows: readonly StoredMetric[]): Overview {
  const byDay = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const m = byDay.get(r.day) ?? new Map<string, number>();
    m.set(r.metric, Number(r.value) || 0);
    byDay.set(r.day, m);
  }
  const get = (day: string, metric: string) => byDay.get(day)?.get(metric) ?? 0;
  const sum = (metric: string) => days.reduce((acc, d) => acc + get(d, metric), 0);
  const ttvCount = sum('ttv_count');
  const ttvWeighted = days.reduce(
    (acc, d) => acc + get(d, 'ttv_median_ms') * get(d, 'ttv_count'),
    0,
  );
  const verified = sum('verified');
  const completedUnverified = sum('completed_unverified');
  const coverageSeries: Overview['coverageSeries'] = [];
  for (const day of days) {
    const pct = coveragePercent(get(day, 'verified'), get(day, 'completed_unverified'));
    if (pct !== null) coverageSeries.push({ day, series: 'Coverage %', value: pct });
    coverageSeries.push({ day, series: 'Denials', value: get(day, 'denials') });
  }
  const factorMix = FACTOR_METRIC_TYPES.map((t) => ({
    type: t,
    label: FACTOR_LABELS[t],
    value: sum(`factor_${t}`),
  })).filter((f) => f.value > 0);
  return {
    days: [...days],
    hasData: rows.some((r) => Number(r.value) > 0),
    totals: {
      checksCreated: sum('checks_created'),
      blocked: sum('blocked'),
      denials: sum('denials'),
      verified,
      completedUnverified,
      overrides: sum('overrides'),
      coverage: coveragePercent(verified, completedUnverified),
      ttvMedianMs: ttvCount === 0 ? null : Math.round(ttvWeighted / ttvCount),
    },
    coverageSeries,
    blockedSeries: days.map((day) => ({ day, value: get(day, 'blocked') })),
    tierSeries: days.flatMap((day) =>
      TIERS.map((t) => ({ day, tier: TIER_NAMES[t], value: get(day, `tier_${t}`) })),
    ),
    factorMix,
  };
}

/** "4 min", "1 h 5 min", "35 s". */
export function durationText(ms: number | null): string {
  if (ms === null) return 'No data';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 === 0 ? `${h} h` : `${h} h ${min % 60} min`;
}

export const DASHBOARD_TEXT = {
  aiReader: 'AI cue reader: phrase list only.',
  empty: 'No sensitive requests in this range.',
  demoBanner:
    'Demo history: synthetic data generated for a demonstration. None of it is real, and it is never added to live numbers.',
} as const;
