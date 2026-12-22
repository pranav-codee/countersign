// Phone numbers on file (directory, D38). A number is stored three ways: encrypted with
// AES-256-GCM (only for the logged reveal in step 5), masked (shown in lists) and as a keyed
// hash (to compare a number without decrypting it). Numbers a caller gives are only ever hashed.
// Nothing here logs; callers never log a number in any form.
import { createCipheriv, createDecipheriv, createHmac } from 'crypto';

const MIN_DIGITS = 8;
/** E.164 allows at most 15 digits after the +. */
const MAX_DIGITS = 15;

export type PhoneResult = { ok: true; e164: string } | { ok: false; reason: string };

import { PHONE_FORMAT_HINT } from './phoneText';

export { PHONE_FORMAT_HINT };

/**
 * Normalises a number typed by a person to E.164 (+ and digits). Spaces, dashes, dots and
 * brackets are dropped; a leading 00 becomes +. A number without a country code is refused
 * rather than guessed.
 */
export function normalisePhone(input: string): PhoneResult {
  const trimmed = input.trim();
  if (trimmed.length === 0) return { ok: false, reason: 'The phone number is empty.' };
  if (!/^[+\d\s().-]+$/.test(trimmed)) {
    return {
      ok: false,
      reason: `The phone number has characters other than digits. ${PHONE_FORMAT_HINT}`,
    };
  }
  let compact = trimmed.replace(/[\s().-]/g, '');
  if (compact.startsWith('00')) compact = `+${compact.slice(2)}`;
  if (!compact.startsWith('+')) {
    return { ok: false, reason: `The phone number has no country code. ${PHONE_FORMAT_HINT}` };
  }
  const digits = compact.slice(1);
  if (!/^\d+$/.test(digits)) {
    return { ok: false, reason: `The + must come first, once. ${PHONE_FORMAT_HINT}` };
  }
  if (digits.startsWith('0')) {
    return { ok: false, reason: `A country code never starts with 0. ${PHONE_FORMAT_HINT}` };
  }
  if (digits.length < MIN_DIGITS || digits.length > MAX_DIGITS) {
    return {
      ok: false,
      reason: `The phone number should have ${MIN_DIGITS} to ${MAX_DIGITS} digits. ${PHONE_FORMAT_HINT}`,
    };
  }
  return { ok: true, e164: `+${digits}` };
}

/** Only the last two digits are shown: enough to tell numbers apart, not to dial one. */
export function maskPhone(e164: string): string {
  const digits = e164.replace(/\D/g, '');
  return `•••• ${digits.slice(-2)}`;
}

/** Keyed hash of a normalised number, hex. The same number always gives the same hash. */
export function hashPhone(hashKey: Buffer, e164: string): string {
  return createHmac('sha256', hashKey).update(`v1|phone|${e164}`, 'utf8').digest('hex');
}

const CIPHER = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const BLOB_VERSION = 'v1';

/** Binds the ciphertext to its row: a number moved to another person's row won't decrypt. */
function aad(accountId: string): Buffer {
  return Buffer.from(`countersign/directory/${accountId}`, 'utf8');
}

/** "v1.<iv>.<ciphertext>.<tag>", base64url parts. randomBytes is injected for tests. */
export function encryptPhone(
  encKey: Buffer,
  accountId: string,
  e164: string,
  randomBytes: (n: number) => Buffer,
): string {
  const iv = randomBytes(IV_BYTES);
  if (iv.length !== IV_BYTES) throw new Error('randomBytes returned the wrong length');
  const cipher = createCipheriv(CIPHER, encKey, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad(accountId));
  const body = Buffer.concat([cipher.update(e164, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [BLOB_VERSION, iv, body, tag]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

/** Throws when the blob was changed, belongs to another row or used another key. */
export function decryptPhone(encKey: Buffer, accountId: string, blob: string): string {
  const parts = blob.split('.');
  if (parts.length !== 4 || parts[0] !== BLOB_VERSION) {
    throw new Error('Unknown phone ciphertext format');
  }
  const [iv, body, tag] = parts.slice(1).map((p) => Buffer.from(p, 'base64url'));
  if (!iv || !body || !tag || iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error('Malformed phone ciphertext');
  }
  const decipher = createDecipheriv(CIPHER, encKey, iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(aad(accountId));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}
