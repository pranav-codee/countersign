// D39: every ledger write stores the actor as an opaque ref, never as the account id.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  refForAccount: vi.fn(),
  exec: vi.fn(),
  query: vi.fn(),
  putLedgerHead: vi.fn(),
}));

vi.mock('../../src/forge/sql/people', () => ({ refForAccount: m.refForAccount }));
vi.mock('../../src/forge/kvs/store', () => ({ putLedgerHead: m.putLedgerHead }));
vi.mock('../../src/forge/sql/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/forge/sql/db')>();
  return { ...actual, exec: m.exec, query: m.query };
});
vi.mock('@forge/sql', () => ({ sql: {} }));

const { storedActor, writeLedger } = await import('../../src/forge/sql/ledger');

const REF = '0b6a3c1e-2f4d-4a5b-8c7d-9e0f1a2b3c4d';

beforeEach(() => {
  vi.clearAllMocks();
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
  m.refForAccount.mockResolvedValue(REF);
  m.query.mockResolvedValue([]);
  m.exec.mockResolvedValue(1);
});

describe('storedActor', () => {
  it('stores ref:<uuid> for a person', async () => {
    expect(await storedActor('agent-1')).toBe(`ref:${REF}`);
  });

  it('stores nothing for Countersign itself, and keeps a value that is already a ref', async () => {
    expect(await storedActor(null)).toBeNull();
    expect(await storedActor(`ref:${REF}`)).toBe(`ref:${REF}`);
    expect(m.refForAccount).not.toHaveBeenCalled();
  });

  it('before migration v004 has run, stores the account id as before, with a warning', async () => {
    m.refForAccount.mockRejectedValue(new Error("Table 'x.people_refs' doesn't exist"));
    expect(await storedActor('agent-1')).toBe('agent-1');
    expect(console.warn).toHaveBeenCalled();
  });

  it('any other error fails the write, so the caller retries', async () => {
    m.refForAccount.mockRejectedValue(new Error('connection reset'));
    await expect(storedActor('agent-1')).rejects.toThrow('connection reset');
  });
});

describe('writeLedger', () => {
  it('inserts the ref in the actor column, and the account id nowhere', async () => {
    await writeLedger({
      eventId: 'e1',
      checkId: 'c1',
      issueId: '1001',
      eventType: 'owner_check.sent',
      actorAccountId: 'agent-1',
      data: { factorId: 'f1' },
    });
    const insert = m.exec.mock.calls.find((c) => String(c[0]).startsWith('INSERT INTO ledger'));
    expect(insert).toBeDefined();
    const params = (insert ?? []).slice(1);
    expect(params[5]).toBe(`ref:${REF}`);
    expect(params.map(String).join('|')).not.toContain('agent-1');
  });
});
