// Fixed vectors for every stored or compared crypto output. The expected values were written by
// the code as it was before any crypto module was moved, so a change to a key derivation, an
// HMAC input, the IV length, the AAD or the encoding of a stored value fails here.
import { describe, expect, it } from 'vitest';
import { numberTag } from '../../src/core/callbackTag';
import { deriveSubkey } from '../../src/core/keys';
import { decryptPhone, encryptPhone, hashPhone } from '../../src/core/phone';

// Test-only keys and a fictional 555-01xx number. Not real secrets.
const ENC_KEY = Buffer.alloc(32, 0x11);
const HASH_KEY = Buffer.alloc(32, 0x22);
const NUMBER = '+12025550143';
/** A deterministic "random" IV: bytes 0, 1, 2, ... */
const fixedBytes = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => i));

describe('crypto vectors (byte-for-byte)', () => {
  it('the phone keyed hash', () => {
    expect(hashPhone(HASH_KEY, NUMBER)).toMatchInlineSnapshot(
      `"d3c6e03cf0875039fdd6f345079f44365a9e6dc9ba658a05b235595622931310"`,
    );
  });

  it('the stored ciphertext, with a 12-byte IV and the account id as AAD', () => {
    const blob = encryptPhone(ENC_KEY, 'olivia', NUMBER, fixedBytes);
    expect(blob).toMatchInlineSnapshot(
      `"v1.AAECAwQFBgcICQoL.ONKEI0mWAMEkiees.46fwM1W_J5TKpMDYw8cWow"`,
    );
    expect(decryptPhone(ENC_KEY, 'olivia', blob)).toBe(NUMBER);
    // The AAD binds it to the row: another account id doesn't decrypt.
    expect(() => decryptPhone(ENC_KEY, 'max', blob)).toThrow();
  });

  it('the reveal token number tag', () => {
    expect(numberTag(HASH_KEY, 'c1', 'h'.repeat(64))).toMatchInlineSnapshot(`"4970001df515029e"`);
  });

  it('the key derivation', () => {
    expect(
      deriveSubkey('test-only-secret', 'install-1', 'phoneHash').toString('hex'),
    ).toMatchInlineSnapshot(`"2d741a9bc15a2205111f326b48b783ff813bab14aa4c3aaa3a90bd444e4e011c"`);
    expect(
      deriveSubkey('test-only-secret', 'install-1', 'phoneEncrypt').toString('hex'),
    ).toMatchInlineSnapshot(`"76260c1cc7a01d9af98e877e425c37f7e9560beb2101bca876b1d0cc4f761f36"`);
  });
});
