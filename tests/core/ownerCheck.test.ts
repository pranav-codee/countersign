import { describe, expect, it } from 'vitest';
import {
  nextOwnerSlot,
  awaitingDeadline,
  canCancelOwnerCheck,
  canStartOwnerCheck,
  checkReason,
  codeIssuedDeadline,
  DENIED_MESSAGE,
  factorDeadline,
  lockoutMessage,
  ownerCheckRequestText,
} from '../../src/core/ownerCheck';

describe('canStartOwnerCheck after a denial (finding 3)', () => {
  it('refuses when any owner check was denied, even if the check row still says open', () => {
    const r = canStartOwnerCheck({
      checkStatus: 'open',
      ownerChecksSent: 1,
      ownerFactorStatuses: ['denied'],
    });
    expect(r).toEqual({ ok: false, message: DENIED_MESSAGE });
  });

  it('still allows the second owner check after an expiry', () => {
    expect(
      canStartOwnerCheck({
        checkStatus: 'open',
        ownerChecksSent: 1,
        ownerFactorStatuses: ['expired'],
      }).ok,
    ).toBe(true);
  });
});

describe('canCancelOwnerCheck (D26)', () => {
  it('allows cancelling a waiting owner check on an open check', () => {
    expect(
      canCancelOwnerCheck({ checkStatus: 'open', ownerFactorStatuses: ['awaiting_owner'] }).ok,
    ).toBe(true);
    expect(
      canCancelOwnerCheck({ checkStatus: 'open', ownerFactorStatuses: ['code_issued'] }).ok,
    ).toBe(true);
  });

  it('refuses with nothing waiting, or on a closed check', () => {
    expect(canCancelOwnerCheck({ checkStatus: 'open', ownerFactorStatuses: ['expired'] }).ok).toBe(
      false,
    );
    expect(
      canCancelOwnerCheck({ checkStatus: 'verified', ownerFactorStatuses: ['awaiting_owner'] }).ok,
    ).toBe(false);
  });
});

describe('checkReason', () => {
  it('trims and bounds the reason', () => {
    expect(checkReason('  no answer from the owner  ')).toEqual({
      ok: true,
      reason: 'no answer from the owner',
    });
    expect(checkReason('  abc ').ok).toBe(false);
    expect(checkReason('x'.repeat(501)).ok).toBe(false);
    expect(checkReason(42).ok).toBe(false);
  });
});

describe('deadlines (D26)', () => {
  const WINDOW = 30 * 60_000;
  it('gives the owner the window after sending, and again after each code', () => {
    expect(awaitingDeadline(1000, WINDOW)).toBe(1000 + WINDOW);
    expect(codeIssuedDeadline(5000, 1, WINDOW)).toBe(5000 + WINDOW);
    expect(codeIssuedDeadline(5000, 2, WINDOW)).toBe(5000 + WINDOW);
  });

  it('ends with the last code allowed', () => {
    expect(codeIssuedDeadline(5000, 3, WINDOW)).toBe(5000);
  });

  it('uses a stored deadline, and none for a finished factor', () => {
    const base = { createdAtMs: 0, codeExpiresAtMs: null, codesIssued: 0 };
    expect(factorDeadline({ ...base, status: 'awaiting_owner', expiresAtMs: 77 }, WINDOW)).toBe(77);
    expect(factorDeadline({ ...base, status: 'passed', expiresAtMs: 77 }, WINDOW)).toBeNull();
    expect(factorDeadline({ ...base, status: 'awaiting_owner', expiresAtMs: null }, WINDOW)).toBe(
      WINDOW,
    );
  });
});

describe('a locked check points to withdraw and cancel (1.1.3)', () => {
  it('refuses a start with the next step, not a promise of anything unbuilt', () => {
    const r = canStartOwnerCheck({
      checkStatus: 'locked',
      ownerChecksSent: 2,
      ownerFactorStatuses: ['locked', 'locked'],
    });
    expect(r).toEqual({
      ok: false,
      message:
        'The check is locked after two lockouts. Withdraw the check with a reason, then cancel the request.',
    });
  });
});

describe('lockoutMessage (1.1.3)', () => {
  it('names the tier and score the check has now, whatever they are', () => {
    // A portal request locked twice: two +20 lockouts on a score of 0.
    const elevated = lockoutMessage({ checkLocked: true, tier: 'elevated', score: 40 });
    expect(elevated).toContain('It is now Elevated (40).');
    expect(elevated).not.toContain('Critical');
    expect(lockoutMessage({ checkLocked: true, tier: 'critical', score: 85 })).toContain(
      'It is now Critical (85).',
    );
  });

  it('on the second lockout, says the whole check is locked and what to do', () => {
    const m = lockoutMessage({ checkLocked: true, tier: 'high', score: 65 });
    expect(m).toContain('so is the whole check (second lockout)');
    expect(m).toContain('Withdraw the check with a reason, then cancel the request.');
    expect(m.toLowerCase()).not.toContain('break-glass');
  });

  it('on the first lockout, offers the one owner check left', () => {
    const m = lockoutMessage({ checkLocked: false, tier: 'elevated', score: 30 });
    expect(m).toBe(
      '3 wrong codes: this owner check is locked. +20 risk points; the request is now Elevated (30). You may send one more owner check.',
    );
  });
});

describe('ownerCheckRequestText', () => {
  it('names the original request and never carries a code', () => {
    expect(ownerCheckRequestText('ITH-22')).toEqual({
      summary: 'Confirm your help desk request ITH-22',
      field:
        'Countersign asks you to confirm help desk request ITH-22. Open this request in the help center to answer.',
    });
  });
});

describe('nextOwnerSlot (audit finding 9)', () => {
  const owner = (slot: number | null) => ({ type: 'owner_check', slot });

  it('takes the first free slot of the two', () => {
    expect(nextOwnerSlot([])).toBe(1);
    expect(nextOwnerSlot([owner(1)])).toBe(2);
    expect(nextOwnerSlot([owner(2)])).toBe(1);
  });

  it('has none left when both are held', () => {
    expect(nextOwnerSlot([owner(1), owner(2)])).toBeNull();
  });

  it('ignores released slots, rows from before slots, and approvals', () => {
    expect(nextOwnerSlot([owner(null), owner(null), { type: 'manager_approval', slot: 1 }])).toBe(
      1,
    );
  });
});
