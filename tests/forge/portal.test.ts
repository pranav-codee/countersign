// The portal panel's failure text (step 4 review, fix 2): during a database upgrade a customer
// reads that Countersign is being updated, never SQL detail or admin instructions.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ isUpgradePending: vi.fn() }));

vi.mock('@forge/resolver', () => ({
  default: class {
    define() {}
    getDefinitions() {
      return {};
    }
  },
}));
vi.mock('../../src/forge/schema', () => ({ isUpgradePending: m.isUpgradePending }));
vi.mock('../../src/forge/approval', () => ({}));
vi.mock('../../src/forge/ownerCheck', () => ({}));
vi.mock('../../src/forge/context', () => ({}));
vi.mock('../../src/forge/sql/db', () => ({ describeError: (e: unknown) => String(e) }));

const { portalFailure } = await import('../../src/forge/resolvers/portal');

let logs: string[];

beforeEach(() => {
  vi.clearAllMocks();
  logs = [];
  for (const level of ['warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
});

describe('portalFailure', () => {
  const unknownColumn = new Error("Unknown column 'f.slot' in 'field list'");

  it('says Countersign is being updated while the upgrade is pending', async () => {
    m.isUpgradePending.mockResolvedValue(true);
    const r = await portalFailure('getOwnerView', unknownColumn);
    expect(r).toEqual({ error: 'Countersign is being updated. Try again in a few minutes.' });
    expect(r.error).not.toMatch(/upgrade now|admin|column/i);
    expect(logs.join('\n')).toContain('getOwnerView failed: database upgrade pending');
  });

  it('keeps the generic text for anything else', async () => {
    m.isUpgradePending.mockResolvedValue(false);
    const r = await portalFailure('approve', new Error('boom'));
    expect(r.error).toBe(
      "Countersign couldn't load this check. Reload the page, or contact the help desk.",
    );
  });
});
