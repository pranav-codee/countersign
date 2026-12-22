import { describe, expect, it } from 'vitest';
import { originalReporter } from '../../src/core/subject';

const change = (created: string, from: string | null, to: string) => ({
  created,
  items: [{ field: 'reporter', fieldId: 'reporter', from, to }],
});

describe('originalReporter (D27, finding 8)', () => {
  it('takes the "from" of the first reporter change, not the current reporter', () => {
    const histories = [
      { created: '2026-12-01T10:00:00.000+0000', items: [{ field: 'status', from: '1', to: '2' }] },
      change('2026-12-01T11:00:00.000+0000', 'olivia', 'mallory'),
      change('2026-12-01T12:00:00.000+0000', 'mallory', 'eve'),
    ];
    expect(originalReporter(histories, 'eve', true)).toEqual({
      accountId: 'olivia',
      source: 'changelog',
    });
  });

  it('sorts by date, in case the history arrives out of order', () => {
    const histories = [
      change('2026-12-01T12:00:00.000+0000', 'mallory', 'eve'),
      change('2026-12-01T11:00:00.000+0000', 'olivia', 'mallory'),
    ];
    expect(originalReporter(histories, 'eve', true).accountId).toBe('olivia');
  });

  it('with no reporter change in a complete history, the current reporter is the original', () => {
    expect(originalReporter([], 'olivia', true)).toEqual({
      accountId: 'olivia',
      source: 'unchanged',
    });
  });

  it('says so when the history is incomplete or unreadable', () => {
    expect(originalReporter([], 'olivia', false).source).toBe('current');
    expect(originalReporter(null, 'olivia', false)).toEqual({
      accountId: 'olivia',
      source: 'current',
    });
  });
});
