// D37 (your Q3): one key per purpose, none reused, and the code key unchanged from D16.
import { createHmac, hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deriveInstallKey } from '../../src/core/codes';
import { deriveSubkey, KEY_LABELS, SUBKEY_BYTES } from '../../src/core/keys';

// Test-only values. Not real secrets.
const SECRET = 'test-only-secret-that-is-long-enough-0123456789';
const INSTALL = 'install-1';

describe('deriveSubkey', () => {
  it('is HKDF-SHA256 with the installation id as salt and the purpose label as info', () => {
    const expected = Buffer.from(
      hkdfSync('sha256', SECRET, INSTALL, KEY_LABELS.phoneEncrypt, SUBKEY_BYTES),
    );
    expect(deriveSubkey(SECRET, INSTALL, 'phoneEncrypt').equals(expected)).toBe(true);
  });

  it('gives 32 bytes and the same key every time', () => {
    const a = deriveSubkey(SECRET, INSTALL, 'phoneHash');
    expect(a.length).toBe(32);
    expect(a.equals(deriveSubkey(SECRET, INSTALL, 'phoneHash'))).toBe(true);
  });

  it('gives each purpose its own key, different from the code key', () => {
    const enc = deriveSubkey(SECRET, INSTALL, 'phoneEncrypt');
    const hash = deriveSubkey(SECRET, INSTALL, 'phoneHash');
    const code = deriveInstallKey(SECRET, INSTALL);
    expect(enc.equals(hash)).toBe(false);
    expect(enc.equals(code)).toBe(false);
    expect(hash.equals(code)).toBe(false);
  });

  it('gives each site its own keys', () => {
    expect(
      deriveSubkey(SECRET, 'install-1', 'phoneHash').equals(
        deriveSubkey(SECRET, 'install-2', 'phoneHash'),
      ),
    ).toBe(false);
  });

  it('refuses an empty secret or installation id', () => {
    expect(() => deriveSubkey('', INSTALL, 'phoneHash')).toThrow();
    expect(() => deriveSubkey(SECRET, '', 'phoneHash')).toThrow();
  });
});

describe('the code key (D16) is unchanged', () => {
  it('is still HMAC-SHA256(secret, installationId), so codes in flight keep working', () => {
    const expected = createHmac('sha256', SECRET).update(INSTALL, 'utf8').digest();
    expect(deriveInstallKey(SECRET, INSTALL).equals(expected)).toBe(true);
  });
});
