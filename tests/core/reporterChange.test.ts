import { describe, expect, it } from 'vitest';
import { reporterChangeFrom, reporterKey } from '../../src/core/reporterChange';

const item = (over: Record<string, unknown>) => ({
  field: 'reporter',
  fieldId: 'reporter',
  ...over,
});

describe('reporterChangeFrom (1.1.1)', () => {
  it('reads a real change and the new reporter', () => {
    expect(reporterChangeFrom([item({ from: 'a', to: 'b' })])).toEqual({ to: 'b' });
    expect(reporterChangeFrom([item({ tmpFromAccountId: 'a', tmpToAccountId: 'b' })])).toEqual({
      to: 'b',
    });
  });

  it('ignores an item whose value does not change', () => {
    expect(reporterChangeFrom([item({ from: 'b', to: 'b' })])).toBeNull();
    expect(
      reporterChangeFrom([item({ from: null, to: null, fromString: 'M', toString: 'M' })]),
    ).toBeNull();
    // No strings at all: the inherited Object.prototype.toString must not count as a value.
    expect(reporterChangeFrom([item({})])).toBeNull();
  });

  it('counts a change it can only see in the display names', () => {
    expect(reporterChangeFrom([item({ fromString: 'Olivia', toString: 'Mallory' })])).toEqual({
      to: null,
    });
  });

  it('ignores other fields and bad input', () => {
    expect(reporterChangeFrom([{ field: 'summary', from: 'a', to: 'b' }])).toBeNull();
    expect(reporterChangeFrom(undefined)).toBeNull();
  });
});

describe('reporterKey', () => {
  it('is stable, short and holds no raw account id', () => {
    const k = reporterKey('557058:abc', '777');
    expect(k).toBe(reporterKey('557058:abc', '999'));
    expect(k).toMatch(/^[0-9a-f]{16}$/);
    expect(k).not.toContain('557058');
    expect(reporterKey('other', '777')).not.toBe(k);
  });

  it('falls back to the changelog id without an account id', () => {
    expect(reporterKey(null, '777')).toBe('changelog-777');
  });
});
