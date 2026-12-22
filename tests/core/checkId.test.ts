import { describe, expect, it } from 'vitest';
import { checkIdFor } from '../../src/core/checkId';

describe('checkIdFor (audit finding 6)', () => {
  it('gives the same id for the same request, every time', () => {
    expect(checkIdFor('10001')).toBe(checkIdFor('10001'));
  });

  it('gives different requests different ids', () => {
    const ids = new Set(Array.from({ length: 1000 }, (_, i) => checkIdFor(String(10000 + i))));
    expect(ids.size).toBe(1000);
  });

  it('is a well-formed UUID with the version 5 and RFC 4122 variant bits', () => {
    expect(checkIdFor('10001')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('is 36 characters, the width of the checks.id column', () => {
    expect(checkIdFor('99999999')).toHaveLength(36);
  });
});
