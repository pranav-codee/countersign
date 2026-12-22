// D81, D82: how long a proof lasts and what spoils it. Mutation-checked.
import { describe, expect, it } from 'vitest';
import { decideGate, needsPassMarks, recordsPass } from '../../src/core/gate';
import { defaultPolicy, normalisePolicy } from '../../src/core/policy';
import {
  DEFAULT_PROOF_HOURS,
  normaliseProofHours,
  proofBlock,
  proofBlockMessage,
  proofBlockNextStep,
  proofValidUntilMs,
  type PassMarks,
} from '../../src/core/proofLife';

const HOUR = 3_600_000;
const T = 1_000_000_000_000;
const marks = (over: Partial<PassMarks> = {}): PassMarks => ({
  lastPassedAtMs: T,
  reporterChanged: false,
  typeChanged: false,
  ...over,
});

describe('proofBlock', () => {
  it('lasts exactly its hours: good at the last millisecond, expired after it', () => {
    expect(proofBlock(marks(), T + 72 * HOUR, 72)).toBeNull();
    expect(proofBlock(marks(), T + 72 * HOUR + 1, 72)).toBe('expired');
    expect(proofValidUntilMs(T, 72)).toBe(T + 72 * HOUR);
  });

  it('follows the setting', () => {
    expect(proofBlock(marks(), T + 2 * HOUR, 1)).toBe('expired');
    expect(proofBlock(marks(), T + 2 * HOUR, 3)).toBeNull();
  });

  it('a change blocks at once, whatever the age, and says which', () => {
    expect(proofBlock(marks({ reporterChanged: true }), T, 72)).toBe('reporter');
    expect(proofBlock(marks({ typeChanged: true }), T, 72)).toBe('type');
  });

  it('no time, or no marks read, counts as expired', () => {
    expect(proofBlock(marks({ lastPassedAtMs: null }), T, 72)).toBe('expired');
    expect(proofBlock(undefined, T, 72)).toBe('expired');
  });
});

describe('the setting', () => {
  it('is 72 hours unless a whole number from 1 to 720 is stored', () => {
    expect(defaultPolicy().proofHours).toBe(DEFAULT_PROOF_HOURS);
    expect(DEFAULT_PROOF_HOURS).toBe(72);
    expect(normalisePolicy({}).proofHours).toBe(72);
    for (const ok of [1, 72, 720]) expect(normaliseProofHours(ok)).toBe(ok);
    for (const bad of [0, 721, 1.5, '', 'x', null, Number.NaN, -1]) {
      expect(normaliseProofHours(bad)).toBe(72);
    }
  });
});

describe('what the gate does with it', () => {
  const storage = (m?: PassMarks, over: object = {}) => ({
    ok: true as const,
    classification: { mapped: true },
    check: {
      id: 'c1',
      status: 'verified' as const,
      tier: 'low' as const,
      passedTypes: ['owner_check'],
      hasDeniedFactor: false,
      ...(m ? { marks: m } : {}),
      ...over,
    },
  });
  const gate = (m?: PassMarks, nowMs = T, kind: 'verified' | 'finished' = 'verified') =>
    decideGate({
      gate: kind,
      mode: 'enforce',
      issueKey: 'ITH-1',
      storage: storage(m),
      nowMs,
      proofHours: 72,
    });

  it('passes a recent, unchanged proof', () => {
    expect(gate(marks())).toMatchObject({ result: true, reason: 'check_verified' });
  });

  it('blocks an old one with the way forward', () => {
    expect(gate(marks(), T + 73 * HOUR)).toMatchObject({
      result: false,
      reason: 'proof_expired',
      errorMessage:
        'Countersign: the requester of ITH-1 was verified more than 72 hours ago. Raise a new request.',
    });
  });

  it.each([
    ['reporter', { reporterChanged: true }],
    ['request type', { typeChanged: true }],
  ])('blocks when the %s changed', (what, over) => {
    expect(gate(marks(over))).toMatchObject({
      result: false,
      reason: 'request_changed',
      errorMessage: `Countersign: the ${what} of ITH-1 changed after the requester was verified. Change it back, or raise a new request.`,
    });
  });

  it('a caller that forgot to read the marks is blocked, never passed', () => {
    expect(gate(undefined)).toMatchObject({ result: false, reason: 'proof_expired' });
  });

  it('Cancel still passes a spoiled check: the request can always be closed', () => {
    expect(gate(marks({ reporterChanged: true }), T + 999 * HOUR, 'finished').result).toBe(true);
    expect(gate(undefined, T, 'finished').result).toBe(true);
  });

  it('asks for the marks only when the verified gate is about to pass', () => {
    expect(needsPassMarks('verified', storage())).toBe(true);
    expect(needsPassMarks('finished', storage())).toBe(false);
    expect(needsPassMarks('verified', storage(undefined, { status: 'open' }))).toBe(false);
    expect(needsPassMarks('verified', storage(undefined, { passedTypes: [] }))).toBe(false);
    expect(needsPassMarks('verified', storage(undefined, { hasDeniedFactor: true }))).toBe(false);
    expect(needsPassMarks('verified', { ok: false })).toBe(false);
  });

  it('records every pass on a sensitive request, and no other (C1)', () => {
    expect(recordsPass(gate(marks()))).toBe(true);
    expect(recordsPass(gate(marks(), T, 'finished'))).toBe(true);
    expect(recordsPass(gate(marks(), T + 73 * HOUR))).toBe(false);
    const monitored = decideGate({
      gate: 'verified',
      mode: 'monitor',
      issueKey: 'ITH-1',
      storage: storage(marks({ typeChanged: true })),
      nowMs: T,
      proofHours: 72,
    });
    expect(monitored).toMatchObject({ result: true, wouldHaveBlocked: true });
    expect(recordsPass(monitored)).toBe(false);
    const harmless = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: 'ITH-1',
      storage: { ok: true, classification: { mapped: false }, check: null },
      nowMs: T,
      proofHours: 72,
    });
    expect(recordsPass(harmless)).toBe(false);
  });
});

describe('the wording', () => {
  it('says one hour, not one hours', () => {
    expect(proofBlockMessage('expired', 'ITH-1', 1)).toContain('more than 1 hour ago');
  });

  it('an expired proof sends the agent to a new request', () => {
    expect(proofBlockNextStep('expired', 72)).toContain('new');
    expect(proofBlockNextStep('expired', 72)).toContain('72 hours');
  });
});
