// D68: step 12's people are fictional, the directory rows follow the judge rules, and the
// scenarios run lockout first. Mutation-checked: the judge given a manager or a privileged flag,
// the judge as their own manager, or a row for an account the setup doesn't own, fails here.
import { describe, expect, it } from 'vitest';
import {
  allowedDemoAccounts,
  DEMO_PEOPLE,
  DEMO_SCENARIOS,
  demoDirectoryRows,
  demoRaiseRefusedText,
  FRESH_NUMBER_AGE_MS,
  FRESH_NUMBER_KEY,
  JUDGE_PHONE,
  pickRequestType,
  SEAT_PHONE,
} from '../../src/core/demoData';
import { normalisePhone } from '../../src/core/phone';

const NOW = Date.UTC(2026, 11, 14, 12);
const JUDGE = 'judge-account';
const ids = new Map(DEMO_PEOPLE.map((p, i) => [p.key, `person-${i + 1}`]));
const rows = (seatId: string | null = null, peopleIds = ids, judgeId = JUDGE) =>
  demoDirectoryRows({ peopleIds, judgeId, seatId, nowMs: NOW });

describe('the people are fictional', () => {
  it('eight people, example.com addresses only', () => {
    expect(DEMO_PEOPLE).toHaveLength(8);
    expect(DEMO_PEOPLE.every((p) => /^[a-z]+\.[a-z]+@example\.com$/.test(p.email))).toBe(true);
  });

  it('every number is in the fictional 555-0100 to 555-0199 range', () => {
    for (const phone of [...DEMO_PEOPLE.map((p) => p.phone), JUDGE_PHONE, SEAT_PHONE]) {
      const n = normalisePhone(phone);
      expect(n.ok).toBe(true);
      if (n.ok) expect(n.e164).toMatch(/^\+1\d{3}55501\d{2}$/);
    }
    expect(new Set(DEMO_PEOPLE.map((p) => p.phone)).size).toBe(8);
  });
});

describe('demoDirectoryRows', () => {
  it('the judge has exactly one row: not privileged, 555-0100, no manager (M)', () => {
    const judge = rows().filter((r) => r.accountId === JUDGE);
    expect(judge).toEqual([
      {
        accountId: JUDGE,
        managerAccountId: null,
        phone: JUDGE_PHONE,
        privileged: false,
        phoneSetAtMs: null,
      },
    ]);
  });

  it('the seat is the judge by default: no second row', () => {
    expect(rows(JUDGE).filter((r) => r.accountId === JUDGE)).toHaveLength(1);
    expect(rows(null).some((r) => r.phone === SEAT_PHONE)).toBe(false);
  });

  it('a different seat gets 555-0109, the judge as manager, not privileged', () => {
    expect(rows('seat-account').find((r) => r.accountId === 'seat-account')).toEqual({
      accountId: 'seat-account',
      managerAccountId: JUDGE,
      phone: SEAT_PHONE,
      privileged: false,
      phoneSetAtMs: null,
    });
  });

  it('nobody is ever their own manager, even if the judge is also a demo person (M)', () => {
    const clash = new Map(ids);
    clash.set('dana', JUDGE);
    const all = rows(null, clash);
    expect(all.every((r) => r.managerAccountId !== r.accountId)).toBe(true);
    expect(all.filter((r) => r.accountId === JUDGE)).toHaveLength(1);
    expect(all.find((r) => r.accountId === JUDGE)?.managerAccountId).toBeNull();
  });

  it('the lockout person has the judge as manager; the fresh number was set 3 days ago', () => {
    const all = rows();
    expect(all.find((r) => r.accountId === ids.get('dana'))?.managerAccountId).toBe(JUDGE);
    expect(all.find((r) => r.accountId === ids.get(FRESH_NUMBER_KEY))?.phoneSetAtMs).toBe(
      NOW - FRESH_NUMBER_AGE_MS,
    );
    expect(all.filter((r) => r.phoneSetAtMs !== null)).toHaveLength(1);
  });

  it('writes only the people it has ids for, the judge and the seat (M)', () => {
    const some = new Map([['dana', 'person-1']]);
    const allowed = allowedDemoAccounts({
      peopleIds: some,
      judgeId: JUDGE,
      seatId: 'seat-account',
    });
    const out = rows('seat-account', some);
    expect(out.map((r) => r.accountId).sort()).toEqual([JUDGE, 'person-1', 'seat-account'].sort());
    expect(out.every((r) => allowed.has(r.accountId))).toBe(true);
    expect(allowed.has('olivia')).toBe(false);
  });
});

describe('the scenarios', () => {
  it('lockout first, then the owner seat, the AI agent and the fresh number', () => {
    expect(DEMO_SCENARIOS.map((s) => s.key)).toEqual([
      'lockout',
      'owner_seat',
      'ai_agent',
      'fresh_number',
    ]);
  });

  it('only the owner-seat scenario sends the owner check, and its subject is the seat', () => {
    expect(DEMO_SCENARIOS.filter((s) => s.sendOwnerCheck).map((s) => s.key)).toEqual([
      'owner_seat',
    ]);
    expect(DEMO_SCENARIOS.find((s) => s.key === 'owner_seat')?.subject).toBe('seat');
  });

  it('the texts name no real person and hold no email or number', () => {
    const text = JSON.stringify(DEMO_SCENARIOS);
    expect(text).not.toMatch(/@|\d{3}[ -]?\d{4}|olivia|max/i);
  });

  it("a refused raise shows the status, JSM's key and Jira's reason, or says there is none", () => {
    expect(
      demoRaiseRefusedText('Lockout', { status: 401, i18nKey: 'sd.some.key', message: 'No role.' }),
    ).toBe(
      "Lockout: Jira refused to raise this request (HTTP 401, sd.some.key). Jira's reason: No role.",
    );
    expect(demoRaiseRefusedText('Lockout', { status: 403, i18nKey: null, message: null })).toBe(
      'Lockout: Jira refused to raise this request (HTTP 403). Jira gave no reason.',
    );
  });

  it('picks a mapped type of the scenario category, else any mapped type, else none', () => {
    const mapped = [
      { requestTypeId: '1', category: 'access_grant' as const },
      { requestTypeId: '2', category: 'money_movement' as const },
    ];
    expect(pickRequestType(mapped, ['money_movement'])?.requestTypeId).toBe('2');
    expect(pickRequestType(mapped, ['authentication_reset'])?.requestTypeId).toBe('1');
    expect(pickRequestType([], ['authentication_reset'])).toBeNull();
  });
});
