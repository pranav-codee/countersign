// What the panel and the agent tools are told about a proof (D81, D82). The gate decides on its own.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ readPassMarks: vi.fn() }));
vi.mock('../../src/forge/sql/records', () => ({ readPassMarks: m.readPassMarks }));
vi.mock('../../src/forge/sql/db', () => ({ describeError: (e: unknown) => String(e) }));

const { proofLife } = await import('../../src/forge/proofLife');

const HOUR = 3_600_000;
const POLICY = { proofHours: 72 };
const verified = { id: 'c1', status: 'verified' as const };
const open = { id: 'c1', status: 'open' as const };
const marks = (agoMs: number | null, over: object = {}) =>
  m.readPassMarks.mockResolvedValue({
    lastPassedAtMs: agoMs === null ? null : Date.now() - agoMs,
    reporterChanged: false,
    typeChanged: false,
    ...over,
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('proofLife', () => {
  it('a good proof has its end time and no block', async () => {
    marks(HOUR);
    const view = await proofLife(verified, POLICY);
    expect(view).toMatchObject({ block: null, hours: 72 });
    expect(view?.validUntilMs).toBeGreaterThan(Date.now() + 70 * HOUR);
  });

  it('an old one is expired, unless the request is already done', async () => {
    marks(80 * HOUR);
    expect((await proofLife(verified, POLICY))?.block).toBe('expired');
    expect((await proofLife(verified, POLICY, true))?.block).toBeNull();
  });

  it('an open check never expires but is warned about a change', async () => {
    marks(null);
    expect(await proofLife(open, POLICY)).toBeNull();
    marks(null, { reporterChanged: true });
    expect((await proofLife(open, POLICY))?.block).toBe('reporter');
  });

  it('unreadable marks are unknown on a verified check, never good', async () => {
    m.readPassMarks.mockRejectedValue(new Error("Unknown column 'c.type_changed_at_ms'"));
    expect((await proofLife(verified, POLICY))?.block).toBe('unknown');
    expect(await proofLife(open, POLICY)).toBeNull();
  });

  it('says nothing about a denied, locked or withdrawn check', async () => {
    for (const status of ['denied', 'locked', 'withdrawn'] as const) {
      expect(await proofLife({ id: 'c1', status }, POLICY)).toBeNull();
    }
    expect(m.readPassMarks).not.toHaveBeenCalled();
  });
});
