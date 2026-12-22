// Purpose keys (D37, your Q3). Each purpose gets its own key, derived with HKDF-SHA256 from the
// COUNTERSIGN_CODE_KEY variable, with the installation id as salt and the purpose label as info.
// No key serves two purposes. The code key is unchanged from D16 (HMAC of the installation id
// under the variable), so codes issued before this build still check for their 10 minutes.
import { hkdfSync } from 'crypto';

export const KEY_LABELS = {
  phoneEncrypt: 'countersign/phone-encrypt/v1',
  phoneHash: 'countersign/phone-hash/v1',
} as const;

export type KeyPurpose = keyof typeof KEY_LABELS;

export const SUBKEY_BYTES = 32;

export function deriveSubkey(secret: string, installationId: string, purpose: KeyPurpose): Buffer {
  if (!secret) throw new Error('The key variable is empty');
  if (!installationId) throw new Error('The installation id is empty');
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(secret, 'utf8'),
      Buffer.from(installationId, 'utf8'),
      Buffer.from(KEY_LABELS[purpose], 'utf8'),
      SUBKEY_BYTES,
    ),
  );
}
