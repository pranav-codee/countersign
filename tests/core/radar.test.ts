// Phase 3 (D63, D64): the radar's rules, ids and evidence, the campaign signal, and the lockdown
// in reconcile, pure. Mutation-checked: a rule firing below its threshold, evidence keeping a
// value that isn't a check id, a lockdown raising a closed check, lowering a score, or dropping
// the signal when it ends, each fails a test here.
import { describe, expect, it } from 'vitest';
import { phraseIds, MAX_PHRASE_ID } from '../../src/core/cues';
import {
  campaignDescription,
  campaignEvidence,
  campaignId,
  campaignLabel,
  campaignSignal,
  campaignView,
  CAMPAIGN_POINTS,
  EVIDENCE_IDS,
  evidenceCheckIds,
  hasNewChecks,
  isLockdownActive,
  radarHits,
  readLockdown,
  RULES,
  RADAR_RULES,
  type RadarRule,
} from '../../src/core/radar';
import {
  campaignRescoredEventId,
  missingLedger,
  planState,
  recordedKeys,
  type ReconcileCheck,
} from '../../src/core/reconcile';
import { scoreRequest } from '../../src/core/risk';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('the rules (D63)', () => {
  it.each(RADAR_RULES)('%s fires at its threshold and not one below (M)', (rule) => {
    const t = RULES[rule].threshold;
    const ids = Array.from({ length: t }, (_, i) => uuid(i));
    expect(radarHits([{ rule, count: t - 1, checkIds: ids.slice(1) }], NOW)).toEqual([]);
    const [hit] = radarHits([{ rule, count: t, checkIds: ids }], NOW);
    expect(hit).toMatchObject({ rule, count: t, threshold: t, windowEndMs: NOW });
    expect(hit?.windowStartMs).toBe(NOW - RULES[rule].windowMs);
  });

  it('the defaults are PHASE3-PLAN section 8', () => {
    expect([RULES.R1.threshold, RULES.R1.windowMs]).toEqual([3, HOUR]);
    expect([RULES.R2.threshold, RULES.R2.windowMs]).toEqual([2, 7 * 24 * HOUR]);
    expect([RULES.R3.threshold, RULES.R3.windowMs]).toEqual([3, 24 * HOUR]);
    expect([RULES.R4.threshold, RULES.R4.windowMs]).toEqual([2, 24 * HOUR]);
  });

  it('ids are deterministic: one campaign per rule per bucket', () => {
    expect(campaignId('R1', NOW)).toBe(campaignId('R1', NOW + 1));
    expect(campaignId('R1', NOW)).not.toBe(campaignId('R1', NOW + HOUR));
    expect(campaignId('R4', NOW)).toBe(`R4:${Math.floor(NOW / (24 * HOUR))}`);
    expect(campaignId('R4', NOW)).not.toBe(campaignId('R3', NOW));
    expect(campaignId('R2', NOW).length).toBeLessThanOrEqual(64);
  });

  it('keeps at most 10 distinct check ids as evidence', () => {
    const ids = Array.from({ length: 30 }, (_, i) => uuid(i % 15));
    const [hit] = radarHits([{ rule: 'R4', count: 15, checkIds: ids }], NOW);
    expect(hit?.checkIds).toHaveLength(EVIDENCE_IDS);
    expect(new Set(hit?.checkIds).size).toBe(EVIDENCE_IDS);
  });
});

describe('evidence and the security request hold no personal data (M)', () => {
  const hit = {
    rule: 'R2' as RadarRule,
    campaignId: campaignId('R2', NOW),
    count: 2,
    threshold: 2,
    windowStartMs: NOW - 7 * 24 * HOUR,
    windowEndMs: NOW,
    checkIds: [uuid(1), 'a'.repeat(64), 'olivia@example.com', '+1 555 0101', uuid(2)],
  };

  it('evidence keeps counts and check ids, and drops anything else', () => {
    const parsed = JSON.parse(campaignEvidence(hit)) as Record<string, unknown>;
    expect(parsed).toEqual({
      rule: 'R2',
      count: 2,
      threshold: 2,
      windowMinutes: 7 * 24 * 60,
      checkIds: [uuid(1), uuid(2)],
    });
  });

  it('the description names request keys and counts, never a hash, email or number', () => {
    const text = campaignDescription({
      hit,
      issueKeys: ['ITH-1', 'ITH-2'],
      lockdownUntilMs: NOW + 4 * HOUR,
    }).join('\n');
    expect(text).toContain('ITH-1, ITH-2');
    expect(text).toContain('Lockdown: on until');
    expect(text).not.toMatch(/a{64}|@|555/);
  });

  it('the label is a valid Jira label', () => {
    expect(campaignLabel('R1:500000')).toBe('countersign-campaign-r1-500000');
  });

  it('a stored campaign is read back with only valid check ids', () => {
    const view = campaignView({
      id: 'R2:1',
      rule: 'R2',
      evidence: JSON.stringify({ count: 2, checkIds: [uuid(1), 'not-an-id'] }),
      createdAtMs: NOW,
      windowStartMs: NOW - 1,
      windowEndMs: NOW,
      lockdownUntilMs: null,
      endedAtMs: null,
      demo: false,
    });
    expect(view?.checkIds).toEqual([uuid(1)]);
    expect(view?.ruleText).toBe(RULES.R2.text);
    expect(campaignView({ ...(view ?? {}), rule: 'R9', evidence: '{' } as never)).toBeNull();
  });
});

describe('phrase ids for R3 (D63)', () => {
  it('ids name the phrase, not the request, and the same words give the same id', () => {
    const a = phraseIds({ summary: 'URGENT reset', description: 'My name is Olivia.' });
    const b = phraseIds({ summary: 'urgent', description: 'reset for Max please' });
    expect(a).toEqual(b);
    expect(
      a.every((id) => id.length <= MAX_PHRASE_ID && /^[a-z_]+:\d+:[0-9a-f]{8}$/.test(id)),
    ).toBe(true);
    expect(JSON.stringify(a)).not.toMatch(/olivia|urgent/i);
  });

  it('different words of one cue type are different phrases', () => {
    const urgent = phraseIds({ summary: 'urgent', description: '' });
    const asap = phraseIds({ summary: 'asap', description: '' });
    expect(urgent).not.toEqual(asap);
  });

  it('a plain request has none', () => {
    expect(phraseIds({ summary: 'Reset my password', description: 'Locked out.' })).toEqual([]);
  });
});

describe('the campaign signal and the lockdown state (D64)', () => {
  it('adds 20 only during a lockdown', () => {
    expect(campaignSignal(true)).toMatchObject({ key: 'campaign', points: CAMPAIGN_POINTS });
    expect(campaignSignal(false).points).toBe(0);
    expect(CAMPAIGN_POINTS).toBe(20);
  });

  it('scoring a new check during a lockdown includes it', () => {
    const base = {
      creatorId: 'o',
      reporterId: 'o',
      appAccountId: 'app',
      channel: 'portal',
      createdAtMs: NOW,
      subjectTimeZone: 'UTC',
      fallbackTimeZone: 'UTC',
      privileged: null,
      nowMs: NOW,
    };
    const on = scoreRequest({ ...base, lockdown: true });
    const off = scoreRequest(base);
    expect(on.score - off.score).toBe(20);
  });

  it('a lockdown is active until its end, and garbage reads as none', () => {
    const state = {
      campaignId: 'R1:1',
      rule: 'R1' as const,
      startedAtMs: NOW,
      untilMs: NOW + HOUR,
    };
    expect(isLockdownActive(state, NOW + HOUR - 1)).toBe(true);
    expect(isLockdownActive(state, NOW + HOUR)).toBe(false);
    expect(isLockdownActive(null, NOW)).toBe(false);
    expect(readLockdown(state)).toEqual(state);
    expect(readLockdown({ ...state, rule: 'R9' })).toBeNull();
    expect(readLockdown('on')).toBeNull();
  });
});

describe('the lockdown in reconcile (D64)', () => {
  const check = (over: Partial<ReconcileCheck> = {}): ReconcileCheck => ({
    id: 'c1',
    status: 'open',
    score: 30,
    tier: 'elevated',
    tierFloor: null,
    category: 'authentication_reset',
    createdAtMs: NOW - HOUR,
    updatedAtMs: NOW - HOUR,
    ...over,
  });
  const run = (c: ReconcileCheck, lockdown: boolean, signals = [{ key: 'channel', points: 30 }]) =>
    planState({ check: c, factors: [], signals, nowMs: NOW, responseWindowMs: HOUR, lockdown });

  it('raises an open check: the campaign signal and the Critical floor (M)', () => {
    const effects = run(check(), true);
    expect(effects).toContainEqual({ kind: 'raise_signal', signal: campaignSignal(true) });
    expect(effects).toContainEqual({
      kind: 'set_score',
      score: 50,
      tier: 'critical',
      tierFloor: 'critical',
    });
  });

  it.each(['verified', 'locked', 'denied', 'withdrawn'] as const)(
    'leaves a %s check alone (M)',
    (status) => {
      const effects = run(check({ status, tier: 'elevated' }), true);
      expect(effects.some((e) => e.kind === 'raise_signal')).toBe(false);
      expect(
        effects.some(
          (e) => e.kind === 'set_score' && e.tierFloor === 'critical' && status !== 'denied',
        ),
      ).toBe(false);
    },
  );

  it('already raised: nothing more to do', () => {
    const raised = check({ score: 50, tier: 'critical', tierFloor: 'critical' });
    expect(
      run(raised, true, [
        { key: 'channel', points: 30 },
        { key: 'campaign', points: 20 },
      ]),
    ).toEqual([]);
  });

  it('when the lockdown ends, the signal, score and floor stay (M)', () => {
    const raised = check({ score: 50, tier: 'critical', tierFloor: 'critical' });
    const effects = run(raised, false, [
      { key: 'channel', points: 30 },
      { key: 'campaign', points: 20 },
    ]);
    expect(effects).toEqual([]);
  });

  it('never lowers a higher stored score (M)', () => {
    const high = check({ score: 90, tier: 'critical' });
    const effects = run(high, true);
    const set = effects.find((e) => e.kind === 'set_score');
    expect(set && set.kind === 'set_score' ? set.score : 90).toBe(90);
  });

  it('one rescore entry per check, and none for a check born raised', () => {
    const raised = check({ score: 50, tier: 'critical', tierFloor: 'critical' });
    const signals = [{ key: 'campaign', points: 20 }];
    const out = missingLedger({ check: raised, factors: [], signals, recorded: [], nowMs: NOW });
    expect(out.filter((e) => e.eventId === campaignRescoredEventId('c1'))).toHaveLength(1);
    const born = recordedKeys('c1', [
      { eventId: 'check.created:c1', eventType: 'check.created', data: { lockdown: true } },
    ]);
    expect(born.has(campaignRescoredEventId('c1'))).toBe(true);
    const again = missingLedger({
      check: raised,
      factors: [],
      signals,
      recorded: [
        { eventId: 'check.created:c1', eventType: 'check.created', data: { lockdown: true } },
      ],
      nowMs: NOW,
    });
    expect(again.some((e) => e.eventId === campaignRescoredEventId('c1'))).toBe(false);
  });
});

describe('campaign novelty (D69)', () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const hit = (ids: string[]) => ({
    rule: 'R4' as const,
    campaignId: 'R4:1',
    count: ids.length,
    threshold: 2,
    windowStartMs: 0,
    windowEndMs: 1,
    checkIds: ids,
  });

  it('new with no earlier campaign; not new when every id was seen; new with one unseen id', () => {
    expect(hasNewChecks(hit([id(1), id(2)]), [])).toBe(true);
    expect(hasNewChecks(hit([id(1), id(2)]), [[id(2), id(1)]])).toBe(false);
    expect(hasNewChecks(hit([id(1), id(2)]), [[id(1)], [id(2)]])).toBe(false);
    expect(hasNewChecks(hit([id(1), id(3)]), [[id(1), id(2)]])).toBe(true);
  });

  it('reads only check ids from stored evidence', () => {
    expect(evidenceCheckIds(JSON.stringify({ checkIds: [id(1), 'h1', 3] }))).toEqual([id(1)]);
    expect(evidenceCheckIds('not json')).toEqual([]);
    expect(evidenceCheckIds('null')).toEqual([]);
  });
});
