// Verification codes (D16): 6 digits, single use, 10-minute expiry, bound to one
// check, one factor and one person, 3 attempts, stored only as a keyed hash, compared in
// constant time. Randomness and the clock are injected so this stays pure and testable.
import { createHmac, timingSafeEqual } from 'crypto';
import type { FactorStatus } from './types';

export const CODE_LENGTH = 6;
export const CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_ATTEMPTS = 3;
/** The owner may ask for a new code; at most this many codes per factor. */
export const MAX_CODES_PER_FACTOR = 3;

const CODE_PATTERN = /^\d{6}$/;

/**
 * D16: installKey = HMAC-SHA256(COUNTERSIGN_CODE_KEY, installationId). Each site gets its own
 * key, and the secret never sits in the database.
 */
export function deriveInstallKey(secret: string, installationId: string): Buffer {
  if (!secret) throw new Error('The code key is empty');
  if (!installationId) throw new Error('The installation id is empty');
  return createHmac('sha256', secret).update(installationId, 'utf8').digest();
}

/** randomInt(max) must return a uniform integer in [0, max), e.g. crypto.randomInt. */
export function generateCode(randomInt: (max: number) => number): string {
  const n = randomInt(10 ** CODE_LENGTH);
  if (!Number.isInteger(n) || n < 0 || n >= 10 ** CODE_LENGTH) {
    throw new Error('randomInt returned a value out of range');
  }
  return String(n).padStart(CODE_LENGTH, '0');
}

export interface CodeBinding {
  checkId: string;
  factorId: string;
  subjectAccountId: string;
}

/** Keyed hash of a code, bound to the check, the factor and the subject. Hex. */
export function hashCode(installKey: Buffer, binding: CodeBinding, code: string): string {
  const message = ['v1', binding.checkId, binding.factorId, binding.subjectAccountId, code].join(
    '|',
  );
  return createHmac('sha256', installKey).update(message, 'utf8').digest('hex');
}

/** Constant-time comparison of two hex hashes. Different lengths never match. */
export function hashesEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

/** Removes spaces and dashes the agent may type ("418 207"). */
export function normaliseCode(input: string): string {
  return input.replace(/[\s-]/g, '');
}

export interface CodeState {
  status: FactorStatus;
  codeHash: string | null;
  expiresAtMs: number | null;
  attempts: number;
}

export type CodeOutcome =
  | 'passed'
  | 'wrong'
  | 'locked'
  | 'expired'
  | 'already_used'
  | 'already_locked'
  | 'not_issued'
  | 'closed'
  | 'invalid_format';

export interface CodeCheck {
  outcome: CodeOutcome;
  /** Attempts used after this submission. */
  attempts: number;
  attemptsLeft: number;
}

/**
 * Decides one code submission. Only a wrong 6-digit code uses an attempt; an expired code,
 * a malformed entry or a closed factor does not. The third wrong code locks the factor.
 * Expiry: a code is valid up to and including expiresAtMs.
 */
export function checkCode(
  state: CodeState,
  submitted: string,
  nowMs: number,
  hashOf: (code: string) => string,
): CodeCheck {
  const left = (attempts: number) => Math.max(0, MAX_ATTEMPTS - attempts);
  const same = (outcome: CodeOutcome): CodeCheck => ({
    outcome,
    attempts: state.attempts,
    attemptsLeft: left(state.attempts),
  });

  switch (state.status) {
    case 'passed':
      return same('already_used');
    case 'locked':
      return same('already_locked');
    case 'awaiting_owner':
      return same('not_issued');
    case 'code_issued':
      break;
    default:
      return same('closed');
  }
  if (!state.codeHash || state.expiresAtMs === null) return same('not_issued');
  if (state.attempts >= MAX_ATTEMPTS) return same('already_locked');

  const code = normaliseCode(submitted);
  if (!CODE_PATTERN.test(code)) return same('invalid_format');
  if (nowMs > state.expiresAtMs) return same('expired');

  if (hashesEqual(hashOf(code), state.codeHash)) {
    return { outcome: 'passed', attempts: state.attempts, attemptsLeft: left(state.attempts) };
  }
  const attempts = state.attempts + 1;
  return {
    outcome: attempts >= MAX_ATTEMPTS ? 'locked' : 'wrong',
    attempts,
    attemptsLeft: left(attempts),
  };
}
