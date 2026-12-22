import { describe, expect, it } from 'vitest';
import {
  confirmationsToClose,
  missingLedger,
  planState,
  recordedKeys,
  REPAIR_GRACE_MS,
  type ReconcileCheck,
  type ReconcileFactor,
  type RecordedEvent,
  type StateEffect,
} from '../../src/core/reconcile';
import type { Signal } from '../../src/core/types';

const NOW = 1_800_000_000_000;
const WINDOW = 30 * 60_000;
const LONG_AGO = NOW - 10 * 60_000;

function check(over: Partial<ReconcileCheck> = {}): ReconcileCheck {
  return {
    id: 'c1',
    status: 'open',
    score: 0,
    tier: 'low',
    tierFloor: null,
    category: 'authentication_reset',
    createdAtMs: LONG_AGO,
    updatedAtMs: LONG_AGO,
    ...over,
  };
}

function factor(id: string, over: Partial<ReconcileFactor> = {}): ReconcileFactor {
  return {
    id,
    type: 'owner_check',
    status: 'awaiting_owner',
    createdAtMs: LONG_AGO,
    updatedAtMs: LONG_AGO,
    finishedAtMs: null,
    expiresAtMs: NOW + WINDOW,
    codeExpiresAtMs: null,
    codesIssued: 0,
    attempts: 0,
    confirmationIssueKey: `ITH-${id}`,
    ...over,
  };
}

const sig = (key: string, points: number): Signal => ({
  key,
  points,
  available: true,
  reason: key,
});

function plan(c: ReconcileCheck, factors: ReconcileFactor[], signals: Signal[] = []) {
  return planState({ check: c, factors, signals, nowMs: NOW, responseWindowMs: WINDOW });
}

/** Applies the planned effects to plain objects, the way the Forge layer writes them. */
function apply(
  c: ReconcileCheck,
  factors: ReconcileFactor[],
  signals: Signal[],
  effects: StateEffect[],
) {
  const next = { check: { ...c }, factors: factors.map((f) => ({ ...f })), signals: [...signals] };
  for (const e of effects) {
    if (e.kind === 'finish_factor') {
      const f = next.factors.find((x) => x.id === e.factorId && x.status === e.from);
      if (f) {
        f.status = e.to;
        f.finishedAtMs = NOW;
        f.updatedAtMs = NOW;
      }
    } else if (e.kind === 'add_signal') {
      if (!next.signals.some((s) => s.key === e.signal.key)) next.signals.push(e.signal);
    } else if (e.kind === 'raise_signal') {
      next.signals = [...next.signals.filter((s) => s.key !== e.signal.key), e.signal];
    } else if (e.kind === 'set_score') {
      Object.assign(next.check, { score: e.score, tier: e.tier, tierFloor: e.tierFloor });
    } else if (next.check.status === e.from) {
      if (e.to !== 'verified' || next.check.tier === e.tier) next.check.status = e.to;
    }
  }
  return next;
}

const kinds = (effects: StateEffect[]) => effects.map((e) => e.kind);

describe('planState: half-applied lockouts (D17, finding 5)', () => {
  it('adds the +20 signal and re-tiers when a locked factor has no signal yet', () => {
    const effects = plan(
      check({ score: 15 }),
      [factor('f1', { status: 'locked', attempts: 3 })],
      [sig('channel', 15)],
    );
    expect(effects).toContainEqual(
      expect.objectContaining({
        kind: 'add_signal',
        signal: expect.objectContaining({ key: 'lockout_1', points: 20 }),
      }),
    );
    expect(effects).toContainEqual({
      kind: 'set_score',
      score: 35,
      tier: 'elevated',
      tierFloor: null,
    });
    expect(effects.some((e) => e.kind === 'set_status')).toBe(false);
  });

  it('locks the check on the second lockout', () => {
    const effects = plan(
      check({ score: 20, tier: 'low' }),
      [
        factor('f1', { status: 'locked', attempts: 3, finishedAtMs: LONG_AGO }),
        factor('f2', { status: 'locked', attempts: 3, finishedAtMs: LONG_AGO + 1 }),
      ],
      [sig('lockout_1', 20)],
    );
    expect(effects).toContainEqual(
      expect.objectContaining({
        kind: 'add_signal',
        signal: expect.objectContaining({ key: 'lockout_2' }),
      }),
    );
    expect(effects).toContainEqual({
      kind: 'set_status',
      from: 'open',
      to: 'locked',
      tier: 'elevated',
    });
  });
});

describe('planState: verification (D15, D24)', () => {
  it('verifies a Low check whose owner check passed, at that tier', () => {
    const effects = plan(check(), [factor('f1', { status: 'passed', codesIssued: 1 })]);
    expect(effects).toEqual([{ kind: 'set_status', from: 'open', to: 'verified', tier: 'low' }]);
  });

  it('does not verify an Elevated check with one factor', () => {
    const effects = plan(
      check({ score: 30, tier: 'elevated' }),
      [factor('f1', { status: 'passed' })],
      [sig('provenance', 30)],
    );
    expect(effects).toEqual([]);
  });

  it('Q11: reopens a verified check whose tier rose above its proof', () => {
    const effects = plan(
      check({ status: 'verified', score: 15, tier: 'low' }),
      [factor('f1', { status: 'passed' }), factor('f0', { status: 'locked', attempts: 3 })],
      [sig('channel', 15)],
    );
    expect(kinds(effects)).toEqual(['add_signal', 'set_score', 'set_status']);
    expect(effects.at(-1)).toEqual({
      kind: 'set_status',
      from: 'verified',
      to: 'open',
      tier: 'elevated',
    });
  });

  it('never lowers a stored score or tier', () => {
    const effects = plan(check({ score: 65, tier: 'high' }), [], [sig('channel', 15)]);
    expect(effects).toEqual([]);
  });
});

describe('planState: "This wasn\'t me" (finding 3)', () => {
  it('a denied factor on an open check denies it at Critical', () => {
    const effects = plan(
      check({ score: 15 }),
      [factor('f1', { status: 'denied' })],
      [sig('channel', 15)],
    );
    expect(effects).toEqual([
      { kind: 'set_score', score: 15, tier: 'critical', tierFloor: 'critical' },
      { kind: 'set_status', from: 'open', to: 'denied', tier: 'critical' },
    ]);
  });

  it('a denied check with a factor still active: waits out the grace period, then voids it', () => {
    const denied = check({
      status: 'denied',
      tier: 'critical',
      tierFloor: 'critical',
      updatedAtMs: NOW - 1000,
    });
    const active = [factor('f1', { status: 'code_issued' })];
    expect(plan(denied, active)).toEqual([]);
    const later = { ...denied, updatedAtMs: NOW - REPAIR_GRACE_MS };
    expect(plan(later, active)).toEqual([
      {
        kind: 'finish_factor',
        factorId: 'f1',
        from: 'code_issued',
        to: 'void',
        reason: 'check_closed',
      },
    ]);
  });
});

describe('planState: the owner response window (D26)', () => {
  it('expires an owner check nobody answered', () => {
    const effects = plan(check(), [factor('f1', { expiresAtMs: NOW - 1 })]);
    expect(effects).toEqual([
      {
        kind: 'finish_factor',
        factorId: 'f1',
        from: 'awaiting_owner',
        to: 'expired',
        reason: 'no_response',
      },
    ]);
  });

  it('keeps it until the deadline itself has passed', () => {
    expect(plan(check(), [factor('f1', { expiresAtMs: NOW })])).toEqual([]);
  });

  it('expires a code nobody used once its window is over', () => {
    const effects = plan(check(), [
      factor('f1', {
        status: 'code_issued',
        codesIssued: 1,
        codeExpiresAtMs: NOW - WINDOW - 1,
        expiresAtMs: NOW - 1,
      }),
    ]);
    expect(effects[0]).toMatchObject({
      kind: 'finish_factor',
      to: 'expired',
      reason: 'code_not_used',
    });
  });

  it('derives the deadline for factors written before 1.1', () => {
    const old = factor('f1', { expiresAtMs: null, createdAtMs: NOW - WINDOW - 1 });
    expect(plan(check(), [old])[0]).toMatchObject({ kind: 'finish_factor', to: 'expired' });
    const lastCode = factor('f2', {
      status: 'code_issued',
      expiresAtMs: null,
      codesIssued: 3,
      codeExpiresAtMs: NOW - 1,
    });
    expect(plan(check(), [lastCode])[0]).toMatchObject({ kind: 'finish_factor', to: 'expired' });
  });
});

describe('planState is idempotent', () => {
  const cases: [string, ReconcileCheck, ReconcileFactor[], Signal[]][] = [
    ['lockout', check(), [factor('f1', { status: 'locked', attempts: 3 })], []],
    [
      'two lockouts',
      check(),
      [
        factor('f1', { status: 'locked', finishedAtMs: 1 }),
        factor('f2', { status: 'locked', finishedAtMs: 2 }),
      ],
      [],
    ],
    ['pass', check(), [factor('f1', { status: 'passed' })], []],
    ['deny', check(), [factor('f1', { status: 'denied' })], []],
    ['expiry', check(), [factor('f1', { expiresAtMs: NOW - 1 })], []],
  ];
  for (const [name, c, f, s] of cases) {
    it(`${name}: a second run after applying the effects plans nothing`, () => {
      const first = plan(c, f, s);
      expect(first.length).toBeGreaterThan(0);
      const after = apply(c, f, s, first);
      expect(plan(after.check, after.factors, after.signals)).toEqual([]);
    });
  }
});

describe('missingLedger', () => {
  const ledger = (
    c: ReconcileCheck,
    f: ReconcileFactor[],
    recorded: RecordedEvent[] = [],
    extra = {},
  ) => missingLedger({ check: c, factors: f, signals: [], recorded, nowMs: NOW, ...extra });

  it('repairs a wrong code with no entry, after the grace period, with no actor', () => {
    const f = factor('f1', { status: 'code_issued', codesIssued: 1, attempts: 2 });
    const out = ledger(
      check(),
      [f],
      [
        { eventId: 'check.created:c1', eventType: 'check.created', data: {} },
        { eventId: 'owner_check.sent:f1', eventType: 'owner_check.sent', data: { factorId: 'f1' } },
        { eventId: 'owner.confirmed:f1', eventType: 'owner.confirmed', data: { factorId: 'f1' } },
        {
          eventId: 'code.wrong:f1:1',
          eventType: 'code.wrong',
          data: { factorId: 'f1', attemptsLeft: 2 },
        },
      ],
    );
    expect(out).toEqual([
      {
        eventId: 'code.wrong:f1:2',
        eventType: 'code.wrong',
        data: { factorId: 'f1', attemptsLeft: 1, repaired: true },
        repair: true,
      },
    ]);
  });

  it('does not repair inside the grace period, so it never races the action', () => {
    const f = factor('f1', {
      status: 'code_issued',
      codesIssued: 1,
      attempts: 1,
      updatedAtMs: NOW - 5000,
    });
    const out = ledger(
      check(),
      [f],
      [{ eventId: 'check.created:c1', eventType: 'check.created', data: {} }],
    );
    expect(out.filter((e) => e.repair && e.eventId.includes('f1'))).toEqual([]);
  });

  it('recognises Phase 1 entries that had random ids', () => {
    const f = factor('f1', { status: 'code_issued', codesIssued: 1, attempts: 1 });
    const recorded: RecordedEvent[] = [
      { eventId: 'check.created:c1', eventType: 'check.created', data: {} },
      { eventId: 'uuid-1', eventType: 'owner_check.sent', data: { factorId: 'f1' } },
      { eventId: 'owner.confirmed:f1', eventType: 'owner.confirmed', data: { factorId: 'f1' } },
      { eventId: 'uuid-2', eventType: 'code.wrong', data: { factorId: 'f1', attemptsLeft: 2 } },
    ];
    expect(ledger(check(), [f], recorded)).toEqual([]);
    expect(
      recordedKeys('c1', [{ eventId: 'owner.denied:f9', eventType: 'owner.denied', data: {} }]),
    ).toContain('check.denied:c1');
  });

  it('writes the lockout entries: the repaired lock and the derived re-score', () => {
    const f = factor('f1', { status: 'locked', attempts: 3, codesIssued: 1 });
    const out = ledger(
      check({ score: 20, tier: 'low' }),
      [f],
      [
        { eventId: 'check.created:c1', eventType: 'check.created', data: {} },
        { eventId: 'owner_check.sent:f1', eventType: 'owner_check.sent', data: { factorId: 'f1' } },
        { eventId: 'owner.confirmed:f1', eventType: 'owner.confirmed', data: { factorId: 'f1' } },
        {
          eventId: 'code.wrong:f1:1',
          eventType: 'code.wrong',
          data: { factorId: 'f1', attemptsLeft: 2 },
        },
        {
          eventId: 'code.wrong:f1:2',
          eventType: 'code.wrong',
          data: { factorId: 'f1', attemptsLeft: 1 },
        },
      ],
    );
    expect(out.map((e) => [e.eventId, e.repair])).toEqual([
      ['factor.locked:f1', true],
      ['check.rescored:f1', false],
    ]);
  });

  it('a passed factor on a verified check: check.verified at its tier', () => {
    const f = factor('f1', { status: 'passed', codesIssued: 1 });
    const out = ledger(
      check({ status: 'verified' }),
      [f],
      [
        { eventId: 'check.created:c1', eventType: 'check.created', data: {} },
        { eventId: 'owner_check.sent:f1', eventType: 'owner_check.sent', data: { factorId: 'f1' } },
        { eventId: 'owner.confirmed:f1', eventType: 'owner.confirmed', data: { factorId: 'f1' } },
        { eventId: 'factor.passed:f1', eventType: 'factor.passed', data: { factorId: 'f1' } },
      ],
    );
    expect(out).toEqual([
      {
        eventId: 'check.verified:c1:low',
        eventType: 'check.verified',
        data: { tier: 'low', factors: ['owner_check'] },
        repair: false,
      },
    ]);
  });

  it('a Phase 1 check.verified entry (no tier in the id) counts, read from its data', () => {
    const out = ledger(
      check({ status: 'verified' }),
      [],
      [
        { eventId: 'check.created:c1', eventType: 'check.created', data: {} },
        { eventId: 'check.verified:c1', eventType: 'check.verified', data: { tier: 'low' } },
      ],
    );
    expect(out).toEqual([]);
  });

  it('a reopened check gets check.reopened at its new tier', () => {
    const out = ledger(
      check({ tier: 'elevated' }),
      [],
      [
        { eventId: 'check.created:c1', eventType: 'check.created', data: {} },
        { eventId: 'check.verified:c1:low', eventType: 'check.verified', data: { tier: 'low' } },
      ],
    );
    expect(out.map((e) => e.eventId)).toEqual(['check.reopened:c1:elevated']);
  });

  it('an expiry this run carries its reason; an owner_check.failed factor needs no "sent" or "voided"', () => {
    const expired = factor('f1', { status: 'expired' });
    const failed = factor('f2', { status: 'void' });
    const out = ledger(
      check(),
      [expired, failed],
      [
        { eventId: 'check.created:c1', eventType: 'check.created', data: {} },
        { eventId: 'owner_check.sent:f1', eventType: 'owner_check.sent', data: {} },
        {
          eventId: 'owner_check.failed:f2',
          eventType: 'owner_check.failed',
          data: { factorId: 'f2' },
        },
      ],
      { finishReasons: new Map([['f1', 'no_response']]) },
    );
    expect(out).toEqual([
      {
        eventId: 'factor.expired:f1',
        eventType: 'factor.expired',
        data: { factorId: 'f1', reason: 'no_response' },
        repair: false,
      },
    ]);
  });

  it('a denied check with no denial entry: repaired as owner.denied after the grace period', () => {
    const out = ledger(
      check({ status: 'denied', tier: 'critical' }),
      [factor('f1', { status: 'denied' })],
      [
        { eventId: 'check.created:c1', eventType: 'check.created', data: {} },
        { eventId: 'owner_check.sent:f1', eventType: 'owner_check.sent', data: {} },
      ],
    );
    expect(out).toEqual([
      {
        eventId: 'check.denied:c1',
        eventType: 'owner.denied',
        data: { factorId: 'f1', tier: 'critical', repaired: true },
        repair: true,
      },
    ]);
  });

  it('is empty when everything is recorded', () => {
    const f = factor('f1', { status: 'passed', codesIssued: 2, attempts: 1 });
    const recorded: RecordedEvent[] = [
      'check.created:c1',
      'owner_check.sent:f1',
      'owner.confirmed:f1',
      'code.reissued:f1:2',
      'code.wrong:f1:1',
      'factor.passed:f1',
      'check.verified:c1:low',
    ].map((eventId) => ({ eventId, eventType: eventId.split(':')[0] ?? '', data: {} }));
    expect(ledger(check({ status: 'verified' }), [f], recorded)).toEqual([]);
  });
});

describe('confirmationsToClose', () => {
  it('lists finished factors with a request that is not closed or tried yet', () => {
    const factors = [
      factor('f1', { status: 'passed' }),
      factor('f2', { status: 'awaiting_owner' }),
      factor('f3', { status: 'expired' }),
      factor('f4', { status: 'void', confirmationIssueKey: null }),
      factor('f5', { status: 'denied' }),
    ];
    const recorded: RecordedEvent[] = [
      { eventId: 'confirmation.close_failed:f5', eventType: 'confirmation.close_failed', data: {} },
    ];
    expect(confirmationsToClose('c1', factors, recorded)).toEqual([
      { factorId: 'f1', issueKey: 'ITH-f1', outcome: 'passed' },
      { factorId: 'f3', issueKey: 'ITH-f3', outcome: 'other' },
    ]);
  });
});

describe('step 4: approval factors in reconcile', () => {
  const approval = (id: string, over: Partial<ReconcileFactor> = {}): ReconcileFactor =>
    factor(id, {
      type: 'manager_approval',
      status: 'awaiting_approver',
      approverAccountId: 'max',
      ...over,
    });

  it('expires a waiting approval at its deadline, as no response', () => {
    const effects = planState({
      check: check(),
      factors: [approval('a1', { expiresAtMs: NOW - 1 })],
      signals: [],
      nowMs: NOW,
      responseWindowMs: WINDOW,
      managerOnFile: 'max',
    });
    expect(effects).toContainEqual({
      kind: 'finish_factor',
      factorId: 'a1',
      from: 'awaiting_approver',
      to: 'expired',
      reason: 'no_response',
    });
  });

  it('voids it on a closed check after the grace period', () => {
    const effects = plan(check({ status: 'withdrawn' }), [approval('a1')]);
    expect(effects).toContainEqual(
      expect.objectContaining({ factorId: 'a1', to: 'void', reason: 'check_closed' }),
    );
  });

  it('voids it when the manager on file changed (Q3), and only then', () => {
    const run = (managerOnFile: string | null | undefined) =>
      planState({
        check: check(),
        factors: [approval('a1')],
        signals: [],
        nowMs: NOW,
        responseWindowMs: WINDOW,
        managerOnFile,
      });
    expect(run('nina')).toContainEqual(
      expect.objectContaining({ factorId: 'a1', to: 'void', reason: 'manager_changed' }),
    );
    expect(run(null)).toContainEqual(expect.objectContaining({ reason: 'manager_changed' }));
    expect(run('max')).toEqual([]);
    // Not read (nothing waits, or the read failed): never voids.
    expect(run(undefined)).toEqual([]);
  });

  it('never applies the manager rule to an owner check', () => {
    const effects = planState({
      check: check(),
      factors: [factor('f1')],
      signals: [],
      nowMs: NOW,
      responseWindowMs: WINDOW,
      managerOnFile: 'nina',
    });
    expect(effects).toEqual([]);
  });

  it('denies the check when the manager rejected, with no lockout signal', () => {
    const effects = plan(check({ tier: 'elevated', score: 30 }), [
      approval('a1', { status: 'denied' }),
    ]);
    expect(effects).toContainEqual(expect.objectContaining({ kind: 'set_status', to: 'denied' }));
    expect(effects.some((e) => e.kind === 'add_signal')).toBe(false);
  });

  it('verifies a Low check on a passed manager approval alone', () => {
    const effects = plan(check(), [approval('a1', { status: 'passed' })]);
    expect(effects).toContainEqual(expect.objectContaining({ kind: 'set_status', to: 'verified' }));
  });

  it('needs a second factor at Elevated: owner check plus manager approval verifies', () => {
    const elevated = check({ tier: 'elevated', score: 30 });
    expect(
      plan(elevated, [approval('a1', { status: 'passed' })]).some((e) => e.kind === 'set_status'),
    ).toBe(false);
    expect(
      plan(elevated, [factor('f1', { status: 'passed' }), approval('a1', { status: 'passed' })]),
    ).toContainEqual(expect.objectContaining({ kind: 'set_status', to: 'verified' }));
  });

  const ledger = (
    c: ReconcileCheck,
    f: ReconcileFactor[],
    recorded: RecordedEvent[] = [],
    extra = {},
  ) => missingLedger({ check: c, factors: f, signals: [], recorded, nowMs: NOW, ...extra });

  it('derives factor.expired for an approval it expired (not lost, unlike before)', () => {
    const out = ledger(
      check(),
      [approval('a1', { status: 'expired', updatedAtMs: NOW })],
      [{ eventId: 'manager_approval.sent:a1', eventType: 'manager_approval.sent', data: {} }],
      { finishReasons: new Map([['a1', 'no_response']]) },
    );
    expect(out).toContainEqual(
      expect.objectContaining({
        eventId: 'factor.expired:a1',
        eventType: 'factor.expired',
        data: { factorId: 'a1', type: 'manager_approval', reason: 'no_response' },
        repair: false,
      }),
    );
  });

  it('derives the void with the manager-changed reason', () => {
    const out = ledger(
      check(),
      [approval('a1', { status: 'void', updatedAtMs: NOW })],
      [{ eventId: 'manager_approval.sent:a1', eventType: 'manager_approval.sent', data: {} }],
      { finishReasons: new Map([['a1', 'manager_changed']]) },
    );
    expect(out).toContainEqual(
      expect.objectContaining({
        eventId: 'factor.voided:a1',
        data: expect.objectContaining({ reason: 'The manager on file changed.' }),
      }),
    );
  });

  it('repairs a missing send and approval after the grace period', () => {
    const out = ledger(check({ status: 'verified' }), [approval('a1', { status: 'passed' })], []);
    const ids = out.map((e) => e.eventId);
    expect(ids).toContain('manager_approval.sent:a1');
    expect(ids).toContain('manager.approved:a1');
    expect(ids).not.toContain('owner_check.sent:a1');
  });

  it('repairs nothing for a send that failed', () => {
    const out = ledger(
      check(),
      [approval('a1', { status: 'void' })],
      [{ eventId: 'manager_approval.failed:a1', eventType: 'manager_approval.failed', data: {} }],
    );
    expect(out.map((e) => e.eventId)).not.toContain('manager_approval.sent:a1');
    expect(out.map((e) => e.eventId)).not.toContain('factor.voided:a1');
  });

  it('repairs a rejected check as manager.rejected, not owner.denied', () => {
    const out = ledger(check({ status: 'denied', tier: 'critical' }), [
      approval('a1', { status: 'denied' }),
    ]);
    expect(out).toContainEqual(
      expect.objectContaining({ eventId: 'manager.rejected:a1', eventType: 'manager.rejected' }),
    );
    expect(out.map((e) => e.eventType)).not.toContain('owner.denied');
  });

  it('does not repair the denial again once manager.rejected is recorded', () => {
    const out = ledger(
      check({ status: 'denied', tier: 'critical' }),
      [approval('a1', { status: 'denied' })],
      [
        { eventId: 'check.created:c1', eventType: 'check.created', data: {} },
        { eventId: 'manager_approval.sent:a1', eventType: 'manager_approval.sent', data: {} },
        {
          eventId: 'manager.rejected:a1',
          eventType: 'manager.rejected',
          data: { factorId: 'a1' },
        },
      ],
    );
    expect(out).toEqual([]);
    expect(
      recordedKeys('c1', [
        { eventId: 'manager.rejected:a1', eventType: 'manager.rejected', data: {} },
      ]),
    ).toContain('check.denied:c1');
  });

  // D60: the teammate vouch repairs under its own names.
  it('repairs a vouch as teammate_vouch.sent and teammate.approved (M)', () => {
    const out = ledger(check({ status: 'verified' }), [
      approval('v1', { type: 'teammate_vouch', status: 'passed' }),
    ]);
    const ids = out.map((e) => e.eventId);
    expect(ids).toContain('teammate_vouch.sent:v1');
    expect(ids).toContain('teammate.approved:v1');
    expect(ids).not.toContain('manager.approved:v1');
  });

  it('repairs a teammate rejection as teammate.rejected, and counts it as the denial (M)', () => {
    const out = ledger(check({ status: 'denied', tier: 'critical' }), [
      approval('v1', { type: 'teammate_vouch', status: 'denied' }),
    ]);
    expect(out).toContainEqual(
      expect.objectContaining({ eventId: 'teammate.rejected:v1', eventType: 'teammate.rejected' }),
    );
    expect(out.map((e) => e.eventType)).not.toContain('manager.rejected');
    expect(
      recordedKeys('c1', [
        { eventId: 'teammate.rejected:v1', eventType: 'teammate.rejected', data: {} },
      ]),
    ).toContain('check.denied:c1');
  });

  it('never voids a vouch because the manager on file changed', () => {
    const effects = planState({
      check: check(),
      factors: [approval('v1', { type: 'teammate_vouch', approverAccountId: 'tess' })],
      signals: [],
      nowMs: NOW,
      managerOnFile: 'nina',
    } as never);
    expect(JSON.stringify(effects)).not.toContain('manager_changed');
  });

  it('closes a finished approval request like an owner check', () => {
    const toClose = confirmationsToClose('c1', [approval('a1', { status: 'passed' })], []);
    expect(toClose).toEqual([
      expect.objectContaining({ factorId: 'a1', issueKey: 'ITH-a1', outcome: 'passed' }),
    ]);
  });
});

describe('verification applies D48: one factor resting on a fresh directory value', () => {
  const passed = (id: string, type: string) =>
    factor(id, { type, status: 'passed', confirmationIssueKey: null });
  const elevated = check({ score: 30, tier: 'elevated' });
  const rooted = [passed('m', 'manager_approval'), passed('k', 'callback')];
  const freshSignals = [
    sig('provenance', 30),
    sig('manager_recently_changed', 30),
    sig('number_recently_set', 30),
  ];

  it('a fresh manager and a fresh number never verify the check on their own', () => {
    const effects = plan(elevated, rooted, freshSignals);
    expect(effects.find((e) => e.kind === 'set_status')).toBeUndefined();
  });

  it('with an owner check as well, it verifies', () => {
    const effects = plan(elevated, [...rooted, passed('o', 'owner_check')], freshSignals);
    expect(effects).toContainEqual(expect.objectContaining({ kind: 'set_status', to: 'verified' }));
  });

  it('a verified check whose second rooted factor becomes fresh reopens', () => {
    const verified = check({ status: 'verified', score: 90, tier: 'critical' });
    const effects = plan(verified, rooted, freshSignals);
    expect(effects).toContainEqual(expect.objectContaining({ kind: 'set_status', to: 'open' }));
  });

  it('a manager changed alone still lets manager approval and a callback count', () => {
    const effects = plan(elevated, rooted, [
      sig('provenance', 30),
      sig('manager_recently_changed', 30),
    ]);
    expect(effects).toContainEqual(expect.objectContaining({ kind: 'set_status', to: 'verified' }));
  });
});

describe('"Caller can\'t sign in" is never left out of the ledger (audit B, F10)', () => {
  const MARK = LONG_AGO + 1000;

  it('a mark with no entry is repaired under the id the action uses', () => {
    const out = missingLedger({
      check: check({ cantSignInAtMs: MARK }),
      factors: [],
      signals: [],
      recorded: [{ eventId: 'check.created:c1', eventType: 'check.created', data: {} }],
      nowMs: NOW,
    });
    expect(out).toContainEqual(
      expect.objectContaining({
        eventId: `check.cant_sign_in:c1:${MARK}`,
        eventType: 'check.cant_sign_in',
        repair: true,
      }),
    );
  });

  it('a mark already recorded, or not yet past the grace period, is left alone', () => {
    const recorded: RecordedEvent[] = [
      { eventId: 'check.created:c1', eventType: 'check.created', data: {} },
      { eventId: `check.cant_sign_in:c1:${MARK}`, eventType: 'check.cant_sign_in', data: {} },
    ];
    const ids = (c: ReconcileCheck, rec: RecordedEvent[]) =>
      missingLedger({ check: c, factors: [], signals: [], recorded: rec, nowMs: NOW }).map(
        (e) => e.eventId,
      );
    expect(ids(check({ cantSignInAtMs: MARK }), recorded)).toEqual([]);
    expect(ids(check({ cantSignInAtMs: NOW - 1000 }), recorded.slice(0, 1))).toEqual([]);
    expect(ids(check({ cantSignInAtMs: null }), recorded.slice(0, 1))).toEqual([]);
  });
});
