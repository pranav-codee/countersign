import * as crypto from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  checkCode,
  CODE_TTL_MS,
  deriveInstallKey,
  generateCode,
  hashCode,
  hashesEqual,
  MAX_ATTEMPTS,
  type CodeBinding,
  type CodeState,
} from '../../src/core/codes';

vi.mock('crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('crypto')>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

// A fixed test-only key. Not a real secret.
const KEY = deriveInstallKey('test-only-secret', 'install-1');
const binding: CodeBinding = {
  checkId: 'check-1',
  factorId: 'factor-1',
  subjectAccountId: 'olivia',
};
const ISSUED_AT = 1_000_000;
const CODE = '418207';

const issued = (overrides: Partial<CodeState> = {}): CodeState => ({
  status: 'code_issued',
  codeHash: hashCode(KEY, binding, CODE),
  expiresAtMs: ISSUED_AT + CODE_TTL_MS,
  attempts: 0,
  ...overrides,
});
const hashOf = (code: string) => hashCode(KEY, binding, code);

describe('generateCode', () => {
  it('makes 6 digits, zero-padded', () => {
    expect(generateCode(() => 7)).toBe('000007');
    expect(generateCode(() => 999_999)).toBe('999999');
    expect(generateCode(crypto.randomInt)).toMatch(/^\d{6}$/);
  });

  it('asks for a value below 1,000,000 and rejects out-of-range values', () => {
    const randomInt = vi.fn(() => 5);
    generateCode(randomInt);
    expect(randomInt).toHaveBeenCalledWith(1_000_000);
    expect(() => generateCode(() => 1_000_000)).toThrow();
    expect(() => generateCode(() => -1)).toThrow();
  });
});

describe('keys and hashes', () => {
  it('derives a different install key per installation (D16)', () => {
    const other = deriveInstallKey('test-only-secret', 'install-2');
    expect(other.equals(KEY)).toBe(false);
    expect(hashCode(other, binding, CODE)).not.toBe(hashCode(KEY, binding, CODE));
  });

  it('binds the hash to the check, the factor and the subject', () => {
    const h = hashCode(KEY, binding, CODE);
    expect(hashCode(KEY, { ...binding, checkId: 'check-2' }, CODE)).not.toBe(h);
    expect(hashCode(KEY, { ...binding, factorId: 'factor-2' }, CODE)).not.toBe(h);
    expect(hashCode(KEY, { ...binding, subjectAccountId: 'mallory' }, CODE)).not.toBe(h);
  });

  it('never stores the code itself', () => {
    expect(hashCode(KEY, binding, CODE)).not.toContain(CODE);
  });

  it('compares in constant time with timingSafeEqual', () => {
    const spy = vi.mocked(crypto.timingSafeEqual);
    spy.mockClear();
    expect(hashesEqual(hashOf(CODE), hashOf(CODE))).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    checkCode(issued(), CODE, ISSUED_AT, hashOf);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('treats different-length hashes as unequal without throwing', () => {
    expect(hashesEqual('abcd', 'abcdef')).toBe(false);
    expect(hashesEqual('', '')).toBe(false);
  });
});

describe('checkCode', () => {
  it('passes the right code', () => {
    expect(checkCode(issued(), CODE, ISSUED_AT + 1000, hashOf).outcome).toBe('passed');
  });

  it('accepts the code with a space or dash, as read aloud', () => {
    expect(checkCode(issued(), '418 207', ISSUED_AT, hashOf).outcome).toBe('passed');
    expect(checkCode(issued(), '418-207', ISSUED_AT, hashOf).outcome).toBe('passed');
  });

  it('refuses reuse after a pass (single use)', () => {
    const r = checkCode(issued({ status: 'passed' }), CODE, ISSUED_AT, hashOf);
    expect(r.outcome).toBe('already_used');
  });

  it('counts a wrong code as an attempt', () => {
    const r = checkCode(issued(), '000000', ISSUED_AT, hashOf);
    expect(r).toEqual({ outcome: 'wrong', attempts: 1, attemptsLeft: 2 });
  });

  it('locks on the third wrong code', () => {
    const second = checkCode(issued({ attempts: 1 }), '111111', ISSUED_AT, hashOf);
    expect(second).toEqual({ outcome: 'wrong', attempts: 2, attemptsLeft: 1 });
    const third = checkCode(issued({ attempts: 2 }), '222222', ISSUED_AT, hashOf);
    expect(third).toEqual({ outcome: 'locked', attempts: MAX_ATTEMPTS, attemptsLeft: 0 });
  });

  it('refuses even the right code once locked', () => {
    expect(
      checkCode(issued({ status: 'locked', attempts: 3 }), CODE, ISSUED_AT, hashOf).outcome,
    ).toBe('already_locked');
    expect(checkCode(issued({ attempts: 3 }), CODE, ISSUED_AT, hashOf).outcome).toBe(
      'already_locked',
    );
  });

  it('still accepts the right code after two wrong ones', () => {
    expect(checkCode(issued({ attempts: 2 }), CODE, ISSUED_AT, hashOf).outcome).toBe('passed');
  });

  it('expires after exactly 10 minutes: valid at 10:00.000, expired at 10:00.001', () => {
    expect(checkCode(issued(), CODE, ISSUED_AT + CODE_TTL_MS, hashOf).outcome).toBe('passed');
    const late = checkCode(issued(), CODE, ISSUED_AT + CODE_TTL_MS + 1, hashOf);
    expect(late.outcome).toBe('expired');
  });

  it('does not use an attempt on an expired code', () => {
    const r = checkCode(issued({ attempts: 1 }), '000000', ISSUED_AT + CODE_TTL_MS + 1, hashOf);
    expect(r).toEqual({ outcome: 'expired', attempts: 1, attemptsLeft: 2 });
  });

  it('does not use an attempt on a malformed entry', () => {
    expect(checkCode(issued(), '12345', ISSUED_AT, hashOf).outcome).toBe('invalid_format');
    expect(checkCode(issued(), 'abcdef', ISSUED_AT, hashOf).attempts).toBe(0);
  });

  it('refuses a code for a different subject, check or factor', () => {
    const otherSubject = (c: string) =>
      hashCode(KEY, { ...binding, subjectAccountId: 'mallory' }, c);
    expect(checkCode(issued(), CODE, ISSUED_AT, otherSubject).outcome).toBe('wrong');
    const otherFactor = (c: string) => hashCode(KEY, { ...binding, factorId: 'factor-9' }, c);
    expect(checkCode(issued(), CODE, ISSUED_AT, otherFactor).outcome).toBe('wrong');
  });

  it('says not issued before the owner confirms', () => {
    const r = checkCode(
      { status: 'awaiting_owner', codeHash: null, expiresAtMs: null, attempts: 0 },
      CODE,
      ISSUED_AT,
      hashOf,
    );
    expect(r.outcome).toBe('not_issued');
  });

  it.each(['denied', 'void', 'expired'] as const)('refuses codes on a %s factor', (status) => {
    expect(checkCode(issued({ status }), CODE, ISSUED_AT, hashOf).outcome).toBe('closed');
  });
});
