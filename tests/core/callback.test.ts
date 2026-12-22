// Step 5: the callback to the number on file. Who may reveal and record (D23, D34, decisions 4,
// 5 and 7), the panel's section, the number tag, the signals, the proof and the wording.
import { describe, expect, it } from 'vitest';
import {
  ATTESTED,
  callbackRefusalMessage,
  callbackSection,
  canRecordCallback,
  canRevealCallback,
  isLedgeredRefusal,
  MAX_CALLBACKS,
  recordedText,
  REVEAL_WINDOW_MS,
  type CallbackFacts,
  type RecordFacts,
} from '../../src/core/callback';
import { numberTag } from '../../src/core/callbackTag';
import { decideGate } from './gateHelper';
import { ledgerSummary } from '../../src/core/ledgerText';
import { CALLBACK_DENIED_MESSAGE, canStartOwnerCheck } from '../../src/core/ownerCheck';
import { factorStatusLabel, factorTypeLabel } from '../../src/core/panelView';
import { describeMissing, proofSentence, proofStatus } from '../../src/core/proof';
import { missingLedger, planState, recordedKeys } from '../../src/core/reconcile';
import {
  callbackNotOnFileSignal,
  callbackReusedSignal,
  phoneChangeSignal,
  scoreRequest,
  STUB_SIGNALS,
} from '../../src/core/risk';
import { deniedByTypes, FACTOR_STATUSES, FACTOR_TYPES } from '../../src/core/types';

const AGENT = 'agent-1';
const SUBJECT = 'olivia';
const MANAGER = 'max';
const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

const facts = (over: Partial<CallbackFacts> = {}): CallbackFacts => ({
  agentAccountId: AGENT,
  subjectAccountId: SUBJECT,
  entry: { managerAccountId: MANAGER, hasNumber: true },
  demo: false,
  checkStatus: 'open',
  factors: [],
  ...over,
});

const record = (over: Partial<RecordFacts> = {}): RecordFacts => ({
  ...facts(),
  outcome: 'confirmed',
  reveal: { numberTag: 'tag-1', atMs: NOW - 60_000 },
  currentTag: 'tag-1',
  nowMs: NOW,
  attestations: { calledNumberOnFile: true, personAsked: true },
  ...over,
});

const reason = (r: { ok: boolean } & ({ ok: true } | { ok: false; reason: string })) =>
  r.ok ? 'ok' : r.reason;

describe('canRevealCallback', () => {
  it('allows an agent on an open check with a number on file, slot 1', () => {
    expect(canRevealCallback(facts())).toEqual({ ok: true, slot: 1 });
  });

  it('refuses the subject (D23)', () => {
    expect(reason(canRevealCallback(facts({ agentAccountId: SUBJECT })))).toBe('self');
  });

  it('refuses without a caller or a subject', () => {
    expect(reason(canRevealCallback(facts({ agentAccountId: null })))).toBe('no_caller');
    expect(reason(canRevealCallback(facts({ subjectAccountId: null })))).toBe('no_subject');
  });

  it('refuses without a row, or without a number', () => {
    expect(reason(canRevealCallback(facts({ entry: null })))).toBe('no_row');
    expect(
      reason(canRevealCallback(facts({ entry: { managerAccountId: MANAGER, hasNumber: false } }))),
    ).toBe('no_number');
  });

  it('refuses the manager on file, and anyone this check asked to approve (D34, decision 5)', () => {
    expect(reason(canRevealCallback(facts({ agentAccountId: MANAGER })))).toBe('is_manager');
    const asked = facts({
      factors: [
        {
          type: 'manager_approval',
          status: 'expired',
          slot: 1,
          approverAccountId: AGENT,
        },
      ],
    });
    expect(reason(canRevealCallback(asked))).toBe('is_approver');
  });

  it('lets one judge play every part on a demo check (D23-demo), but never the subject', () => {
    expect(canRevealCallback(facts({ agentAccountId: MANAGER, demo: true })).ok).toBe(true);
    expect(reason(canRevealCallback(facts({ agentAccountId: SUBJECT, demo: true })))).toBe('self');
  });

  it.each([
    ['verified', 'check_verified'],
    ['denied', 'check_denied'],
    ['locked', 'check_locked'],
    ['withdrawn', 'check_withdrawn'],
  ] as const)('refuses a %s check', (checkStatus, why) => {
    expect(reason(canRevealCallback(facts({ checkStatus })))).toBe(why);
  });

  it('a denied factor counts even while the row still says open (finding 3)', () => {
    const f = facts({ factors: [{ type: 'owner_check', status: 'denied', slot: null }] });
    expect(reason(canRevealCallback(f))).toBe('check_denied');
  });

  it('two attempts: the second slot after one not reached, then none', () => {
    const one = [{ type: 'callback', status: 'not_reached' as const, slot: 1 }];
    expect(canRevealCallback(facts({ factors: one }))).toEqual({ ok: true, slot: 2 });
    const two = [...one, { type: 'callback', status: 'not_reached' as const, slot: 2 }];
    expect(reason(canRevealCallback(facts({ factors: two })))).toBe('all_used');
    expect(MAX_CALLBACKS).toBe(2);
  });

  it('nothing more after a confirmed callback', () => {
    const f = facts({ factors: [{ type: 'callback', status: 'passed', slot: 1 }] });
    expect(reason(canRevealCallback(f))).toBe('passed');
  });

  it("other types' slots don't use the callback's", () => {
    const f = facts({ factors: [{ type: 'manager_approval', status: 'expired', slot: 1 }] });
    expect(canRevealCallback(f)).toEqual({ ok: true, slot: 1 });
  });
});

describe('canRecordCallback', () => {
  it('records a confirmed callback with both boxes after a fresh reveal of this number', () => {
    expect(canRecordCallback(record())).toEqual({ ok: true, slot: 1 });
  });

  it('every outcome needs a reveal (decision 4)', () => {
    for (const outcome of ['confirmed', 'denied', 'not_reached'] as const) {
      expect(reason(canRecordCallback(record({ outcome, reveal: null })))).toBe('no_reveal');
    }
  });

  it('the reveal lasts one hour from atMs', () => {
    const at = (ms: number) => record({ reveal: { numberTag: 'tag-1', atMs: ms } });
    expect(canRecordCallback(at(NOW - REVEAL_WINDOW_MS)).ok).toBe(true);
    expect(reason(canRecordCallback(at(NOW - REVEAL_WINDOW_MS - 1)))).toBe('no_reveal');
    expect(reason(canRecordCallback(at(NOW + 1)))).toBe('no_reveal');
  });

  it('refuses when the number on file changed after the reveal', () => {
    expect(reason(canRecordCallback(record({ currentTag: 'tag-2' })))).toBe('number_changed');
    expect(reason(canRecordCallback(record({ currentTag: null })))).toBe('number_changed');
  });

  it('confirmed needs each attestation', () => {
    const missing = (a: RecordFacts['attestations']) =>
      reason(canRecordCallback(record({ attestations: a })));
    expect(missing({ calledNumberOnFile: false, personAsked: true })).toBe('attestation_missing');
    expect(missing({ calledNumberOnFile: true, personAsked: false })).toBe('attestation_missing');
  });

  it("didn't ask and not reached need no box (decision 7)", () => {
    const none = { calledNumberOnFile: false, personAsked: false };
    expect(canRecordCallback(record({ outcome: 'denied', attestations: none })).ok).toBe(true);
    expect(canRecordCallback(record({ outcome: 'not_reached', attestations: none })).ok).toBe(true);
  });

  it('keeps every reveal rule: the manager can record nothing, even with a reveal', () => {
    expect(reason(canRecordCallback(record({ agentAccountId: MANAGER })))).toBe('is_manager');
    expect(reason(canRecordCallback(record({ agentAccountId: SUBJECT })))).toBe('self');
  });

  it('refuses an unknown outcome', () => {
    expect(reason(canRecordCallback(record({ outcome: 'maybe' as never })))).toBe('bad_outcome');
  });
});

describe('refusals', () => {
  it('ledgers the rule-breaking ones only', () => {
    expect(isLedgeredRefusal('is_manager')).toBe(true);
    expect(isLedgeredRefusal('is_approver')).toBe(true);
    expect(isLedgeredRefusal('no_reveal')).toBe(true);
    expect(isLedgeredRefusal('number_changed')).toBe(true);
    expect(isLedgeredRefusal('passed')).toBe(false);
    expect(isLedgeredRefusal('attestation_missing')).toBe(false);
  });

  it('uses the plan wording', () => {
    expect(callbackRefusalMessage('no_number')).toBe(
      "Callback isn't available: this person has no number in the Countersign directory. A Jira admin can add one on Countersign's Configure page (Administration, Connected apps), under Directory.",
    );
    expect(callbackRefusalMessage('number_changed')).toBe(
      'The number on file changed after you revealed it. Reveal it again and call the new number.',
    );
    expect(callbackRefusalMessage('all_used')).toBe(
      'Both callback attempts for this request have been used (2 in total).',
    );
  });

  it('never names break-glass or the number', () => {
    expect(recordedText('not_reached', 0)).toMatch(/Both callback attempts are used/);
    expect(recordedText('not_reached', 1)).toMatch(/once more/);
  });
});

describe('callbackSection', () => {
  const kind = (over: Partial<CallbackFacts>) => callbackSection(facts(over)).kind;
  it('each state', () => {
    expect(kind({})).toBe('ready');
    expect(kind({ entry: null })).toBe('unavailable_no_row');
    expect(kind({ entry: { managerAccountId: null, hasNumber: false } })).toBe(
      'unavailable_no_number',
    );
    expect(kind({ agentAccountId: MANAGER })).toBe('viewer_is_manager');
    expect(kind({ factors: [{ type: 'callback', status: 'not_reached', slot: 1 }] })).toBe('retry');
    expect(
      kind({
        factors: [
          { type: 'callback', status: 'not_reached', slot: 1 },
          { type: 'callback', status: 'not_reached', slot: 2 },
        ],
      }),
    ).toBe('all_used');
    expect(kind({ factors: [{ type: 'callback', status: 'passed', slot: 1 }] })).toBe('confirmed');
    expect(kind({ factors: [{ type: 'callback', status: 'denied', slot: 1 }] })).toBe('denied');
  });

  it('counts the attempts used', () => {
    expect(
      callbackSection(facts({ factors: [{ type: 'callback', status: 'not_reached', slot: 1 }] }))
        .used,
    ).toBe(1);
  });
});

describe('numberTag', () => {
  const key = Buffer.alloc(32, 7);
  it('is 16 hex characters, stable for one check and number', () => {
    const t = numberTag(key, 'c1', 'h'.repeat(64));
    expect(t).toMatch(/^[0-9a-f]{16}$/);
    expect(numberTag(key, 'c1', 'h'.repeat(64))).toBe(t);
  });

  it('differs between checks, numbers and keys', () => {
    const t = numberTag(key, 'c1', 'h'.repeat(64));
    expect(numberTag(key, 'c2', 'h'.repeat(64))).not.toBe(t);
    expect(numberTag(key, 'c1', 'g'.repeat(64))).not.toBe(t);
    expect(numberTag(Buffer.alloc(32, 8), 'c1', 'h'.repeat(64))).not.toBe(t);
  });
});

describe('the number signals', () => {
  const phone = (
    over: Partial<{ hasNumber: boolean; setAtMs: number | null; sharedWith: number }>,
  ) => ({
    hasNumber: true,
    setAtMs: null,
    sharedWith: 0,
    ...over,
  });

  it('D41: +30 for a number set in the last 14 days; the initial import (null) is exempt', () => {
    expect(phoneChangeSignal(phone({ setAtMs: NOW - DAY }), NOW).points).toBe(30);
    expect(phoneChangeSignal(phone({ setAtMs: NOW - DAY }), NOW).reason).toBe(
      'Number on file set 1 day ago',
    );
    expect(phoneChangeSignal(phone({ setAtMs: NOW - 1000 }), NOW).reason).toBe(
      'Number on file set in the last 24 hours',
    );
    expect(phoneChangeSignal(phone({ setAtMs: NOW - 14 * DAY + 1 }), NOW).points).toBe(30);
    expect(phoneChangeSignal(phone({ setAtMs: NOW - 14 * DAY }), NOW).points).toBe(0);
    expect(phoneChangeSignal(phone({ setAtMs: null }), NOW).points).toBe(0);
  });

  it('D41: unavailable without a row; 0 without a number', () => {
    expect(phoneChangeSignal(undefined, NOW)).toMatchObject({ points: 0, available: false });
    expect(phoneChangeSignal(phone({ hasNumber: false, setAtMs: NOW }), NOW)).toMatchObject({
      points: 0,
      available: true,
    });
  });

  it('not on file: +15 only for a row without a number (decision 2)', () => {
    expect(callbackNotOnFileSignal(phone({ hasNumber: false })).points).toBe(15);
    expect(callbackNotOnFileSignal(phone({})).points).toBe(0);
    expect(callbackNotOnFileSignal(undefined)).toMatchObject({ points: 0, available: false });
  });

  it('reused: +30 when another row has the same hash; never names anyone (decision 3)', () => {
    const s = callbackReusedSignal(phone({ sharedWith: 1 }));
    expect(s).toMatchObject({ points: 30, available: true });
    expect(s.reason).toBe('Number on file is also on file for another person');
    expect(callbackReusedSignal(phone({ sharedWith: 0 })).points).toBe(0);
    expect(callbackReusedSignal(phone({ hasNumber: false, sharedWith: 3 })).points).toBe(0);
    expect(callbackReusedSignal(undefined).available).toBe(false);
  });

  it('scoreRequest scores them, and they are no longer stubs', () => {
    const r = scoreRequest({
      creatorId: SUBJECT,
      reporterId: SUBJECT,
      appAccountId: null,
      channel: 'portal',
      createdAtMs: null,
      subjectTimeZone: null,
      fallbackTimeZone: null,
      privileged: false,
      phone: phone({ setAtMs: NOW - DAY, sharedWith: 2 }),
      nowMs: NOW,
    });
    expect(r.score).toBe(60);
    expect(STUB_SIGNALS.map((s) => s.key)).not.toContain('callback_reused');
    expect(STUB_SIGNALS.map((s) => s.key)).not.toContain('callback_not_on_file');
  });
});

describe('proof with a callback (D35, D48, PLAN tiers)', () => {
  it('is a factor, never a strong one', () => {
    expect(proofStatus('low', ['callback']).met).toBe(true);
    expect(proofStatus('elevated', ['callback']).met).toBe(false);
    expect(proofStatus('high', ['callback', 'callback']).met).toBe(false);
    expect(proofStatus('critical', ['callback']).met).toBe(false);
    expect(proofStatus('high', ['owner_check', 'callback']).met).toBe(true);
    expect(proofStatus('critical', ['manager_approval', 'callback']).met).toBe(true);
  });

  it('D48: with a fresh manager and a fresh number, only the manager approval counts', () => {
    const both = ['manager_recently_changed', 'number_recently_set'];
    const s = proofStatus('elevated', ['manager_approval', 'callback'], both);
    expect(s.met).toBe(false);
    expect(s.discounted).toEqual(['callback']);
    expect(
      proofStatus('elevated', ['manager_approval', 'callback'], ['number_recently_set']).met,
    ).toBe(true);
  });

  it('names the callback in the missing text, and says when no more can be collected here', () => {
    expect(describeMissing('elevated', ['callback'])).toContain('passed: callback on file');
    expect(
      describeMissing('elevated', ['callback'], [], ['owner_check', 'callback']),
    ).not.toContain('not yet available');
    expect(describeMissing('elevated', ['callback'], [], ['callback'])).toContain(
      'Other factors are not yet available.',
    );
  });
});

describe('a denial on a callback (wording by type)', () => {
  it('deniedByTypes: owner first, then callback, then manager', () => {
    expect(deniedByTypes(['callback'])).toBe('callback');
    expect(deniedByTypes(['callback', 'manager_approval'])).toBe('callback');
    expect(deniedByTypes(['owner_check', 'callback'])).toBe('owner');
    expect(deniedByTypes(['manager_approval'])).toBe('manager');
  });

  it('the gate, the proof line and the owner-check refusal', () => {
    const d = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: 'ITH-9',
      storage: {
        ok: true,
        classification: { mapped: true },
        check: {
          id: 'c1',
          status: 'denied',
          tier: 'critical',
          passedTypes: [],
          hasDeniedFactor: true,
          deniedTypes: ['callback'],
        },
      },
    });
    expect(d.result).toBe(false);
    expect(d.errorMessage).toBe(
      "Countersign: the person said on a callback to their number on file that they didn't ask for ITH-9, so it can't be completed. Cancel it instead.",
    );
    expect(
      proofSentence({
        status: 'denied',
        tier: 'critical',
        passedTypes: [],
        hasDeniedFactor: true,
        deniedFactorType: 'callback',
      }).text,
    ).toBe(
      "Can't be verified: the person said on a callback to their number on file that they didn't ask for this. Treat the caller as a possible impersonator. The request can only be cancelled.",
    );
    expect(
      canStartOwnerCheck({
        checkStatus: 'denied',
        ownerChecksSent: 0,
        ownerFactorStatuses: [],
        deniedBy: 'callback',
      }),
    ).toEqual({ ok: false, message: CALLBACK_DENIED_MESSAGE });
  });

  it('the panel labels', () => {
    expect(factorTypeLabel('callback')).toBe('Callback');
    expect(factorStatusLabel('passed', 'callback')).toBe('Confirmed');
    expect(factorStatusLabel('denied', 'callback')).toBe("Callback: didn't ask");
    expect(factorStatusLabel('not_reached', 'callback')).toBe('Not reached');
  });
});

describe('reconcile with callbacks', () => {
  const LONG_AGO = NOW - 10 * 60_000;
  const check = {
    id: 'c1',
    status: 'open' as const,
    score: 0,
    tier: 'low' as const,
    tierFloor: null,
    category: 'authentication_reset' as const,
    createdAtMs: LONG_AGO,
    updatedAtMs: LONG_AGO,
  };
  const cb = (id: string, status: 'passed' | 'denied' | 'not_reached') => ({
    id,
    type: 'callback',
    status,
    createdAtMs: LONG_AGO,
    updatedAtMs: LONG_AGO,
    finishedAtMs: LONG_AGO,
    expiresAtMs: null,
    codeExpiresAtMs: null,
    codesIssued: 0,
    attempts: 0,
    confirmationIssueKey: null,
  });
  const plan = (factors: ReturnType<typeof cb>[], c = check) =>
    planState({ check: c, factors, signals: [], nowMs: NOW, responseWindowMs: 30 * 60_000 });

  it('a confirmed callback verifies a Low check', () => {
    expect(plan([cb('f1', 'passed')])).toContainEqual({
      kind: 'set_status',
      from: 'open',
      to: 'verified',
      tier: 'low',
    });
  });

  it('not reached never counts as proof', () => {
    expect(plan([cb('f1', 'not_reached'), cb('f2', 'not_reached')])).toEqual([]);
  });

  it("didn't ask denies the check and raises it to Critical", () => {
    const effects = plan([cb('f1', 'denied')]);
    expect(effects).toContainEqual(
      expect.objectContaining({ kind: 'set_score', tier: 'critical', tierFloor: 'critical' }),
    );
    expect(effects).toContainEqual(
      expect.objectContaining({ kind: 'set_status', from: 'open', to: 'denied' }),
    );
  });

  it('repairs the outcome entries, and the denial under its own id', () => {
    const ids = missingLedger({
      check: { ...check, status: 'denied', tier: 'critical' },
      factors: [cb('f1', 'not_reached'), cb('f2', 'denied')],
      signals: [],
      recorded: [],
      nowMs: NOW,
    }).map((e) => `${e.eventType}:${e.eventId}`);
    expect(ids).toContain('callback.not_reached:callback.not_reached:f1');
    expect(ids).toContain('callback.denied:callback.denied:f2');
    expect(ids.some((i) => i.startsWith('owner.denied'))).toBe(false);
  });

  it('a recorded callback.denied stands for check.denied', () => {
    const keys = recordedKeys('c1', [
      { eventId: 'callback.denied:f2', eventType: 'callback.denied', data: { factorId: 'f2' } },
    ]);
    expect(keys.has('check.denied:c1')).toBe(true);
  });

  it('a confirmed callback is repaired as callback.confirmed, never as a correct code', () => {
    const types = missingLedger({
      check: { ...check, status: 'verified' },
      factors: [cb('f1', 'passed')],
      signals: [],
      recorded: [],
      nowMs: NOW,
    }).map((e) => e.eventType);
    expect(types).toContain('callback.confirmed');
    expect(types).not.toContain('factor.passed');
  });
});

describe('ledger text and data', () => {
  it('labels each callback entry', () => {
    expect(ledgerSummary('callback.number_revealed', {})).toBe('Number on file revealed');
    expect(ledgerSummary('callback.confirmed', { factorId: 'f1' })).toBe(
      'Callback confirmed: the person asked for this',
    );
    expect(ledgerSummary('callback.not_reached', { factorId: 'f1' })).toBe('Callback: not reached');
    expect(ledgerSummary('callback.refused', { reason: 'no_reveal' })).toBe(
      'Refused: callback not allowed: reason no_reveal',
    );
  });

  it('the attested facts carry no digits', () => {
    expect(ATTESTED).toEqual(['called_number_on_file', 'person_asked']);
  });

  it('the types and statuses are known to the column-width lists (D54)', () => {
    expect(FACTOR_TYPES).toContain('callback');
    expect(FACTOR_STATUSES).toContain('not_reached');
  });
});
