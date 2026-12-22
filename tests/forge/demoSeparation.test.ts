// Audit C12: one person may play every part only on a demo check in an invented person's name.
// Mutation-checked: dropping the demo flag, the people list or the fail-closed read fails here.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@forge/kvs', () => ({ kvs: { get: m.get, set: vi.fn(), delete: vi.fn() } }));

const { onePersonMayPlayAll } = await import('../../src/forge/kvs/demo');
const { effectiveTimes } = await import('../../src/core/directory');

beforeEach(() => {
  m.get.mockReset();
  m.get.mockResolvedValue({ dana: 'dana-id', tomas: 'tomas-id' });
});

describe('onePersonMayPlayAll', () => {
  it('is true for a demo check in an invented name', async () => {
    expect(await onePersonMayPlayAll({ demo: true, subjectAccountId: 'dana-id' })).toBe(true);
  });

  it.each([
    ["a real account in the owner's seat", { demo: true, subjectAccountId: 'victor-id' }],
    ['an ordinary request from an invented person', { demo: false, subjectAccountId: 'dana-id' }],
    ['a check with no requester', { demo: true, subjectAccountId: null }],
  ])('is false for %s (M)', async (_what, check) => {
    expect(await onePersonMayPlayAll(check)).toBe(false);
  });

  it('is false when the list cannot be read, or was never written (M)', async () => {
    m.get.mockResolvedValue(undefined);
    expect(await onePersonMayPlayAll({ demo: true, subjectAccountId: 'dana-id' })).toBe(false);
    m.get.mockRejectedValue(new Error('kvs down'));
    expect(await onePersonMayPlayAll({ demo: true, subjectAccountId: 'dana-id' })).toBe(false);
  });
});

describe('effectiveTimes', () => {
  const old = { managerSetAtMs: null, phoneSetAtMs: 5 };
  it('a demo row on a real request counts as set now; every other case keeps the stored times (M)', () => {
    expect(effectiveTimes('demo', old, false, 99)).toEqual({
      managerSetAtMs: 99,
      phoneSetAtMs: 99,
    });
    expect(effectiveTimes('demo', old, true, 99)).toBe(old);
    expect(effectiveTimes('csv', old, false, 99)).toBe(old);
    expect(effectiveTimes(null, null, false, 99)).toBeNull();
  });
});
