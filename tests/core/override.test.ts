// D86 to D91: every rule of the two-person override (docs/BREAKGLASS-PLAN.md). Pure.
// Mutation-checked: each refusal, each binding, both end times and what a use excuses.
import { describe, expect, it } from 'vitest';
import {
  afterUnqueued,
  decideGate,
  type GateDecision,
  type StoredCheck,
} from '../../src/core/gate';
import {
  APPROVAL_WINDOW_MS,
  ASK_WINDOW_MS,
  ASKING_STALE_MS,
  canApproveOverride,
  canAskOverride,
  canOverrideCheck,
  checkOverrideReason,
  currentStatus,
  expectedOverrideEntries,
  isSeparationRefusal,
  nextOverrideSlot,
  noticesDue,
  overrideExcuses,
  overridePasses,
  overrideSecurityDescription,
  overrideSecuritySummary,
  OWNER_WAIT_MS,
  ownerAskedAtMs,
  ownerAskedText,
  ownerNoticeKey,
  ownerUsedText,
  securityUpdateText,
  tookPart,
  USE_MATCH_SLACK_MS,
  type GateOverride,
  type Override,
  type OverrideFacts,
  type OverrideStatus,
} from '../../src/core/override';
import { ownerMayStillDeny, portalActions, type PortalView } from '../../src/core/portal';
import { CATEGORIES, TIERS } from '../../src/core/types';

const NOW = 1_800_000_000_000;
const MIN = 60_000;

const facts = (over: Partial<OverrideFacts> = {}): OverrideFacts => ({
  enabled: true,
  hasSecurityProject: true,
  hasConfirmationType: true,
  checkStatus: 'open',
  category: 'authentication_reset',
  hasDeniedFactor: false,
  requestChanged: false,
  subjectAccountId: 'olivia',
  requestTypeId: '10',
  deniedRecently: false,
  ownerAskedAtMs: NOW - OWNER_WAIT_MS,
  managerAccountId: 'max',
  onePerson: false,
  nowMs: NOW,
  ...over,
});

const override = (over: Partial<Override> = {}): Override => ({
  id: 'o1',
  checkId: 'c1',
  slot: 1,
  status: 'asked',
  subjectAccountId: 'olivia',
  requestTypeId: '10',
  tier: 'elevated',
  askedByAccountId: 'ada',
  decidedByAccountId: null,
  demo: false,
  reasonLength: 30,
  securityKey: 'SEC-1',
  askedAtMs: NOW - MIN,
  askEndsAtMs: NOW + ASK_WINDOW_MS,
  decidedAtMs: null,
  endsAtMs: null,
  usedAtMs: null,
  usedEventId: null,
  usedToStatusId: null,
  ownerAskedAtMs: null,
  securityDecidedAtMs: null,
  securityUsedAtMs: null,
  ownerUsedAtMs: null,
  ...over,
});

describe('the numbers (4b, 4d)', () => {
  it('an ask waits 2 hours, an approval lasts 30 minutes, the owner gets 10', () => {
    expect([ASK_WINDOW_MS, APPROVAL_WINDOW_MS, OWNER_WAIT_MS].map((ms) => ms / MIN)).toEqual([
      120, 30, 10,
    ]);
  });
});

describe('what can be overridden (4c, 4d)', () => {
  const refusal = (over: Partial<OverrideFacts>) => {
    const v = canOverrideCheck(facts(over), 'ada');
    return v.ok ? null : v.reason;
  };

  it('an open check with missing proof can', () => {
    expect(canOverrideCheck(facts(), 'ada')).toEqual({ ok: true });
  });

  it.each([
    ['off', { enabled: false }],
    ['no_security', { hasSecurityProject: false }],
    ['no_confirmation', { hasConfirmationType: false }],
    ['denied', { checkStatus: 'denied' }],
    ['denied', { hasDeniedFactor: true }],
    ['locked', { checkStatus: 'locked' }],
    ['not_open', { checkStatus: 'withdrawn' }],
    ['not_open', { checkStatus: 'verified' }],
    ['bank_details', { category: 'money_movement' }],
    ['changed', { requestChanged: true }],
    ['no_subject', { subjectAccountId: null }],
    ['no_type', { requestTypeId: null }],
    ['denied_recently', { deniedRecently: true }],
    ['no_owner_check', { ownerAskedAtMs: null }],
    ['too_soon', { ownerAskedAtMs: NOW - OWNER_WAIT_MS + 1 }],
  ] as const)('refuses %s', (reason, over) => {
    expect(refusal(over)).toBe(reason);
  });

  it('only bank details are refused by their category', () => {
    expect(CATEGORIES.filter((category) => refusal({ category }) !== null)).toEqual([
      'money_movement',
    ]);
  });

  it('says how long is left of the ten minutes', () => {
    const v = canOverrideCheck(facts({ ownerAskedAtMs: NOW - 2.5 * MIN }), 'ada');
    expect(v).toMatchObject({ reason: 'too_soon' });
    expect(v.ok ? '' : v.message).toContain('in 8 minutes');
  });

  it('2b: an invented person skips only the ten minutes, nothing else', () => {
    const demo = (over: Partial<OverrideFacts>) => refusal({ onePerson: true, ...over });
    expect(demo({ ownerAskedAtMs: NOW })).toBeNull();
    expect(demo({ ownerAskedAtMs: null })).toBe('no_owner_check');
    expect(demo({ checkStatus: 'denied' })).toBe('denied');
    expect(demo({ deniedRecently: true })).toBe('denied_recently');
    expect(demo({ category: 'money_movement' })).toBe('bank_details');
    expect(demo({ hasSecurityProject: false })).toBe('no_security');
  });
});

describe('when the owner was really asked (4d)', () => {
  const sent = (over: object = {}) => ({
    type: 'owner_check',
    status: 'awaiting_owner' as const,
    slot: 1,
    confirmationIssueKey: 'ITH-9',
    createdAtMs: NOW - 60 * MIN,
    finishedAtMs: null,
    ...over,
  });

  it('counts an owner check with a confirmation request, whatever became of it', () => {
    for (const status of ['awaiting_owner', 'code_issued', 'expired', 'passed'] as const) {
      expect(ownerAskedAtMs([sent({ status })])).toBe(NOW - 60 * MIN);
    }
  });

  it('a failed send, a manager approval or no request at all does not count', () => {
    expect(ownerAskedAtMs([])).toBeNull();
    expect(ownerAskedAtMs([sent({ slot: null, status: 'void' })])).toBeNull();
    expect(ownerAskedAtMs([sent({ confirmationIssueKey: null })])).toBeNull();
    expect(ownerAskedAtMs([sent({ type: 'manager_approval' })])).toBeNull();
  });

  it('one cancelled before the owner had ten minutes does not count', () => {
    const createdAtMs = NOW - 60 * MIN;
    const cancelled = (after: number) =>
      ownerAskedAtMs([sent({ status: 'void', createdAtMs, finishedAtMs: createdAtMs + after })]);
    expect(cancelled(OWNER_WAIT_MS - 1)).toBeNull();
    expect(cancelled(OWNER_WAIT_MS)).toBe(createdAtMs);
    expect(ownerAskedAtMs([sent({ status: 'void', finishedAtMs: null })])).toBeNull();
  });

  it('a second owner check does not start the ten minutes again', () => {
    expect(ownerAskedAtMs([sent({ status: 'expired' }), sent({ slot: 2, createdAtMs: NOW })])).toBe(
      NOW - 60 * MIN,
    );
  });
});

describe('who may ask (question 2)', () => {
  const ask = (
    askerId: string | null,
    over: Partial<OverrideFacts> = {},
    existing: Override[] = [],
  ) => {
    const v = canAskOverride({ ...facts(over), askerId, existing });
    return v.ok ? v.slot : v.reason;
  };

  it('an agent may; the subject, the manager and nobody may not', () => {
    expect(ask('ada')).toBe(1);
    expect(ask('olivia')).toBe('asker_is_subject');
    expect(ask('max')).toBe('asker_is_manager');
    expect(ask(null)).toBe('no_account');
    expect(ask('ada', { managerAccountId: null })).toBe(1);
  });

  it('2b: one person may be the manager too, never the subject', () => {
    expect(ask('max', { onePerson: true })).toBe(1);
    expect(ask('olivia', { onePerson: true })).toBe('asker_is_subject');
  });

  it('says who may not ask before any wait or owner check, and after what nobody can override', () => {
    for (const ownerAskedAtMs of [NOW, null]) {
      expect(ask('olivia', { ownerAskedAtMs })).toBe('asker_is_subject');
      expect(ask('max', { ownerAskedAtMs })).toBe('asker_is_manager');
    }
    expect(ask('ada', { ownerAskedAtMs: NOW })).toBe('too_soon');
    // "Ask another agent" would be wrong here: nobody can.
    for (const who of ['olivia', 'max']) {
      expect(ask(who, { category: 'money_movement' })).toBe('bank_details');
      expect(ask(who, { hasDeniedFactor: true })).toBe('denied');
      expect(ask(who, { deniedRecently: true })).toBe('denied_recently');
    }
  });

  it('one at a time, two at most, and a failed ask gives its place back', () => {
    expect(ask('ada', {}, [override()])).toBe('live');
    expect(ask('ada', {}, [override({ status: 'approved', endsAtMs: NOW + 1 })])).toBe('live');
    expect(ask('ada', {}, [override({ status: 'used' })])).toBe(2);
    expect(ask('ada', {}, [override({ askEndsAtMs: NOW - 1 })])).toBe(2);
    expect(ask('ada', {}, [override({ status: 'failed', slot: null })])).toBe(1);
    expect(
      ask('ada', {}, [override({ status: 'used' }), override({ slot: 2, status: 'refused' })]),
    ).toBe('all_used');
    expect(nextOverrideSlot([{ slot: 2 }, { slot: null }])).toBe(1);
  });
});

describe('who may approve (questions 1 and 2)', () => {
  const approve = (over: Partial<Parameters<typeof canApproveOverride>[0]> = {}) => {
    const v = canApproveOverride({
      ...facts(),
      askerId: 'ada',
      approverId: 'jill',
      approverIsAdmin: true,
      creatorId: 'carl',
      reporterId: 'olivia',
      tookPart: ['ada', 'ben'],
      ...over,
    });
    return v.ok ? null : v.reason;
  };

  it('a Jira admin who is nobody else here may', () => {
    expect(approve()).toBeNull();
    expect(approve({ managerAccountId: null })).toBeNull();
  });

  it.each([
    ['not_admin', { approverIsAdmin: false }],
    ['no_account', { approverId: null }],
    ['same_person', { approverId: 'ada', tookPart: [] }],
    ['approver_is_subject', { approverId: 'olivia', reporterId: null }],
    ['approver_is_manager', { approverId: 'max' }],
    ['approver_raised_it', { approverId: 'carl' }],
    ['approver_raised_it', { approverId: 'rita', reporterId: 'rita' }],
    ['approver_took_part', { approverId: 'ben' }],
    ['asker_is_subject', { askerId: 'olivia' }],
    ['asker_is_manager', { askerId: 'max' }],
    ['no_account', { askerId: null }],
    ['denied', { checkStatus: 'denied' }],
    ['too_soon', { ownerAskedAtMs: NOW }],
  ] as const)('refuses %s', (reason, over) => {
    expect(approve(over)).toBe(reason);
  });

  it('2b: on an invented person one admin may do both, but stays an admin and never the subject', () => {
    const demo = { onePerson: true, askerId: 'ada', approverId: 'ada', creatorId: 'ada' };
    expect(approve(demo)).toBeNull();
    expect(approve({ ...demo, managerAccountId: 'ada' })).toBeNull();
    expect(approve({ ...demo, approverIsAdmin: false })).toBe('not_admin');
    expect(approve({ ...demo, approverId: 'olivia' })).toBe('approver_is_subject');
    expect(approve({ ...demo, onePerson: false })).toBe('same_person');
  });

  it('only refusals about who someone is are put on record', () => {
    expect(isSeparationRefusal('same_person')).toBe(true);
    expect(isSeparationRefusal('not_admin')).toBe(true);
    expect(isSeparationRefusal('too_soon')).toBe(false);
  });

  it('someone only asked to approve took no part; someone who answered did', () => {
    const f = (status: 'awaiting_approver' | 'passed' | 'denied' | 'expired') => ({
      status,
      sentByAccountId: 'ada',
      approverAccountId: 'tess',
    });
    expect(tookPart([f('awaiting_approver'), f('expired')])).toEqual(['ada']);
    expect(tookPart([f('passed')])).toEqual(['ada', 'tess']);
    expect(tookPart([f('denied')])).toEqual(['ada', 'tess']);
  });
});

describe('the reason (question 6)', () => {
  it('is 20 to 500 characters after trimming', () => {
    expect(checkOverrideReason(` ${'x'.repeat(20)} `)).toEqual({
      ok: true,
      reason: 'x'.repeat(20),
    });
    expect(checkOverrideReason('x'.repeat(19)).ok).toBe(false);
    expect(checkOverrideReason(' '.repeat(40)).ok).toBe(false);
    expect(checkOverrideReason('x'.repeat(501)).ok).toBe(false);
    expect(checkOverrideReason(undefined).ok).toBe(false);
  });
});

describe('the gate (4a)', () => {
  const approved = (over: Partial<GateOverride> = {}): GateOverride => ({
    id: 'o1',
    status: 'approved',
    endsAtMs: NOW + 1,
    tier: 'elevated',
    askedByAccountId: 'ada',
    subjectAccountId: 'olivia',
    requestTypeId: '10',
    check: {
      subjectAccountId: 'olivia',
      requestTypeId: '10',
      category: 'authentication_reset',
      reporterChanged: false,
      typeChanged: false,
    },
    ...over,
  });
  const passes = (
    over: Partial<GateOverride> = {},
    now: Partial<Parameters<typeof overridePasses>[1]> = {},
  ) =>
    overridePasses(approved(over), {
      nowMs: NOW,
      actorAccountId: 'ada',
      tier: 'elevated',
      ...now,
    });
  const check = (over: Partial<GateOverride['check']>) => ({
    check: { ...approved().check, ...over },
  });

  it('lets the asker through while it lasts', () => {
    expect(passes()).toBe(true);
    expect(passes({ endsAtMs: NOW })).toBe(true);
  });

  it('nothing but an approval passes, and not after its end', () => {
    for (const status of ['asking', 'asked', 'approving', 'used', 'withdrawn', 'void', '?']) {
      expect(passes({ status }), status).toBe(false);
    }
    expect(passes({ endsAtMs: NOW - 1 })).toBe(false);
    expect(passes({ endsAtMs: null })).toBe(false);
    expect(overridePasses(null, { nowMs: NOW, actorAccountId: 'ada', tier: 'low' })).toBe(false);
  });

  it('only the asker can use it, and nobody matches nobody', () => {
    expect(passes({}, { actorAccountId: 'jill' })).toBe(false);
    expect(passes({}, { actorAccountId: null })).toBe(false);
    expect(passes({ askedByAccountId: null }, { actorAccountId: null })).toBe(false);
  });

  it('it is for this person and this type, and any change or bank detail stops it', () => {
    expect(passes(check({ subjectAccountId: 'victor' }))).toBe(false);
    expect(passes({ subjectAccountId: null, ...check({ subjectAccountId: null }) })).toBe(false);
    expect(passes(check({ requestTypeId: '11' }))).toBe(false);
    expect(passes({ requestTypeId: null, ...check({ requestTypeId: null }) })).toBe(false);
    expect(passes(check({ reporterChanged: true }))).toBe(false);
    expect(passes(check({ typeChanged: true }))).toBe(false);
    expect(passes(check({ category: 'money_movement' }))).toBe(false);
  });

  it('D24: a tier above the approved one stops it, a lower one does not', () => {
    const at = TIERS.map((tier) => passes({}, { tier }));
    expect(at).toEqual([true, true, false, false]);
    expect(passes({ tier: null }, { tier: 'low' })).toBe(false);
  });

  const stored = (over: Partial<StoredCheck> = {}): StoredCheck => ({
    id: 'c1',
    status: 'open',
    tier: 'elevated',
    passedTypes: [],
    hasDeniedFactor: false,
    override: approved(),
    ...over,
  });
  const decide = (c: StoredCheck, gate: 'verified' | 'finished' = 'verified', actor = 'ada') =>
    decideGate({
      gate,
      mode: 'enforce',
      issueKey: 'ITH-1',
      storage: { ok: true, classification: { mapped: true }, check: c },
      nowMs: NOW,
      proofHours: 72,
      actorAccountId: actor,
    });

  it('passes an open check with its own reason, and only that', () => {
    expect(decide(stored())).toMatchObject({ result: true, reason: 'override' });
    expect(decide(stored(), 'verified', 'jill')).toMatchObject({ result: false });
    expect(decide(stored(), 'finished')).toMatchObject({ result: false });
  });

  it('never passes a denied, locked or withdrawn check, nor one with a denied factor', () => {
    for (const status of ['denied', 'locked', 'withdrawn'] as const) {
      expect(decide(stored({ status })).result, status).toBe(false);
    }
    expect(decide(stored({ hasDeniedFactor: true })).result).toBe(false);
  });

  it('tells nobody else that an override is waiting', () => {
    const r = decide(stored(), 'verified', 'jill');
    expect(r.errorMessage).not.toMatch(/overrid/i);
  });

  it('an override that cannot be put on record is blocked, in Enforce only', () => {
    const passed = decide(stored());
    expect(afterUnqueued(passed, 'enforce', 'ITH-1')).toMatchObject({
      result: false,
      wouldHaveBlocked: true,
    });
    expect(afterUnqueued(passed, 'monitor', 'ITH-1')).toBe(passed);
    const verified: GateDecision = { ...passed, reason: 'check_verified' };
    expect(afterUnqueued(verified, 'enforce', 'ITH-1')).toBe(verified);
  });
});

describe('its status by the clock', () => {
  it('both windows end on time, and a lost ask fails after a while', () => {
    const at = (over: Partial<Override>) => currentStatus(override(over), NOW);
    expect(at({ askEndsAtMs: NOW })).toBe('asked');
    expect(at({ askEndsAtMs: NOW - 1 })).toBe('expired');
    expect(at({ status: 'approving', askEndsAtMs: NOW - 1 })).toBe('expired');
    expect(at({ status: 'approved', endsAtMs: NOW })).toBe('approved');
    expect(at({ status: 'approved', endsAtMs: NOW - 1 })).toBe('expired');
    expect(at({ status: 'asking', askedAtMs: NOW - ASKING_STALE_MS })).toBe('asking');
    expect(at({ status: 'asking', askedAtMs: NOW - ASKING_STALE_MS - 1 })).toBe('failed');
    expect(at({ status: 'used' })).toBe('used');
  });
});

describe('what a used override excuses (D89)', () => {
  const DONE = new Set(['5', '6']);
  const USED = { usedAtMs: NOW, toStatusId: '5' };
  const excuses = (
    changes: [number, string][],
    uses: { usedAtMs: number; toStatusId: string | null }[] = [USED],
  ) =>
    overrideExcuses({
      uses,
      changes: changes.map(([atMs, toStatusId]) => ({ atMs, toStatusId })),
      doneStatusIds: DONE,
    });

  it('the first move into Done, and staying there', () => {
    expect(excuses([[NOW + 200, '5']])).toBe(true);
    expect(
      excuses([
        [NOW + 200, '5'],
        [NOW + 90 * MIN, '6'],
      ]),
    ).toBe(true);
  });

  it('a gated step before Done: the move into Done that follows', () => {
    const uses = [{ usedAtMs: NOW, toStatusId: '4' }];
    expect(
      excuses(
        [
          [NOW, '4'],
          [NOW + MIN, '5'],
        ],
        uses,
      ),
    ).toBe(true);
  });

  it('not a later reopen and completion', () => {
    expect(
      excuses([
        [NOW, '5'],
        [NOW + MIN, '3'],
        [NOW + 2 * MIN, '5'],
      ]),
    ).toBe(false);
  });

  it('nothing when the transition it let through never happened', () => {
    expect(excuses([])).toBe(false);
    expect(excuses([[NOW + USE_MATCH_SLACK_MS + 1, '5']])).toBe(false);
    expect(excuses([[NOW, '6']])).toBe(false);
    expect(excuses([[NOW, '5']], [{ usedAtMs: NOW, toStatusId: null }])).toBe(false);
    expect(excuses([[NOW, '5']], [])).toBe(false);
  });

  it('an earlier completion that was reopened does not spoil it', () => {
    expect(
      excuses([
        [NOW - 4 * MIN, '5'],
        [NOW - 3 * MIN, '3'],
        [NOW + 200, '5'],
      ]),
    ).toBe(true);
  });
});

describe('the record', () => {
  const ids = (o: Override) => expectedOverrideEntries(o).map((e) => e.eventId.split(':')[0]);
  it('names every entry a row must have', () => {
    expect(ids(override({ status: 'asking', askEndsAtMs: null }))).toEqual([]);
    expect(ids(override())).toEqual(['override.asked']);
    const past = { decidedByAccountId: 'jill', endsAtMs: NOW + 1 };
    expect(ids(override({ status: 'approved', ...past }))).toEqual([
      'override.asked',
      'override.approved',
    ]);
    expect(ids(override({ status: 'used', ...past }))).toEqual([
      'override.asked',
      'override.approved',
      'override.used',
    ]);
    expect(ids(override({ status: 'refused' }))).toEqual(['override.asked', 'override.refused']);
    expect(ids(override({ status: 'void' }))).toEqual(['override.asked', 'override.voided']);
    expect(ids(override({ status: 'failed', askEndsAtMs: null }))).toEqual(['override.failed']);
  });

  it('marks a demo, and one person who did both', () => {
    const o = override({
      status: 'approved',
      demo: true,
      decidedByAccountId: 'ada',
      endsAtMs: NOW,
    });
    const [asked, approved] = expectedOverrideEntries(o);
    expect(asked?.data).toMatchObject({ demo: true });
    expect(asked?.data).not.toHaveProperty('samePerson');
    expect(approved?.data).toMatchObject({ demo: true, samePerson: true });
    expect(expectedOverrideEntries(override())[0]?.data).not.toHaveProperty('demo');
  });

  it('the notices still owed', () => {
    expect(noticesDue(override())).toEqual(['owner_asked']);
    expect(noticesDue(override({ ownerAskedAtMs: 1 }))).toEqual([]);
    expect(noticesDue(override({ status: 'expired' }))).toEqual([]);
    expect(noticesDue(override({ status: 'refused' }))).toEqual(['security_decided']);
    expect(noticesDue(override({ status: 'used', endsAtMs: NOW, ownerAskedAtMs: 1 }))).toEqual([
      'security_decided',
      'security_used',
      'owner_used',
    ]);
  });
});

describe('the texts', () => {
  const people = ['olivia', 'ada', 'jill', 'max'];
  it('the security request says what, how risky, where and how many, and nobody by name', () => {
    const lines = overrideSecurityDescription({
      issueKey: 'ITH-7',
      category: 'authentication_reset',
      tier: 'elevated',
      score: 42,
      atMs: NOW,
      recent: 3,
      demo: false,
    }).join('\n');
    expect(lines).toContain('ITH-7');
    expect(lines).toContain('score 42');
    expect(lines).toContain('this one included: 3');
    expect(lines).toContain('internal comment');
    expect(lines).not.toContain('demonstration');
    for (const p of people) expect(lines).not.toContain(p);
  });

  it('marks a demo in the title and the text', () => {
    expect(overrideSecuritySummary('ITH-7', true)).toMatch(/^Demo: /);
    expect(overrideSecuritySummary('ITH-7', false)).not.toMatch(/demo/i);
    const input = { issueKey: 'ITH-7', category: 'other', tier: 'low', score: 0 } as const;
    expect(
      overrideSecurityDescription({ ...input, atMs: NOW, recent: null, demo: true })[0],
    ).toContain('demonstration');
  });

  it('a second use and a late "no" are marked urgent', () => {
    expect(securityUpdateText({ kind: 'reused', atMs: NOW }, 'ITH-7')).toMatch(/^URGENT/);
    expect(securityUpdateText({ kind: 'owner_denied', atMs: NOW }, 'ITH-7')).toMatch(/^URGENT/);
    expect(securityUpdateText({ kind: 'approved', endsAtMs: NOW }, 'ITH-7')).not.toMatch(/URGENT/);
  });

  it('the owner is told what, and that the button is on this page', () => {
    for (const text of [ownerAskedText, ownerUsedText]) {
      const t = text('ITH-7', 'authentication_reset');
      expect(t).toContain('ITH-7');
      expect(t).toContain("This wasn't me");
    }
  });

  it("the owner's notice goes to the newest owner check nobody voided", () => {
    const f = (key: string, createdAtMs: number, status: 'void' | 'expired' = 'expired') => ({
      type: 'owner_check',
      status,
      confirmationIssueKey: key,
      createdAtMs,
    });
    expect(ownerNoticeKey([f('ITH-1', 1), f('ITH-2', 2)])).toBe('ITH-2');
    expect(ownerNoticeKey([f('ITH-1', 1), f('ITH-2', 2, 'void')])).toBe('ITH-1');
    expect(ownerNoticeKey([f('ITH-2', 2, 'void')])).toBe('ITH-2');
    expect(ownerNoticeKey([])).toBeNull();
  });
});

describe('"This wasn\'t me" stays open once an override was asked for (D90)', () => {
  const may = (over: Partial<Parameters<typeof ownerMayStillDeny>[0]> = {}) =>
    ownerMayStillDeny({
      viewerAccountId: 'olivia',
      subjectAccountId: 'olivia',
      checkStatus: 'open',
      overrideAsked: true,
      ...over,
    });

  it('only for the owner, only with an override, and not twice', () => {
    expect(may()).toBe(true);
    expect(may({ checkStatus: 'withdrawn' })).toBe(true);
    expect(may({ viewerAccountId: 'victor' })).toBe(false);
    expect(may({ viewerAccountId: null, subjectAccountId: null })).toBe(false);
    expect(may({ overrideAsked: false })).toBe(false);
    expect(may({ checkStatus: 'denied' })).toBe(false);
  });

  it('after the owner check is over, and never a code or a second yes', () => {
    const late: PortalView[] = ['done_confirmed', 'expired', 'void', 'locked', 'closed'];
    for (const view of late) {
      expect(portalActions(view, 1, false).canDeny, view).toBe(false);
      expect(portalActions(view, 1, true), view).toEqual({
        canConfirm: false,
        canDeny: true,
        canGetNewCode: false,
      });
    }
    expect(portalActions('waiting', 1, true).canDeny).toBe(false);
    expect(portalActions('done_denied', 1, true).canDeny).toBe(false);
  });
});

it('every status is either live or ended', () => {
  const live: OverrideStatus[] = ['asking', 'asked', 'approving', 'approved'];
  for (const status of live) expect(noticesDue(override({ status }))).toContain('owner_asked');
});
