// Step 12's history half (PHASE3-PLAN section 10; D65): 30 days of synthetic dashboard rows and
// two synthetic campaigns, for a demonstration. Pure and seeded, so the same day always gives the
// same history. It holds no names, emails, account ids or phone numbers at all: only counts and
// durations. Rows are written under source 'demo' and campaigns with demo = TRUE, so they never
// mix with live numbers (D62).
import { addDays, rollupDay, type DayFacts, type MetricRow } from './metrics';
import { RULES, type RadarRule } from './radar';
import { TIERS, type Tier } from './types';

export const DEMO_DAYS = 30;
export const DEMO_SEED = 20261222;

/** mulberry32: a small seeded generator; the same seed gives the same history. */
function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TIER_WEIGHTS: Record<Tier, number> = { low: 0.35, elevated: 0.35, high: 0.2, critical: 0.1 };

function pickTier(r: number): Tier {
  let sum = 0;
  for (const t of TIERS) {
    sum += TIER_WEIGHTS[t];
    if (r < sum) return t;
  }
  return 'critical';
}

const FACTORS = ['owner_check', 'manager_approval', 'teammate_vouch', 'callback'] as const;

/**
 * One day's facts, as the rollup would have read them. Weekdays are busier; a request is
 * verified most of the time, a few are completed unverified, a few denied.
 */
function dayFacts(day: string, rand: () => number): DayFacts {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  const busy = weekday === 0 || weekday === 6 ? 2 : 7;
  const created = Math.max(1, Math.round(busy + rand() * busy));
  const facts: {
    created: { projectId: string | null; tier: Tier }[];
    gate: { projectId: string | null; eventType: string }[];
    denied: { projectId: string | null }[];
    verified: { projectId: string | null; ttvMs: number }[];
    passed: { projectId: string | null; type: string }[];
  } = { created: [], gate: [], denied: [], verified: [], passed: [] };
  for (let i = 0; i < created; i += 1) {
    const tier = pickTier(rand());
    facts.created.push({ projectId: null, tier });
    const roll = rand();
    if (roll < 0.06) {
      facts.denied.push({ projectId: null });
      facts.gate.push({ projectId: null, eventType: 'gate.blocked' });
    } else if (roll < 0.1) {
      facts.gate.push({ projectId: null, eventType: 'gate.bypassed' });
    } else {
      // Minutes to verify: a few for an owner check, longer for an approval or callback.
      facts.verified.push({ projectId: null, ttvMs: Math.round((2 + rand() * 25) * 60_000) });
      const needed = tier === 'high' || tier === 'critical' ? 2 : 1;
      for (let k = 0; k < needed; k += 1) {
        facts.passed.push({
          projectId: null,
          type: FACTORS[Math.floor(rand() * FACTORS.length)] ?? 'owner_check',
        });
      }
      if (rand() < 0.3) facts.gate.push({ projectId: null, eventType: 'gate.blocked' });
    }
  }
  return facts;
}

/** The 30 days ending today, site totals only, every row under source 'demo'. */
export function demoMetricRows(today: string, seed = DEMO_SEED): MetricRow[] {
  const rand = generator(seed);
  const rows: MetricRow[] = [];
  for (let n = DEMO_DAYS - 1; n >= 0; n -= 1) {
    const day = addDays(today, -n);
    rows.push(...rollupDay(day, dayFacts(day, rand), 'demo'));
  }
  return rows;
}

export interface DemoCampaign {
  id: string;
  rule: RadarRule;
  count: number;
  createdAtMs: number;
  windowStartMs: number;
  windowEndMs: number;
  lockdownUntilMs: number | null;
  endedAtMs: number | null;
}

const HOUR = 3_600_000;

/**
 * Two synthetic campaigns: a burst on privileged people 9 days ago that started a 4-hour
 * lockdown, since ended, and a pair of denials 3 days ago with no lockdown. Ids start with
 * "demo-", so they can never take a live campaign's id. No check ids: there are no demo checks.
 */
export function demoCampaigns(nowMs: number): DemoCampaign[] {
  // `hour` o'clock UTC, `daysAgo` days before now.
  const at = (daysAgo: number, hour: number) => {
    const day = Math.floor((nowMs - daysAgo * 24 * HOUR) / (24 * HOUR)) * 24 * HOUR;
    return day + hour * HOUR;
  };
  const burst = at(9, 10);
  const denials = at(3, 15);
  return [
    {
      id: `demo-R1:${Math.floor(burst / RULES.R1.bucketMs)}`,
      rule: 'R1',
      count: 4,
      createdAtMs: burst,
      windowStartMs: burst - RULES.R1.windowMs,
      windowEndMs: burst,
      lockdownUntilMs: burst + 4 * HOUR,
      endedAtMs: burst + 4 * HOUR + 20 * 60_000,
    },
    {
      id: `demo-R4:${Math.floor(denials / RULES.R4.bucketMs)}`,
      rule: 'R4',
      count: 2,
      createdAtMs: denials,
      windowStartMs: denials - RULES.R4.windowMs,
      windowEndMs: denials,
      lockdownUntilMs: null,
      endedAtMs: null,
    },
  ];
}

export const DEMO_HISTORY_TEXT = {
  intro:
    'Loads 30 days of synthetic dashboard history and two synthetic campaign alerts, for a demonstration. It contains no people, names or numbers: only counts and times. The dashboard shows it under "Demo history", with a banner, and never adds it to live numbers.',
  loaded: (rows: number, campaigns: number) =>
    `Demo history loaded: ${rows} dashboard rows and ${campaigns} campaign alerts. Open the dashboard and choose "Demo history".`,
  removed: (rows: number, campaigns: number) =>
    `Demo history removed: ${rows} dashboard rows and ${campaigns} campaign alerts.`,
  pending: 'Run the database upgrade first (v009): the demo history needs its tables.',
} as const;
