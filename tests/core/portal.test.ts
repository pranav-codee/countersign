import { describe, expect, it } from 'vitest';
import { CODE_TTL_MS } from '../../src/core/codes';
import { portalActions, portalView, type PortalFacts } from '../../src/core/portal';

const NOW = 5_000_000;
const facts = (overrides: Partial<PortalFacts> = {}): PortalFacts => ({
  viewerAccountId: 'olivia',
  subjectAccountId: 'olivia',
  factorStatus: 'awaiting_owner',
  checkStatus: 'open',
  codeExpiresAtMs: null,
  codesIssued: 0,
  nowMs: NOW,
  ...overrides,
});

describe('portalView: the four cases of D3', () => {
  it('the subject is asked, and later sees the code state', () => {
    expect(portalView(facts())).toBe('ask');
    expect(
      portalView(
        facts({ factorStatus: 'code_issued', codeExpiresAtMs: NOW + CODE_TTL_MS, codesIssued: 1 }),
      ),
    ).toBe('code_issued');
  });

  it('anyone else, an agent included, sees "waiting"', () => {
    expect(portalView(facts({ viewerAccountId: 'agent' }))).toBe('waiting');
    expect(
      portalView(facts({ viewerAccountId: 'agent', factorStatus: 'code_issued', codesIssued: 1 })),
    ).toBe('waiting');
  });

  it('a missing viewer sees "waiting"', () => {
    expect(portalView(facts({ viewerAccountId: null }))).toBe('waiting');
    expect(portalView(facts({ viewerAccountId: '' }))).toBe('waiting');
  });

  it('a voided check shows no code to anyone', () => {
    expect(portalView(facts({ factorStatus: 'void' }))).toBe('void');
    expect(portalView(facts({ factorStatus: 'void', viewerAccountId: 'agent' }))).toBe('closed');
    expect(portalActions('void', 0)).toEqual({
      canConfirm: false,
      canDeny: false,
      canGetNewCode: false,
    });
  });
});

describe('portalView: finished and expiring states', () => {
  it.each([
    ['passed', 'done_confirmed'],
    ['denied', 'done_denied'],
    ['locked', 'locked'],
    ['expired', 'expired'],
  ] as const)('a %s factor shows %s to the subject', (factorStatus, view) => {
    expect(portalView(facts({ factorStatus }))).toBe(view);
  });

  it('others see "closed" once the factor has finished', () => {
    expect(portalView(facts({ viewerAccountId: 'agent', factorStatus: 'passed' }))).toBe('closed');
  });

  it('an expired code offers a new one while codes remain', () => {
    const f = facts({ factorStatus: 'code_issued', codeExpiresAtMs: NOW - 1, codesIssued: 1 });
    expect(portalView(f)).toBe('code_expired');
    expect(portalActions('code_expired', 1).canGetNewCode).toBe(true);
  });

  it('after the third code expires, the factor is expired', () => {
    const f = facts({ factorStatus: 'code_issued', codeExpiresAtMs: NOW - 1, codesIssued: 3 });
    expect(portalView(f)).toBe('expired');
  });

  it('a withdrawn check closes an active factor for everyone', () => {
    expect(portalView(facts({ checkStatus: 'withdrawn' }))).toBe('closed');
    expect(portalView(facts({ checkStatus: 'withdrawn', viewerAccountId: 'agent' }))).toBe(
      'closed',
    );
  });
});

describe('portalActions', () => {
  it('lets the subject confirm only when asked', () => {
    expect(portalActions('ask', 0)).toEqual({
      canConfirm: true,
      canDeny: true,
      canGetNewCode: false,
    });
  });

  it('lets the subject deny until the code is used', () => {
    expect(portalActions('code_issued', 1).canDeny).toBe(true);
    expect(portalActions('done_confirmed', 1).canDeny).toBe(false);
  });

  it('allows at most three codes per factor', () => {
    expect(portalActions('code_issued', 2).canGetNewCode).toBe(true);
    expect(portalActions('code_issued', 3).canGetNewCode).toBe(false);
  });

  it('gives "waiting" viewers no actions', () => {
    expect(portalActions('waiting', 0)).toEqual({
      canConfirm: false,
      canDeny: false,
      canGetNewCode: false,
    });
  });
});

describe('the response window in the view (D26, audit finding 8)', () => {
  it('past the factor deadline, nothing is offered even before reconcile has run', () => {
    expect(portalView(facts({ expiresAtMs: NOW - 1 }))).toBe('expired');
    expect(
      portalView(
        facts({
          factorStatus: 'code_issued',
          codeExpiresAtMs: NOW + CODE_TTL_MS,
          codesIssued: 1,
          expiresAtMs: NOW - 1,
        }),
      ),
    ).toBe('expired');
  });

  it('at the deadline, or with no deadline, the owner is still asked', () => {
    expect(portalView(facts({ expiresAtMs: NOW }))).toBe('ask');
    expect(portalView(facts({ expiresAtMs: null }))).toBe('ask');
  });
});
