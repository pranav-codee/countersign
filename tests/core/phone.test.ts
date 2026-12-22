import { randomBytes } from 'node:crypto';
import { readablePhone } from '../../src/core/phoneText';
import { describe, expect, it } from 'vitest';
import { deriveSubkey } from '../../src/core/keys';
import {
  decryptPhone,
  encryptPhone,
  hashPhone,
  maskPhone,
  normalisePhone,
} from '../../src/core/phone';

// Test-only keys and fictional 555-01xx numbers.
const ENC = deriveSubkey('test-only-secret-that-is-long-enough-0123456789', 'i1', 'phoneEncrypt');
const HASH = deriveSubkey('test-only-secret-that-is-long-enough-0123456789', 'i1', 'phoneHash');
const NUMBER = '+12025550143';

describe('normalisePhone', () => {
  it.each([
    ['+1 202 555 0143', '+12025550143'],
    ['+1 (202) 555-0143', '+12025550143'],
    ['+1.202.555.0143', '+12025550143'],
    ['0044 20 7946 0018', '+442079460018'],
    ['  +442079460018 ', '+442079460018'],
  ])('reads %s as %s', (input, e164) => {
    expect(normalisePhone(input)).toEqual({ ok: true, e164 });
  });

  it.each([
    ['', 'empty'],
    ['202 555 0143', 'country code'],
    ['+1 202 555 CALL', 'characters other than digits'],
    ['+1 202+555', 'must come first'],
    ['+0 202 555 0143', 'never starts with 0'],
    ['+1 2025', '8 to 15 digits'],
    ['+1 2025 5501 4399 999', '8 to 15 digits'],
  ])('refuses %j (%s)', (input, phrase) => {
    const r = normalisePhone(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain(phrase);
  });

  it('never repeats the number in its reason', () => {
    const r = normalisePhone('202 555 0199');
    if (r.ok) throw new Error('expected a refusal');
    expect(r.reason).not.toContain('0199');
  });
});

describe('maskPhone', () => {
  it('shows only the last two digits', () => {
    expect(maskPhone(NUMBER)).toBe('•••• 43');
    expect(maskPhone(NUMBER)).not.toContain('0143');
  });
});

describe('hashPhone', () => {
  it('is the same for the same number and key, and different otherwise', () => {
    expect(hashPhone(HASH, NUMBER)).toBe(hashPhone(HASH, NUMBER));
    expect(hashPhone(HASH, NUMBER)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashPhone(HASH, '+12025550178')).not.toBe(hashPhone(HASH, NUMBER));
    expect(hashPhone(ENC, NUMBER)).not.toBe(hashPhone(HASH, NUMBER));
  });
});

describe('encryptPhone and decryptPhone', () => {
  it('round-trips, with a fresh IV each time', () => {
    const a = encryptPhone(ENC, 'olivia', NUMBER, randomBytes);
    const b = encryptPhone(ENC, 'olivia', NUMBER, randomBytes);
    expect(a).not.toBe(b);
    expect(a).not.toContain('0143');
    expect(decryptPhone(ENC, 'olivia', a)).toBe(NUMBER);
    expect(decryptPhone(ENC, 'olivia', b)).toBe(NUMBER);
  });

  it("won't decrypt a number moved to another person's row", () => {
    const blob = encryptPhone(ENC, 'olivia', NUMBER, randomBytes);
    expect(() => decryptPhone(ENC, 'mallory', blob)).toThrow();
  });

  it('detects a changed ciphertext', () => {
    const blob = encryptPhone(ENC, 'olivia', NUMBER, randomBytes);
    const parts = blob.split('.');
    const body = Buffer.from(parts[2] ?? '', 'base64url');
    body[0] = (body[0] ?? 0) ^ 1;
    parts[2] = body.toString('base64url');
    expect(() => decryptPhone(ENC, 'olivia', parts.join('.'))).toThrow();
  });

  it("won't decrypt with another key, or an unknown format", () => {
    const blob = encryptPhone(ENC, 'olivia', NUMBER, randomBytes);
    expect(() => decryptPhone(HASH, 'olivia', blob)).toThrow();
    expect(() => decryptPhone(ENC, 'olivia', `v9${blob.slice(2)}`)).toThrow('format');
  });
});

describe('readablePhone', () => {
  it.each([
    ['+12025550101', '+1 202 555 0101'],
    ['+447911123456', '+44 791 112 3456'],
    ['+919876543210', '+91 987 654 3210'],
    ['+353871234567', '+353 871 234 567'],
    ['+12345', '+1 2345'],
  ])('%s reads as %s', (stored, shown) => {
    expect(readablePhone(stored)).toBe(shown);
    // Only spaces are added: every digit is still there, in order.
    expect(shown.replace(/ /g, '')).toBe(stored);
  });

  it('leaves anything else alone', () => {
    expect(readablePhone('•••• 43')).toBe('•••• 43');
    expect(readablePhone('2025550101')).toBe('2025550101');
  });
});
