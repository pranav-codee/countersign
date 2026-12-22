import { describe, expect, it } from 'vitest';
import { canStartOwnerCheck, lockoutEffect, MAX_OWNER_CHECKS } from '../../src/core/ownerCheck';
import { canActAsVerifier, SELF_VERIFY_MESSAGE } from '../../src/core/verifier';

describe('canActAsVerifier (D23)', () => {
  it('refuses an agent verifying their own request', () => {
    expect(canActAsVerifier('agent-a', 'agent-a')).toEqual({
      ok: false,
      reason: 'self',
      message: SELF_VERIFY_MESSAGE,
    });
  });

  it('refuses an agent who is the subject of a request raised on their behalf', () => {
    // A colleague raised the request for agent-b; agent-b is the stored subject.
    const subject = 'agent-b';
    expect(canActAsVerifier('agent-b', subject).ok).toBe(false);
  });

  it('allows a different agent', () => {
    expect(canActAsVerifier('agent-a', 'olivia')).toEqual({ ok: true });
  });

  it('refuses when the caller is unknown', () => {
    expect(canActAsVerifier(null, 'olivia')).toMatchObject({ ok: false, reason: 'no_caller' });
    expect(canActAsVerifier('', 'olivia')).toMatchObject({ ok: false, reason: 'no_caller' });
  });

  it('refuses when the check has no subject', () => {
    expect(canActAsVerifier('agent-a', null)).toMatchObject({ ok: false, reason: 'no_subject' });
  });

  it('uses the exact message', () => {
    expect(SELF_VERIFY_MESSAGE).toBe("You can't verify your own request. Ask another agent.");
  });
});

describe('canStartOwnerCheck', () => {
  const open = { checkStatus: 'open' as const, ownerChecksSent: 0, ownerFactorStatuses: [] };

  it('allows the first owner check', () => {
    expect(canStartOwnerCheck(open).ok).toBe(true);
  });

  it('refuses while one is waiting', () => {
    expect(
      canStartOwnerCheck({ ...open, ownerChecksSent: 1, ownerFactorStatuses: ['awaiting_owner'] })
        .ok,
    ).toBe(false);
    expect(
      canStartOwnerCheck({ ...open, ownerChecksSent: 1, ownerFactorStatuses: ['code_issued'] }).ok,
    ).toBe(false);
  });

  it('allows a second owner check after a lockout, but not a third (D17)', () => {
    expect(
      canStartOwnerCheck({ ...open, ownerChecksSent: 1, ownerFactorStatuses: ['locked'] }).ok,
    ).toBe(true);
    const third = canStartOwnerCheck({
      ...open,
      ownerChecksSent: MAX_OWNER_CHECKS,
      ownerFactorStatuses: ['locked', 'expired'],
    });
    expect(third.ok).toBe(false);
  });

  it.each(['verified', 'denied', 'locked', 'withdrawn'] as const)(
    'refuses on a %s check',
    (checkStatus) => {
      expect(canStartOwnerCheck({ ...open, checkStatus }).ok).toBe(false);
    },
  );

  it('refuses after the owner check passed', () => {
    expect(
      canStartOwnerCheck({ ...open, ownerChecksSent: 1, ownerFactorStatuses: ['passed'] }).ok,
    ).toBe(false);
  });
});

describe('lockoutEffect (D17)', () => {
  it('the first lockout adds 20 points and leaves the check open', () => {
    const e = lockoutEffect(1);
    expect(e.signal.points).toBe(20);
    expect(e.lockCheck).toBe(false);
  });

  it('the second lockout locks the check', () => {
    expect(lockoutEffect(2).lockCheck).toBe(true);
  });
});
