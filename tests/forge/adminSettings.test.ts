// The setup page's settings on the server. Audit C33: what is stored can always be saved again,
// even when Jira no longer shows it. Audit C16: the ledger entry is written before the settings are
// live. D78: whether the directory is empty. Jira, SQL and KVS are mocked at their boundaries;
// putPolicy is the real one over an in-memory KVS.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultPolicy, type Policy } from '../../src/core/policy';
import type { PreviewResponse, SaveResponse, SetupData } from '../../src/forge/contracts';

type Handler = (req: { payload?: unknown; context: object }) => Promise<unknown>;

const m = vi.hoisted(() => ({
  handlers: new Map<string, unknown>(),
  kv: new Map<string, unknown>(),
  order: [] as string[],
  listServiceDesks: vi.fn(),
  listRequestTypes: vi.fn(),
  listProjectsWithIssueTypes: vi.fn(),
  writeLedger: vi.fn(),
  directoryHasRows: vi.fn(),
  startBackfill: vi.fn(),
  searchOpenRequests: vi.fn(),
  NeedsConsent: class NeedsConsent extends Error {},
}));

vi.mock('@forge/resolver', () => ({
  default: class {
    define(name: string, fn: unknown) {
      m.handlers.set(name, fn);
    }
    getDefinitions() {
      return {};
    }
  },
}));
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: (k: string) => Promise.resolve(m.kv.get(k)),
    set: (k: string, v: unknown, o?: { keyPolicy?: string }) => {
      if (o?.keyPolicy === 'FAIL_IF_EXISTS' && m.kv.has(k))
        return Promise.reject(new Error('exists'));
      if (k === 'policy') m.order.push('live');
      m.kv.set(k, v);
      return Promise.resolve();
    },
    delete: (k: string) => Promise.resolve(void m.kv.delete(k)),
  },
}));
vi.mock('../../src/forge/jira', () => ({
  listServiceDesks: m.listServiceDesks,
  listRequestTypes: m.listRequestTypes,
  listProjectsWithIssueTypes: m.listProjectsWithIssueTypes,
  getRequestTypeFieldId: () => Promise.resolve('customfield_10010'),
  searchOpenRequests: m.searchOpenRequests,
}));
vi.mock('../../src/forge/context', () => ({
  viewerFromContext: () => 'admin',
  rethrowIfConsentNeeded: (e: unknown) => {
    if (e instanceof m.NeedsConsent) throw e;
  },
}));
vi.mock('../../src/forge/resolvers/adminGuard', () => ({
  asAdmin: (_name: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('../../src/forge/sql/ledger', () => ({
  writeLedger: m.writeLedger,
  listLedgerByType: () => Promise.resolve([]),
  storedActor: vi.fn(),
}));
vi.mock('../../src/forge/sql/directory', () => ({
  directoryHasRows: m.directoryHasRows,
  listDirectory: vi.fn(),
}));
vi.mock('../../src/forge/sql/migrations', () => ({
  EXPECTED_MIGRATIONS: [],
  OVERRIDES_MIGRATION: 'v012',
  migrations: { list: () => Promise.resolve([]) },
}));
vi.mock('../../src/forge/sql/db', () => ({
  describeError: (e: unknown) => String(e),
  isMissingTable: () => false,
}));
vi.mock('../../src/forge/events', () => ({ startBackfill: m.startBackfill }));
vi.mock('../../src/forge/directory', () => ({}));
vi.mock('../../src/forge/demoData', () => ({}));
vi.mock('../../src/forge/demoHistory', () => ({}));
vi.mock('../../src/forge/queues', () => ({ migrationsQueue: { push: vi.fn() } }));
vi.mock('../../src/forge/privacyProbe', () => ({ isDevelopment: () => false }));
vi.mock('../../src/forge/secrets', () => ({ isCodeKeyPresent: () => true }));
vi.mock('../../src/forge/sql/privacy', () => ({}));
vi.mock('../../src/forge/sql/retention', () => ({}));
vi.mock('../../src/forge/kvs/privacy', () => ({}));
vi.mock('../../src/forge/retention', () => ({}));
vi.mock('../../src/forge/schema', () => ({ isMigrationPending: vi.fn() }));

await import('../../src/forge/resolvers/admin');

const run = <T>(name: string, payload?: unknown) =>
  (m.handlers.get(name) as Handler)({ payload, context: {} }) as Promise<T>;

const mapped = (requestTypeId: string, serviceDeskId = '1') => ({
  requestTypeId,
  serviceDeskId,
  projectId: '100',
  category: 'authentication_reset' as const,
});

/** Type 10 is in Jira; type 11 was deleted; type 20 is on desk 2; 50 is the confirmation type. */
function stored(over: Partial<Policy> = {}): Policy {
  return {
    ...defaultPolicy(),
    version: 4,
    mappings: { '10': mapped('10'), '11': mapped('11') },
    confirmation: { requestTypeId: '50', serviceDeskId: '1', projectId: '100' },
    ...over,
  };
}
const live = () => m.kv.get('policy') as Policy;

beforeEach(() => {
  vi.clearAllMocks();
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
  m.kv.clear();
  m.order = [];
  m.kv.set('policy', stored());
  m.listServiceDesks.mockResolvedValue([
    { id: '1', projectId: '100', projectKey: 'ITH', projectName: 'IT' },
    { id: '2', projectId: '200', projectKey: 'HR', projectName: 'HR' },
  ]);
  m.listRequestTypes.mockImplementation((desk: string) =>
    Promise.resolve(
      desk === '1'
        ? [
            { id: '10', name: 'Reset', hidden: false },
            { id: '50', name: 'Confirm', hidden: true },
          ]
        : [{ id: '20', name: 'Bank', hidden: false }],
    ),
  );
  m.listProjectsWithIssueTypes.mockResolvedValue([]);
  m.directoryHasRows.mockResolvedValue(true);
  m.startBackfill.mockResolvedValue(null);
  m.writeLedger.mockImplementation(() => {
    m.order.push('ledger');
    return Promise.resolve();
  });
});

describe('a stored type that is gone from Jira (audit C33)', () => {
  it('is listed as gone, and the rest of the settings still save with it kept', async () => {
    const setup = await run<SetupData>('getSetup');
    expect(setup.missingTypes).toEqual([{ ...mapped('11'), reason: 'gone' }]);
    const r = await run<SaveResponse>('savePolicy', {
      policy: stored({ ownerResponseMinutes: 45 }),
    });
    expect(r).toMatchObject({ ok: true });
    expect(live()).toMatchObject({ ownerResponseMinutes: 45, version: 5 });
    expect(live().mappings['11']).toEqual(mapped('11'));
  });

  it('Remove takes it out', async () => {
    await run('savePolicy', { policy: stored({ mappings: { '10': mapped('10') } }) });
    expect(Object.keys(live().mappings)).toEqual(['10']);
  });

  it('a type that was never stored must still be in Jira', async () => {
    const mappings = { ...stored().mappings, '99': mapped('99') };
    const r = await run<SaveResponse>('savePolicy', { policy: stored({ mappings }) });
    expect(r).toEqual({ error: 'Request type 99 was not found in Jira. Reload the page.' });
    expect(live().version).toBe(4);
  });

  it('a desk that fails to answer is unreadable, not gone, and stops neither the page nor a save', async () => {
    m.kv.set('policy', stored({ mappings: { '10': mapped('10'), '20': mapped('20', '2') } }));
    const types = m.listRequestTypes.getMockImplementation() as (d: string) => Promise<unknown>;
    m.listRequestTypes.mockImplementation((d: string) =>
      d === '2' ? Promise.reject(new Error('503')) : types(d),
    );
    const setup = await run<SetupData>('getSetup');
    expect(setup.missingTypes).toMatchObject([{ requestTypeId: '20', reason: 'unreadable' }]);
    expect(setup.desks.map((d) => d.readable)).toEqual([true, false]);
    expect(await run('savePolicy', { policy: setup.policy })).toMatchObject({ ok: true });
    expect(live().mappings['20']).toEqual(mapped('20', '2'));
  });

  it("a missing consent still reaches Forge's prompt", async () => {
    m.listRequestTypes.mockRejectedValue(new m.NeedsConsent());
    await expect(run('getSetup')).rejects.toBeInstanceOf(m.NeedsConsent);
  });

  it('an unchanged confirmation type and security destination are kept when they disappear', async () => {
    const policy = stored({
      confirmation: { requestTypeId: '51', serviceDeskId: '1', projectId: '100' },
      securityDestination: { projectId: '300', issueTypeId: '7' },
    });
    m.kv.set('policy', policy);
    expect(await run('savePolicy', { policy })).toMatchObject({ ok: true });
    expect(live()).toMatchObject({
      confirmation: policy.confirmation,
      securityDestination: policy.securityDestination,
    });
    // A new choice must be found.
    const securityDestination = { projectId: '301', issueTypeId: '7' };
    expect(await run('savePolicy', { policy: { ...policy, securityDestination } })).toHaveProperty(
      'error',
    );
  });
});

describe('the ledger entry comes before the settings (audit C16)', () => {
  it('writes the entry, then the live settings', async () => {
    await run('savePolicy', { policy: stored({ mode: 'enforce' }) });
    expect(m.order).toEqual(['ledger', 'live']);
    expect(m.writeLedger).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'policy.changed:5',
        actorAccountId: 'admin',
        data: expect.objectContaining({ mode: 'enforce', previousMode: 'monitor' }),
      }),
    );
  });

  it('a failed entry leaves the old settings in force and says so', async () => {
    m.writeLedger.mockRejectedValueOnce(new Error('sql down'));
    const r = await run<{ error: string }>('savePolicy', { policy: stored({ mode: 'enforce' }) });
    expect(r.error).toContain("weren't saved");
    expect(live()).toMatchObject({ mode: 'monitor', version: 4 });
    expect(m.startBackfill).not.toHaveBeenCalled();
  });

  it('a minute later the next save goes through, under a new version', async () => {
    vi.useFakeTimers();
    try {
      m.writeLedger.mockRejectedValueOnce(new Error('sql down'));
      await run('savePolicy', { policy: stored({ mode: 'enforce' }) });
      vi.advanceTimersByTime(61_000);
      expect(await run('savePolicy', { policy: stored({ mode: 'enforce' }) })).toMatchObject({
        ok: true,
      });
      expect(live()).toMatchObject({ mode: 'enforce', version: 6 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the empty directory (D78)', () => {
  it.each([
    [() => Promise.resolve(true), false],
    [() => Promise.resolve(false), true],
    [() => Promise.reject(new Error('no table')), null],
  ])('reports whether it is empty, or null when unread', async (rows, expected) => {
    m.directoryHasRows.mockImplementation(rows);
    expect((await run<SetupData>('getStatus')).directoryEmpty).toBe(expected);
  });
});

describe('the proof lifetime setting (D81)', () => {
  it('saves, and the change is in the ledger entry', async () => {
    expect(await run('savePolicy', { policy: stored({ proofHours: 1 }) })).toMatchObject({
      ok: true,
    });
    expect(live().proofHours).toBe(1);
    expect(m.writeLedger).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ proofHours: 1 }) }),
    );
  });

  it.each([0, 721, 1.5, '', 'soon', null])('refuses %s and keeps what is stored', async (bad) => {
    const policy = { ...stored(), proofHours: bad };
    const r = await run<{ error?: string }>('savePolicy', { policy });
    expect(r.error).toContain('from 1 to 720');
    expect(live().version).toBe(4);
  });
});

describe('the override switch (1b, D86)', () => {
  const project = { projectId: '300', issueTypeId: '7' };

  it('is refused until a security project is chosen, and then saved and put on record', async () => {
    m.listProjectsWithIssueTypes.mockResolvedValue([
      { id: '300', key: 'SEC', name: 'Security', issueTypes: [{ id: '7', name: 'Task' }] },
    ]);
    const on = { overrides: { enabled: true } };
    const refused = await run<{ error?: string }>('savePolicy', {
      policy: stored({ ...on, securityDestination: null }),
    });
    expect(refused.error).toContain('security project');
    expect(live().overrides.enabled).toBe(false);
    expect(
      await run('savePolicy', { policy: stored({ ...on, securityDestination: project }) }),
    ).toMatchObject({ ok: true });
    expect(live().overrides.enabled).toBe(true);
    expect(m.writeLedger).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ overridesEnabled: true }) }),
    );
  });
});

describe('before Enforce is switched on (D83, audit C10)', () => {
  const page = (ids: string[]) => ({
    issues: ids.map((requestTypeId, i) => ({ issueId: `${i}`, requestTypeId })),
    nextPageToken: null,
  });
  const twoProjects = () =>
    stored({
      mappings: { '10': mapped('10'), '20': { ...mapped('20', '2'), projectId: '200' } },
    });
  const preview = (policy: Policy) => run<PreviewResponse>('previewMappingChange', { policy });

  it('counts the open requests of every mapped type and names the gates never seen', async () => {
    m.kv.set('policy', twoProjects());
    m.kv.set('gate:seen:10', 123);
    m.searchOpenRequests.mockImplementation((ids: string[]) =>
      Promise.resolve(ids[0] === '100' ? page(['10', '10', '99']) : page(['20'])),
    );
    expect(await preview({ ...twoProjects(), mode: 'enforce' })).toMatchObject({
      switching: true,
      openRequests: 3,
      capped: false,
      unseenTypeIds: ['20'],
    });
  });

  it('a project that cannot be searched makes the count a minimum, not an error', async () => {
    m.kv.set('policy', twoProjects());
    m.searchOpenRequests.mockImplementation((ids: string[]) =>
      ids[0] === '100' ? Promise.reject(new Error('HTTP 400')) : Promise.resolve(page(['20'])),
    );
    expect(await preview({ ...twoProjects(), mode: 'enforce' })).toMatchObject({
      openRequests: 1,
      capped: true,
    });
  });

  it('does not ask again once Enforce is on', async () => {
    m.kv.set('policy', { ...twoProjects(), mode: 'enforce' });
    expect(await preview({ ...twoProjects(), mode: 'enforce' })).toMatchObject({
      switching: false,
      unseenTypeIds: [],
    });
    expect(m.searchOpenRequests).not.toHaveBeenCalled();
  });

  it('Status shows when each part ran and when each gate was seen', async () => {
    m.kv.set('gate:seen:10', 123);
    m.kv.set('sweep:part:bypasses', { atMs: 5, failed: true });
    const s = await run<SetupData>('getStatus');
    expect(s.gateSeen).toEqual({ '10': 123, '11': null });
    expect(s.sweep?.find((v) => v.part === 'bypasses')?.run).toEqual({ atMs: 5, failed: true });
    expect(s.sweep?.find((v) => v.part === 'metrics')?.run).toBeNull();
  });
});
