// Probe P7 (1.1.3): it runs only in development (B6), and a refusal is logged with its real
// status instead of "UNKNOWN: {}" (B7). Atlassian's published test accounts, not people. From
// D52 (9 Dec) the app declares report:personal-data, so a pass is expected after the upgrade.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  getAppContext: vi.fn(),
  reportPersonalData: vi.fn(),
}));

vi.mock('@forge/api', () => ({
  getAppContext: m.getAppContext,
  privacy: { reportPersonalData: m.reportPersonalData },
}));

const { isDevelopment, runPrivacyProbe } = await import('../../src/forge/privacyProbe');

const CLOSED = '5be24ba3f91c106033269289';
const ACTIVE = '5be24ad8b1653240376955d2';

/** Stands in for the fetch Response that reportPersonalData rejects with. */
class Response {
  constructor(
    readonly status: number,
    readonly statusText: string,
    private readonly bodyText: string,
    private readonly headerValues: Record<string, string> = {},
  ) {}
  get headers() {
    return { get: (name: string) => this.headerValues[name] ?? null };
  }
  text() {
    return Promise.resolve(this.bodyText);
  }
}

const env = (environmentType: string) => m.getAppContext.mockReturnValue({ environmentType });
let log: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  env('DEVELOPMENT');
});

describe('P7 runs only in development (B6)', () => {
  it.each(['PRODUCTION', 'STAGING'])(
    'is refused in %s without calling the privacy API',
    async (e) => {
      env(e);
      expect(isDevelopment()).toBe(false);
      const r = await runPrivacyProbe();
      expect(r).toEqual({
        ok: false,
        tone: 'error',
        message: 'Probes run only in the development environment.',
      });
      expect(m.reportPersonalData).not.toHaveBeenCalled();
    },
  );

  it('in development, asks about the two published test accounts only', async () => {
    expect(isDevelopment()).toBe(true);
    m.reportPersonalData.mockResolvedValue([{ accountId: CLOSED, status: 'closed' }]);
    const r = await runPrivacyProbe();
    expect(m.reportPersonalData).toHaveBeenCalledWith([
      { accountId: CLOSED, updatedAt: expect.any(String) as unknown },
      { accountId: ACTIVE, updatedAt: expect.any(String) as unknown },
    ]);
    expect(r).toEqual({
      ok: true,
      tone: 'success',
      message:
        'P7 passed: the closed test account was reported closed (active test account: none).',
    });
  });

  it('a pass logs statuses and counts, never an account id', async () => {
    m.reportPersonalData.mockResolvedValue([
      { accountId: CLOSED, status: 'closed' },
      { accountId: ACTIVE, status: 'updated' },
    ]);
    await runPrivacyProbe();
    const line = String(log.mock.calls[0]?.[0]);
    expect(line).toMatch(
      /^P7 privacy probe ok closedTest=closed activeTest=updated updates=2 ms=\d+$/,
    );
    expect(line).not.toContain(CLOSED);
    expect(line).not.toContain(ACTIVE);
  });
});

describe('P7 logs the real error (B7)', () => {
  it('a 403 points at the upgrade consent, and the log has the status but no account id', async () => {
    m.reportPersonalData.mockRejectedValue(
      new Response(403, 'Forbidden', `{"errorType":"FORBIDDEN","accountId":"${CLOSED}"}`, {
        'www-authenticate': 'Bearer error="insufficient_scope"',
      }),
    );
    const r = await runPrivacyProbe();
    expect(r).toEqual({
      ok: false,
      tone: 'error',
      message:
        "P7 failed: HTTP 403 Forbidden. The app declares the report:personal-data scope from this version, so the upgrade's consent may not have been approved yet. Check that forge install --upgrade ran and was approved, then send me the forge logs.",
    });
    const line = String(warn.mock.calls[0]?.[0]);
    expect(line).toContain('status=403');
    expect(line).toContain('Response: HTTP 403 Forbidden');
    expect(line).toContain('www-authenticate=Bearer error="insufficient_scope"');
    expect(line).toContain('"errorType":"FORBIDDEN"');
    expect(line).toContain('[account]');
    expect(line).not.toContain(CLOSED);
    expect(line).not.toContain('UNKNOWN: {}');
  });

  it('a 401 is read the same way', async () => {
    m.reportPersonalData.mockRejectedValue(new Response(401, 'Unauthorized', ''));
    const r = await runPrivacyProbe();
    if (!('message' in r)) throw new Error('expected a message');
    expect(r.message).toContain('P7 failed: HTTP 401 Unauthorized.');
    expect(r.message).toContain('report:personal-data');
    expect(r.message).toContain('forge install --upgrade');
  });

  it('any other status gives the detail and asks for the logs', async () => {
    m.reportPersonalData.mockRejectedValue(
      new Response(500, 'Internal Server Error', '{"errorType":"INTERNAL"}'),
    );
    const r = await runPrivacyProbe();
    if (!('message' in r)) throw new Error('expected a message');
    expect(r.message).toBe(
      'P7 failed: Response: HTTP 500 Internal Server Error; body={"errorType":"INTERNAL"}. Send me the forge logs.',
    );
  });

  it('a thrown Error still reads normally', async () => {
    m.reportPersonalData.mockRejectedValue(new Error('socket hang up'));
    const r = await runPrivacyProbe();
    if (!('message' in r)) throw new Error('expected a message');
    expect(r.message).toBe('P7 failed: Error; message=socket hang up. Send me the forge logs.');
    expect(String(warn.mock.calls[0]?.[0])).toContain('status=-');
  });
});
