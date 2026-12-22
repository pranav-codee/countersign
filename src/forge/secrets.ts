// The code key (D16) and the purpose keys derived from the same variable (D37). COUNTERSIGN_CODE_KEY is an encrypted Forge variable the admin sets with
// `forge variables set --encrypt`. It is read inside the handler (variables are not available
// in the snapshot context), never logged, never stored, never returned to the browser.
import { getAppContext } from '@forge/api';
import { deriveInstallKey } from '../core/codes';
import { deriveSubkey } from '../core/keys';

const VARIABLE = 'COUNTERSIGN_CODE_KEY';
const MIN_LENGTH = 32;

export const MISSING_KEY_MESSAGE =
  "Countersign isn't fully set up: the code key is missing. Ask your admin.";

export class MissingCodeKeyError extends Error {
  constructor() {
    super(MISSING_KEY_MESSAGE);
    this.name = 'MissingCodeKeyError';
  }
}

/** True when the variable is set and long enough. Reveals nothing about its value. */
export function isCodeKeyPresent(): boolean {
  const value = process.env[VARIABLE];
  return typeof value === 'string' && value.length >= MIN_LENGTH;
}

function readSecret(): { secret: string; installationId: string } {
  const secret = process.env[VARIABLE];
  if (typeof secret !== 'string' || secret.length < MIN_LENGTH) {
    throw new MissingCodeKeyError();
  }
  return { secret, installationId: getAppContext().installationAri.installationId };
}

/** installKey = HMAC-SHA256(COUNTERSIGN_CODE_KEY, installationId). Fails closed when unset. */
export function getInstallKey(): Buffer {
  const { secret, installationId } = readSecret();
  return deriveInstallKey(secret, installationId);
}

export interface PhoneKeys {
  /** AES-256-GCM key for numbers on file. */
  encrypt: Buffer;
  /** HMAC key for comparing numbers. */
  hash: Buffer;
}

/** D37: the phone keys, each derived with HKDF under its own label. Fails closed when unset. */
export function getPhoneKeys(): PhoneKeys {
  const { secret, installationId } = readSecret();
  return {
    encrypt: deriveSubkey(secret, installationId, 'phoneEncrypt'),
    hash: deriveSubkey(secret, installationId, 'phoneHash'),
  };
}
