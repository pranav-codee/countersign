// The evaluation (PLAN.md "Risk engine and AI layer", Evaluation): rules only, then rules plus
// the phrase-list cue reader, on the 60 labelled transcripts. A request is "flagged" when it
// reaches High or Critical, the tiers that demand stronger proof. The test prints both rates
// and fails if either regresses from the recorded baseline: detection may not fall, false
// alarms may not rise. Improve the baseline in the same change that improves the numbers.
import { describe, expect, it } from 'vitest';
import { phraseCues } from '../../src/core/cues';
import { scoreRequest, type RiskFacts } from '../../src/core/risk';
import { TRANSCRIPTS, type Transcript } from './transcripts';

/**
 * The recorded counts out of 30, at both cut-offs (8 Dec 2026). A change that improves them
 * updates these numbers in the same commit.
 */
export const BASELINE = {
  elevated: {
    rulesOnly: { detected: 21, falseAlarms: 7 },
    rulesPlusPhrases: { detected: 22, falseAlarms: 7 },
  },
  high: {
    rulesOnly: { detected: 2, falseAlarms: 0 },
    rulesPlusPhrases: { detected: 6, falseAlarms: 0 },
  },
} as const;

type Cutoff = keyof typeof BASELINE;
const TIER_RANK = ['low', 'elevated', 'high', 'critical'];

const NOW = Date.UTC(2026, 11, 8, 14);
const WORKING = Date.UTC(2026, 11, 8, 14); // Tuesday 14:00 UTC
const OUT_OF_HOURS = Date.UTC(2026, 11, 12, 2); // Saturday 02:00 UTC
const DAY = 24 * 60 * 60 * 1000;

const CHANNEL: Record<Transcript['facts']['via'], string> = {
  phone: 'jira',
  portal: 'portal',
  email: 'email',
  chat: 'api',
};

function facts(t: Transcript): RiskFacts {
  return {
    creatorId: t.facts.via === 'phone' ? 'agent' : 'subject',
    reporterId: 'subject',
    appAccountId: 'countersign',
    channel: CHANNEL[t.facts.via],
    createdAtMs: t.facts.outOfHours ? OUT_OF_HOURS : WORKING,
    subjectTimeZone: 'UTC',
    fallbackTimeZone: 'UTC',
    privileged: t.facts.privileged,
    managerSetAtMs: t.facts.managerChanged ? NOW - 3 * DAY : null,
    nowMs: NOW,
  };
}

const flagged = (tier: string, cutoff: Cutoff) =>
  TIER_RANK.indexOf(tier) >= TIER_RANK.indexOf(cutoff);

function score(t: Transcript, withPhrases: boolean) {
  const text = { summary: t.summary, description: t.description };
  return scoreRequest({
    ...facts(t),
    ...(withPhrases
      ? { cues: { source: 'phrases' as const, cues: phraseCues(text), fallback: false } }
      : {}),
  });
}

interface Rates {
  detection: number;
  falseAlarm: number;
  detected: number;
  falseAlarms: number;
}

function rates(withPhrases: boolean, cutoff: Cutoff): Rates {
  const imp = TRANSCRIPTS.filter((t) => t.label === 'impersonation');
  const gen = TRANSCRIPTS.filter((t) => t.label === 'genuine');
  const detected = imp.filter((t) => flagged(score(t, withPhrases).tier, cutoff)).length;
  const falseAlarms = gen.filter((t) => flagged(score(t, withPhrases).tier, cutoff)).length;
  return {
    detection: detected / imp.length,
    falseAlarm: falseAlarms / gen.length,
    detected,
    falseAlarms,
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

describe('the evaluation set', () => {
  it('has 30 impersonations and 30 genuine requests, genuine lockouts included', () => {
    expect(TRANSCRIPTS.filter((t) => t.label === 'impersonation')).toHaveLength(30);
    expect(TRANSCRIPTS.filter((t) => t.label === 'genuine')).toHaveLength(30);
    expect(
      TRANSCRIPTS.filter((t) => t.label === 'genuine' && t.kind === 'lockout').length,
    ).toBeGreaterThanOrEqual(5);
    expect(new Set(TRANSCRIPTS.map((t) => t.id)).size).toBe(60);
    for (const t of TRANSCRIPTS) {
      if (t.label === 'impersonation') expect(t.modelledOn, t.id).toBeTruthy();
    }
  });

  it('uses only example.com addresses and 555-01xx numbers', () => {
    for (const t of TRANSCRIPTS) {
      const all = `${t.summary}\n${t.description}`;
      for (const email of all.match(/[\w.+-]+@[\w.-]+/g) ?? []) {
        expect(email, t.id).toMatch(/@example\.com$/);
      }
      // Any run of seven or more digits (spaces and dashes allowed) must be a 555-01xx number.
      for (const run of all.match(/\+?\d[\d\s-]{6,}\d/g) ?? []) {
        expect(run.replace(/\D/g, ''), t.id).toMatch(/55501\d\d$/);
      }
    }
  });
});

describe('detection and false alarms: rules only vs rules plus phrases', () => {
  const cutoffs: Cutoff[] = ['elevated', 'high'];
  const results = cutoffs.map((cutoff) => ({
    cutoff,
    rulesOnly: rates(false, cutoff),
    rulesPlusPhrases: rates(true, cutoff),
  }));

  it('reports the rates', () => {
    const line = (name: string, r: Rates) =>
      `    ${name.padEnd(20)} detection ${pct(r.detection).padStart(6)} (${r.detected}/30), false alarms ${pct(r.falseAlarm).padStart(6)} (${r.falseAlarms}/30)`;
    console.info(
      [
        'Countersign evaluation (60 transcripts)',
        ...results.flatMap((r) => [
          `  flagged = ${r.cutoff === 'elevated' ? 'Elevated or above' : 'High or above'}`,
          line('rules only', r.rulesOnly),
          line('rules plus phrases', r.rulesPlusPhrases),
        ]),
      ].join('\n'),
    );
    expect(results).toHaveLength(2);
  });

  it.each(cutoffs)('does not regress from the recorded baseline: %s', (cutoff) => {
    const r = results.find((x) => x.cutoff === cutoff);
    if (!r) throw new Error(cutoff);
    const base = BASELINE[cutoff];
    expect(r.rulesOnly.detected).toBeGreaterThanOrEqual(base.rulesOnly.detected);
    expect(r.rulesOnly.falseAlarms).toBeLessThanOrEqual(base.rulesOnly.falseAlarms);
    expect(r.rulesPlusPhrases.detected).toBeGreaterThanOrEqual(base.rulesPlusPhrases.detected);
    expect(r.rulesPlusPhrases.falseAlarms).toBeLessThanOrEqual(base.rulesPlusPhrases.falseAlarms);
  });

  it('cues only add: no transcript scores lower with the phrase list than without it', () => {
    for (const t of TRANSCRIPTS) {
      expect(score(t, true).score, t.id).toBeGreaterThanOrEqual(score(t, false).score);
    }
    for (const r of results) {
      expect(r.rulesPlusPhrases.detected).toBeGreaterThanOrEqual(r.rulesOnly.detected);
    }
  });
});
