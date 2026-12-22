import { describe, expect, it } from 'vitest';
import {
  confirmationTamperedSignal,
  directoryPresenceSignal,
  lockoutSignal,
  managerChangeSignal,
  maxTier,
  RECENT_CHANGE_DAYS,
  scoreRequest,
  STUB_SIGNALS,
  tierFor,
  tierFromScore,
  totalScore,
  type RiskFacts,
} from '../../src/core/risk';

// Wednesday 3 Dec 2025, 10:00 UTC: inside working hours in UTC.
const WEEKDAY_10_UTC = Date.UTC(2025, 11, 3, 10, 0);
// Saturday 6 Dec 2025, 10:00 UTC.
const SATURDAY_10_UTC = Date.UTC(2025, 11, 6, 10, 0);

const base: RiskFacts = {
  creatorId: 'olivia',
  reporterId: 'olivia',
  appAccountId: 'app',
  channel: 'portal',
  createdAtMs: WEEKDAY_10_UTC,
  subjectTimeZone: 'UTC',
  fallbackTimeZone: 'UTC',
  privileged: null,
};

const signal = (facts: RiskFacts, key: string) => {
  const s = scoreRequest(facts).signals.find((x) => x.key === key);
  if (!s) throw new Error(`no signal ${key}`);
  return s;
};

describe('scoreRequest', () => {
  it('scores a portal request by the requester in working hours at 0, Low', () => {
    const r = scoreRequest(base);
    expect(r.score).toBe(0);
    expect(r.tier).toBe('low');
  });

  it("adds 30 when someone else raised it on the reporter's behalf", () => {
    const s = signal({ ...base, creatorId: 'agent' }, 'provenance');
    expect(s.points).toBe(30);
    expect(s.reason).toBe('Raised by someone other than the requester, on their behalf');
  });

  it("excludes Countersign's own account from the on-behalf signal (D2)", () => {
    const s = signal({ ...base, creatorId: 'app' }, 'provenance');
    expect(s.points).toBe(0);
    expect(s.reason).toBe('Raised by Countersign itself');
  });

  it('scores 0 with a reason when creator or reporter is missing', () => {
    expect(signal({ ...base, creatorId: null }, 'provenance').points).toBe(0);
    expect(signal({ ...base, reporterId: null }, 'provenance').reason).toContain('not available');
  });

  it.each([
    ['email', 15, 'Arrived by email'],
    ['api', 10, 'Arrived through the API (includes Slack and Teams)'],
    ['portal', 0, 'Arrived through the help center'],
    ['jira', 0, 'Created in Jira by an agent'],
    ['anonymousportal', 0, 'Arrived through the help center without sign-in'],
  ])('channel %s scores %i', (channel, points, reason) => {
    const s = signal({ ...base, channel }, 'channel');
    expect(s.points).toBe(points);
    expect(s.reason).toBe(reason);
  });

  it('scores a missing channel 0 with "Request channel not available" (D19)', () => {
    const s = signal({ ...base, channel: null }, 'channel');
    expect(s.points).toBe(0);
    expect(s.reason).toBe('Request channel not available');
  });

  it('scores an unknown channel 0 and names it', () => {
    expect(signal({ ...base, channel: 'carrier-pigeon' }, 'channel').reason).toContain(
      'carrier-pigeon',
    );
  });

  it('adds 5 outside working hours', () => {
    const s = signal({ ...base, createdAtMs: SATURDAY_10_UTC }, 'timing');
    expect(s.points).toBe(5);
    expect(s.reason).toContain('outside working hours');
    expect(s.reason).toContain("requester's time zone");
  });

  it("uses the subject's zone: 10:00 UTC is 21:00 in Sydney", () => {
    const s = signal({ ...base, subjectTimeZone: 'Australia/Sydney' }, 'timing');
    expect(s.points).toBe(5);
  });

  it('falls back to the admin zone and says so', () => {
    const s = signal(
      { ...base, subjectTimeZone: null, fallbackTimeZone: 'Australia/Sydney' },
      'timing',
    );
    expect(s.points).toBe(5);
    expect(s.reason).toContain('Australia/Sydney');
    expect(s.reason).toContain('unknown');
  });

  it('scores a missing creation time 0', () => {
    expect(signal({ ...base, createdAtMs: null }, 'timing').points).toBe(0);
  });

  it('adds signals up: on behalf, by email, at the weekend = 50, Elevated', () => {
    const r = scoreRequest({
      ...base,
      creatorId: 'agent',
      channel: 'email',
      createdAtMs: SATURDAY_10_UTC,
    });
    expect(r.score).toBe(50);
    expect(r.tier).toBe('elevated');
  });

  it('returns every later-phase signal as a stub that scores 0 with "not yet available"', () => {
    const r = scoreRequest(base);
    for (const stub of STUB_SIGNALS) {
      const s = r.signals.find((x) => x.key === stub.key);
      expect(s).toBeDefined();
      expect(s?.points).toBe(0);
      expect(s?.available).toBe(false);
      expect(s?.reason).toBe(`${stub.label}: not yet available`);
    }
  });

  it('adds 20 for a person marked privileged in the directory (D38)', () => {
    const s = signal({ ...base, privileged: true }, 'privileged');
    expect(s).toMatchObject({ points: 20, available: true });
    expect(scoreRequest({ ...base, privileged: true }).score).toBe(20);
  });

  it('scores a person in the directory but not privileged 0, and says so', () => {
    expect(signal({ ...base, privileged: false }, 'privileged')).toMatchObject({
      points: 0,
      available: true,
      reason: 'Not marked privileged in the directory',
    });
  });

  it('marks the privileged signal unavailable when the person has no directory row', () => {
    const s = signal(base, 'privileged');
    expect(s).toMatchObject({ points: 0, available: false });
    expect(s.reason).toContain("isn't in the directory");
  });

  it('gives every awarded point a reason', () => {
    const r = scoreRequest({ ...base, creatorId: 'agent', channel: 'email' });
    for (const s of r.signals) expect(s.reason.length).toBeGreaterThan(0);
  });
});

describe('tiers', () => {
  it.each([
    [0, 'low'],
    [29, 'low'],
    [30, 'elevated'],
    [59, 'elevated'],
    [60, 'high'],
    [79, 'high'],
    [80, 'critical'],
    [100, 'critical'],
  ])('score %i is %s', (score, tier) => {
    expect(tierFromScore(score)).toBe(tier);
  });

  it('caps the score at 100', () => {
    expect(totalScore([{ points: 60 }, { points: 60 }])).toBe(100);
  });

  it('never lets a negative signal lower the score', () => {
    expect(totalScore([{ points: 30 }, { points: -30 }])).toBe(30);
  });

  it('lets the tier floor beat the score ("This wasn\'t me" sets Critical)', () => {
    expect(tierFor(0, 'critical')).toBe('critical');
    expect(tierFor(85, 'elevated')).toBe('critical');
    expect(tierFor(35, null)).toBe('elevated');
  });

  it('maxTier picks the higher tier', () => {
    expect(maxTier('low', 'high')).toBe('high');
    expect(maxTier('critical', 'elevated')).toBe('critical');
  });
});

describe('lockout signal (D17)', () => {
  it('adds 20 with the reason "3 wrong codes entered"', () => {
    const s = lockoutSignal(1);
    expect(s).toEqual({
      key: 'lockout_1',
      points: 20,
      available: true,
      reason: '3 wrong codes entered',
    });
  });

  it('re-tiers: a 15-point email request becomes Elevated after one lockout', () => {
    const r = scoreRequest({ ...base, channel: 'email' });
    expect(r.tier).toBe('low');
    const score = totalScore([...r.signals, lockoutSignal(1)]);
    expect(score).toBe(35);
    expect(tierFor(score, null)).toBe('elevated');
  });

  it('gives each lockout its own key, so both count', () => {
    expect(lockoutSignal(2).key).toBe('lockout_2');
    expect(totalScore([lockoutSignal(1), lockoutSignal(2)])).toBe(40);
  });
});

describe('confirmation_tampered (D29, finding 10)', () => {
  it('adds 30 points under its own key, so it is counted once', () => {
    const s = confirmationTamperedSignal();
    expect(s).toMatchObject({ key: 'confirmation_tampered', points: 30, available: true });
    expect(totalScore([s, lockoutSignal(1)])).toBe(50);
  });
});

describe('D42: a manager changed in the last 14 days', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = 1_800_000_000_000;

  it('adds +30 inside the window, naming how long ago', () => {
    const s = managerChangeSignal(NOW - 3 * DAY, NOW);
    expect(s).toMatchObject({ key: 'manager_recently_changed', points: 30, available: true });
    expect(s.reason).toBe('Manager on file changed 3 days ago');
    expect(managerChangeSignal(NOW - 1000, NOW).reason).toBe(
      'Manager on file changed in the last 24 hours',
    );
    // 23 h 59 min ago can be yesterday on the calendar, so it never says "today".
    expect(managerChangeSignal(NOW - DAY + 60_000, NOW).reason).toBe(
      'Manager on file changed in the last 24 hours',
    );
    expect(managerChangeSignal(NOW - DAY, NOW).reason).toBe('Manager on file changed 1 day ago');
  });

  it('adds nothing from day 14 on, and nothing for the initial import', () => {
    expect(managerChangeSignal(NOW - RECENT_CHANGE_DAYS * DAY, NOW).points).toBe(0);
    expect(managerChangeSignal(NOW - RECENT_CHANGE_DAYS * DAY + 1, NOW).points).toBe(30);
    const initial = managerChangeSignal(null, NOW);
    expect(initial).toMatchObject({ points: 0, available: true });
  });

  it('is unavailable, never "safe", without a directory row', () => {
    expect(managerChangeSignal(undefined, NOW)).toMatchObject({ points: 0, available: false });
    expect(managerChangeSignal(NOW, undefined)).toMatchObject({ points: 0, available: false });
  });

  it('counts in scoreRequest', () => {
    const r = scoreRequest({ ...base, privileged: false, managerSetAtMs: NOW - DAY, nowMs: NOW });
    expect(r.signals.find((s) => s.key === 'manager_recently_changed')?.points).toBe(30);
    expect(r.score).toBe(30);
    expect(scoreRequest({ ...base, managerSetAtMs: null, nowMs: NOW }).score).toBe(0);
  });
});

describe('a requester missing from the directory (D47)', () => {
  it('+30 only when the directory has rows and the requester has none', () => {
    expect(directoryPresenceSignal({ hasRows: true, hasEntry: false })).toMatchObject({
      key: 'requester_not_in_directory',
      points: 30,
      available: true,
    });
    expect(directoryPresenceSignal({ hasRows: true, hasEntry: true })).toMatchObject({
      points: 0,
      available: true,
    });
  });

  it('unavailable with an empty directory or no requester, never a free pass', () => {
    expect(directoryPresenceSignal({ hasRows: false, hasEntry: false })).toMatchObject({
      points: 0,
      available: false,
    });
    expect(directoryPresenceSignal(undefined)).toMatchObject({ points: 0, available: false });
  });

  it('D78: +30 for a help center account while the directory is empty (M)', () => {
    const empty = { hasRows: false, hasEntry: false };
    const s = directoryPresenceSignal({ ...empty, helpCenterAccount: true });
    expect(s).toMatchObject({ points: 30, available: true });
    expect(s.reason).toContain("isn't in the directory");
    expect(directoryPresenceSignal({ ...empty, helpCenterAccount: false })).toMatchObject({
      points: 0,
      available: false,
    });
    // With a directory, only the row counts, whatever the account is.
    expect(
      directoryPresenceSignal({ hasRows: true, hasEntry: true, helpCenterAccount: true }).points,
    ).toBe(0);
    const r = scoreRequest({ ...base, directory: { ...empty, helpCenterAccount: true } });
    expect(r).toMatchObject({ score: 30, tier: 'elevated' });
  });

  it('is scored with the rest: a portal request by a stranger is Elevated', () => {
    const r = scoreRequest({ ...base, directory: { hasRows: true, hasEntry: false } });
    expect(r.score).toBe(30);
    expect(r.tier).toBe('elevated');
    expect(
      signal(
        { ...base, directory: { hasRows: true, hasEntry: false } },
        'requester_not_in_directory',
      ).points,
    ).toBe(30);
    expect(scoreRequest(base).score).toBe(0);
  });
});
