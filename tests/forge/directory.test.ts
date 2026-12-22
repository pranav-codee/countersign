// D38 and D40: the directory import end to end (resolver, then the directory queue's consumer),
// with Jira, SQL and the queue faked and KVS in memory. Nothing is written unless every row is
// good; numbers are stored encrypted, masked and hashed; each person's change is ledgered once,
// with refs and masks only; the baseline runs first; an import holds a lock.
import type { AsyncEvent } from '@forge/events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveSubkey } from '../../src/core/keys';
import { decryptPhone, hashPhone } from '../../src/core/phone';
import type { ExistingEntry, FoundUser } from '../../src/core/directory';
import type { DirectoryJob } from '../../src/forge/queues';

const KEYS = {
  encrypt: deriveSubkey('test-only-secret-that-is-long-enough-0123456789', 'i1', 'phoneEncrypt'),
  hash: deriveSubkey('test-only-secret-that-is-long-enough-0123456789', 'i1', 'phoneHash'),
};

const REFS: Record<string, string> = {
  'olivia-id': '0b6a3c1e-2f4d-4a5b-8c7d-9e0f1a2b3c01',
  'max-id': '0b6a3c1e-2f4d-4a5b-8c7d-9e0f1a2b3c02',
  'nina-id': '0b6a3c1e-2f4d-4a5b-8c7d-9e0f1a2b3c03',
  'admin-id': '0b6a3c1e-2f4d-4a5b-8c7d-9e0f1a2b3c04',
};

const m = vi.hoisted(() => ({
  searchUsers: vi.fn(),
  getUser: vi.fn(),
  keyPresent: vi.fn(),
  existingEntries: vi.fn(),
  getEntry: vi.fn(),
  listAfter: vi.fn(),
  upsert: vi.fn(),
  remove: vi.fn(),
  writeLedger: vi.fn(),
  push: vi.fn(),
  store: new Map<string, unknown>(),
  secrets: new Map<string, unknown>(),
}));

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: (key: string) => Promise.resolve(m.store.get(key)),
    set: (key: string, value: unknown, options?: { keyPolicy?: string }) => {
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && m.store.has(key)) {
        return Promise.reject(new Error('Key already exists'));
      }
      m.store.set(key, value);
      return Promise.resolve();
    },
    delete: (key: string) => {
      m.store.delete(key);
      return Promise.resolve();
    },
    getSecret: (key: string) => Promise.resolve(m.secrets.get(key)),
    setSecret: (key: string, value: unknown) => {
      m.secrets.set(key, value);
      return Promise.resolve();
    },
    deleteSecret: (key: string) => {
      m.secrets.delete(key);
      return Promise.resolve();
    },
  },
}));
vi.mock('../../src/forge/jira', () => ({ searchUsers: m.searchUsers, getUser: m.getUser }));
vi.mock('../../src/forge/secrets', () => ({
  isCodeKeyPresent: m.keyPresent,
  getPhoneKeys: () => KEYS,
}));
vi.mock('../../src/forge/sql/directory', () => ({
  existingEntries: m.existingEntries,
  getDirectoryEntry: m.getEntry,
  listDirectoryAfter: m.listAfter,
  upsertDirectoryEntry: m.upsert,
  removeDirectoryEntry: m.remove,
}));
vi.mock('../../src/forge/sql/ledger', () => ({
  writeLedger: m.writeLedger,
  storedActor: (id: string | null) => Promise.resolve(id ? `ref:${REFS[id] ?? 'unknown'}` : null),
}));
vi.mock('../../src/forge/sql/people', () => ({
  refForAccount: (id: string) => Promise.resolve(REFS[id] ?? 'unknown'),
}));
vi.mock('../../src/forge/sql/db', () => ({ describeError: (e: unknown) => String(e) }));
vi.mock('../../src/forge/queues', () => ({ directoryQueue: { push: m.push } }));

const dir = await import('../../src/forge/directory');
const { importDirectory, removeFromDirectory, runDirectoryJob, runBaseline } = dir;

const PEOPLE: Record<string, string> = {
  'olivia@example.com': 'olivia-id',
  'max@example.com': 'max-id',
  'nina@example.com': 'nina-id',
};

const found = (email: string): FoundUser[] =>
  PEOPLE[email]
    ? [{ accountId: PEOPLE[email], accountType: 'atlassian', active: true, emailAddress: email }]
    : [];

const CSV = [
  'person,manager,phone,privileged',
  'olivia@example.com,max@example.com,+1 202 555 0143,no',
  'max@example.com,,+1 202 555 0178,yes',
].join('\n');

let logs: string[];

/** Runs every queued directory job, continuations included, as the consumer would. */
async function drain(limit = 20): Promise<void> {
  for (let i = 0; i < limit; i += 1) {
    const call = m.push.mock.calls.shift();
    if (!call) return;
    const pushed = call[0] as { body: DirectoryJob };
    await runDirectoryJob({ body: pushed.body, jobId: `job-${i}` } as AsyncEvent<DirectoryJob>);
  }
}

type Entry = { eventId: string; eventType: string; data: Record<string, unknown> };
const entries = (): Entry[] => m.writeLedger.mock.calls.map((c) => c[0] as Entry);
const ofType = (t: string) => entries().filter((e) => e.eventType === t);

const ref = (id: string) => `ref:${REFS[id]}`;

beforeEach(() => {
  vi.clearAllMocks();
  m.push.mockReset();
  m.store.clear();
  m.secrets.clear();
  // The baseline has run on an empty directory: the first import is the initial one.
  m.store.set('directory:baseline', { doneAtMs: 1, rows: 0 });
  logs = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
  m.keyPresent.mockReturnValue(true);
  m.searchUsers.mockImplementation(async (email: string) => found(email));
  m.existingEntries.mockResolvedValue(new Map<string, ExistingEntry>());
  m.push.mockResolvedValue({ jobId: 'j' });
  m.writeLedger.mockResolvedValue('written');
});

const OLIVIA_HASH = hashPhone(KEYS.hash, '+12025550143');
const MAX_HASH = hashPhone(KEYS.hash, '+12025550178');

function existing(over: Partial<Record<'olivia-id' | 'max-id', Partial<ExistingEntry>>> = {}) {
  return new Map<string, ExistingEntry>([
    [
      'olivia-id',
      {
        accountId: 'olivia-id',
        managerAccountId: 'max-id',
        phoneHash: OLIVIA_HASH,
        phoneMasked: '•••• 43',
        privileged: false,
        managerSetAtMs: null,
        phoneSetAtMs: null,
        ...over['olivia-id'],
      },
    ],
    [
      'max-id',
      {
        accountId: 'max-id',
        managerAccountId: null,
        phoneHash: MAX_HASH,
        phoneMasked: '•••• 78',
        privileged: true,
        managerSetAtMs: null,
        phoneSetAtMs: null,
        ...over['max-id'],
      },
    ],
  ]);
}

describe('importDirectory (the resolver)', () => {
  it('checks every row, then queues the writes and returns the counts', async () => {
    const r = await importDirectory(CSV, 'admin-id');
    expect(r).toMatchObject({
      ok: true,
      running: true,
      counts: {
        rows: 2,
        added: 2,
        updated: 0,
        unchanged: 0,
        withPhone: 2,
        withManager: 1,
        privileged: 1,
      },
    });
    // Nothing is written yet: the consumer does it.
    expect(m.upsert).not.toHaveBeenCalled();
    expect(m.push).toHaveBeenCalledOnce();
    expect(m.store.get('directory:import:running')).toMatchObject({
      owner: (r as { importId: string }).importId,
    });
    expect(m.store.get('directory:import')).toMatchObject({
      state: 'running',
      written: 0,
      total: 2,
    });
  });

  it('stores the job encrypted, with no email and no clear number', async () => {
    await importDirectory(CSV, 'admin-id');
    expect(m.secrets.size).toBeGreaterThan(0);
    const all = JSON.stringify([...m.secrets.values()]);
    for (const secret of ['example.com', '0143', '0178', '+1 202']) {
      expect(all).not.toContain(secret);
    }
    // Nothing of the job is in the plain store either.
    const plain = JSON.stringify([...m.store.values()]);
    expect(plain).not.toContain('phoneEnc');
  });

  it('looks each person up once, even when they appear as person and manager', async () => {
    await importDirectory(CSV, 'admin-id');
    expect(m.searchUsers).toHaveBeenCalledTimes(2);
  });

  it('writes nothing when a person cannot be found, and names the line', async () => {
    const r = await importDirectory(`${CSV}\nnobody@example.com,,,`, 'admin-id');
    expect(r).toEqual({
      ok: false,
      errors: [{ line: 4, message: 'Person: No active account has this email.' }],
    });
    expect(m.push).not.toHaveBeenCalled();
    expect(m.writeLedger).not.toHaveBeenCalled();
    expect(m.store.has('directory:import:running')).toBe(false);
  });

  it('reports a manager who cannot be found', async () => {
    const r = await importDirectory(
      'person,manager,phone,privileged\nolivia@example.com,boss@example.com,,',
      'a',
    );
    expect(r).toEqual({
      ok: false,
      errors: [{ line: 2, message: 'Manager: No active account has this email.' }],
    });
  });

  it('checks an account id with Jira, and refuses an app', async () => {
    m.getUser.mockResolvedValue({
      accountId: '5b10ac8d82e05b22cc7d4ef5',
      accountType: 'app',
      active: true,
      emailAddress: null,
    });
    const r = await importDirectory(
      'person,manager,phone,privileged\n5b10ac8d82e05b22cc7d4ef5,,,',
      'a',
    );
    expect(r).toEqual({
      ok: false,
      errors: [{ line: 2, message: 'Person: This id is an app, not a person.' }],
    });
  });

  it('refuses numbers while the key is missing, before asking Jira anything', async () => {
    m.keyPresent.mockReturnValue(false);
    const r = await importDirectory(CSV, 'admin-id');
    expect(r.ok).toBe(false);
    expect(m.searchUsers).not.toHaveBeenCalled();
    expect(m.push).not.toHaveBeenCalled();
  });

  it('imports rows without numbers while the key is missing', async () => {
    m.keyPresent.mockReturnValue(false);
    const r = await importDirectory(
      'person,manager,phone,privileged\nolivia@example.com,max@example.com,,',
      'a',
    );
    expect(r.ok).toBe(true);
    await drain();
    expect(m.upsert.mock.calls[0]?.[0]).toMatchObject({ phoneEnc: null, phoneHash: null });
  });

  it('waits for the baseline (D40)', async () => {
    m.store.delete('directory:baseline');
    const r = await importDirectory(CSV, 'admin-id');
    expect(r).toEqual({
      ok: false,
      errors: [{ line: 0, message: expect.stringContaining('recording the current directory') }],
    });
    expect(m.searchUsers).not.toHaveBeenCalled();
  });

  it('refuses a second import while one runs', async () => {
    await importDirectory(CSV, 'admin-id');
    const r = await importDirectory(CSV, 'admin-id');
    expect(r).toEqual({
      ok: false,
      errors: [{ line: 0, message: 'An import is running. Try again when it finishes.' }],
    });
    expect(m.push).toHaveBeenCalledOnce();
    // Refused before asking Jira about anyone: only the first import looked people up.
    expect(m.searchUsers).toHaveBeenCalledTimes(2);
  });

  describe('plans under the lock (audit finding 7)', () => {
    it('holds the lock before it reads the entries it compares against', async () => {
      let heldWhileReading = false;
      m.existingEntries.mockImplementation(() => {
        heldWhileReading = m.store.has('directory:import:running');
        return Promise.resolve(new Map<string, ExistingEntry>());
      });
      await importDirectory(CSV, 'admin-id');
      expect(heldWhileReading).toBe(true);
    });

    it('a removal while the import is planning is refused, so the plan cannot go stale', async () => {
      let removal: string | null = null;
      m.existingEntries.mockImplementation(async () => {
        removal = await removeFromDirectory('olivia-id', 'admin-id');
        return existing();
      });
      const r = await importDirectory(CSV, 'admin-id');
      expect(removal).toBe('import_running');
      expect(m.remove).not.toHaveBeenCalled();
      expect(r).toMatchObject({ ok: true });
    });

    it('gives the lock back when planning fails', async () => {
      m.existingEntries.mockRejectedValue(new Error('sql down'));
      await expect(importDirectory(CSV, 'admin-id')).rejects.toThrow('sql down');
      expect(m.store.has('directory:import:running')).toBe(false);
    });

    it('gives the lock back when the plan refuses the file', async () => {
      // An email and an account id for the same person: only the plan sees they are one account.
      m.getUser.mockResolvedValue({
        accountId: 'olivia-id',
        accountType: 'atlassian',
        active: true,
        emailAddress: 'olivia@example.com',
      });
      const r = await importDirectory(
        ['person,manager,phone,privileged', 'olivia@example.com,5b10ac8d82e05b22cc7d4ef5,,no'].join(
          '\n',
        ),
        'admin-id',
      );
      expect(r).toEqual({
        ok: false,
        errors: [expect.objectContaining({ message: expect.stringContaining('own manager') })],
      });
      // The lookups passed, so the lock was taken; the plan's refusal gave it back.
      expect(m.existingEntries).toHaveBeenCalled();
      expect(m.store.has('directory:import:running')).toBe(false);
      expect(m.push).not.toHaveBeenCalled();
    });
  });

  it('gives the lock back when the job cannot be queued', async () => {
    m.push.mockRejectedValueOnce(new Error('queue down'));
    await expect(importDirectory(CSV, 'admin-id')).rejects.toThrow('queue down');
    expect(m.store.has('directory:import:running')).toBe(false);
  });
});

describe('the import consumer (D40)', () => {
  it('stores each number encrypted, masked and hashed', async () => {
    await importDirectory(CSV, 'admin-id');
    await drain();
    expect(m.upsert).toHaveBeenCalledTimes(2);
    const olivia = m.upsert.mock.calls[0]?.[0] as { phoneEnc: string };
    expect(olivia).toMatchObject({
      accountId: 'olivia-id',
      managerAccountId: 'max-id',
      phoneMasked: '•••• 43',
      phoneHash: OLIVIA_HASH,
      privileged: false,
      source: 'csv',
    });
    expect(olivia.phoneEnc).not.toContain('0143');
    expect(decryptPhone(KEYS.encrypt, 'olivia-id', olivia.phoneEnc)).toBe('+12025550143');
  });

  it("ledgers each person's changes with refs and masks, then one summary", async () => {
    const r = (await importDirectory(CSV, 'admin-id')) as { importId: string };
    await drain();
    const id = r.importId;
    expect(ofType('directory.manager_changed')).toEqual([
      expect.objectContaining({
        eventId: `directory.manager_changed:${id}:${REFS['olivia-id']}`,
        data: { person: ref('olivia-id'), oldManager: null, newManager: ref('max-id') },
      }),
    ]);
    expect(ofType('directory.privileged_changed')).toEqual([
      expect.objectContaining({
        data: { person: ref('max-id'), old: null, new: true },
      }),
    ]);
    expect(ofType('directory.phone_changed').map((e) => e.data)).toEqual([
      { person: ref('olivia-id'), oldMasked: null, newMasked: '•••• 43' },
      { person: ref('max-id'), oldMasked: null, newMasked: '•••• 78' },
    ]);
    const summary = ofType('directory.imported');
    expect(summary).toHaveLength(1);
    expect(summary[0]?.eventId).toBe(`directory.imported:${id}`);
    expect(entries().at(-1)?.eventType).toBe('directory.imported');
    const stored = JSON.stringify(entries().map((e) => e.data));
    for (const secret of ['olivia-id', 'max-id', 'example.com', '0143', '0178', OLIVIA_HASH]) {
      expect(stored).not.toContain(secret);
    }
  });

  it('writes the row before its entries', async () => {
    const order: string[] = [];
    m.upsert.mockImplementation(async () => {
      order.push('row');
    });
    m.writeLedger.mockImplementation(async (e: Entry) => {
      order.push(e.eventType);
      return 'written';
    });
    await importDirectory(
      'person,manager,phone,privileged\nolivia@example.com,max@example.com,,',
      'admin-id',
    );
    await drain();
    expect(order).toEqual(['row', 'directory.manager_changed', 'directory.imported']);
  });

  it('finishes: progress done, job deleted, lock released', async () => {
    await importDirectory(CSV, 'admin-id');
    await drain();
    expect(m.store.get('directory:import')).toMatchObject({ state: 'done', written: 2 });
    expect(m.store.has('directory:import:running')).toBe(false);
    expect(m.secrets.size).toBe(0);
  });

  it('the initial import leaves the set-at times empty; a later one sets them (D41, D42)', async () => {
    await importDirectory(CSV, 'admin-id');
    await drain();
    expect(m.upsert.mock.calls[0]?.[0]).toMatchObject({ managerSetAtMs: null, phoneSetAtMs: null });
    expect(m.store.has('directory:initialImport')).toBe(true);

    m.upsert.mockClear();
    m.existingEntries.mockResolvedValue(existing());
    const before = Date.now();
    // Olivia's manager changes to Nina; her number stays.
    await importDirectory(
      [
        'person,manager,phone,privileged',
        'olivia@example.com,nina@example.com,+1 202 555 0143,no',
      ].join('\n'),
      'admin-id',
    );
    await drain();
    const row = m.upsert.mock.calls[0]?.[0] as { managerSetAtMs: number; phoneSetAtMs: null };
    expect(row.managerSetAtMs).toBeGreaterThanOrEqual(before);
    expect(row.phoneSetAtMs).toBeNull();
  });

  it('keeps an earlier set-at time for a value that did not change', async () => {
    m.store.set('directory:initialImport', { source: 'baseline', atMs: 1 });
    m.existingEntries.mockResolvedValue(
      existing({ 'olivia-id': { managerSetAtMs: 123, phoneSetAtMs: 456 } }),
    );
    await importDirectory(
      'person,manager,phone,privileged\nolivia@example.com,max@example.com,+1 202 555 0143,yes',
      'admin-id',
    );
    await drain();
    expect(m.upsert.mock.calls[0]?.[0]).toMatchObject({
      managerSetAtMs: 123,
      phoneSetAtMs: 456,
      privileged: true,
    });
    expect(ofType('directory.privileged_changed').map((e) => e.data)).toEqual([
      { person: ref('olivia-id'), old: false, new: true },
    ]);
  });

  it('records a number change whose last digits stayed the same', async () => {
    m.store.set('directory:initialImport', { source: 'baseline', atMs: 1 });
    m.existingEntries.mockResolvedValue(
      existing({ 'olivia-id': { phoneHash: hashPhone(KEYS.hash, '+12025559943') } }),
    );
    await importDirectory(
      'person,manager,phone,privileged\nolivia@example.com,max@example.com,+1 202 555 0143,no',
      'admin-id',
    );
    await drain();
    expect(ofType('directory.phone_changed').map((e) => e.data)).toEqual([
      {
        person: ref('olivia-id'),
        oldMasked: '•••• 43',
        newMasked: '•••• 43',
        sameLastDigits: true,
      },
    ]);
  });

  it('a second import of the same file changes nothing and ledgers no person', async () => {
    m.existingEntries.mockResolvedValue(existing());
    const r = await importDirectory(CSV, 'admin-id');
    expect(r).toMatchObject({ ok: true, counts: { added: 0, updated: 0, unchanged: 2 } });
    await drain();
    expect(m.upsert).not.toHaveBeenCalled();
    expect(entries().map((e) => e.eventType)).toEqual(['directory.imported']);
  });

  it('resumes from the rows already written, and a retry writes no duplicate id', async () => {
    const r = (await importDirectory(CSV, 'admin-id')) as { importId: string };
    // The first run dies after writing Olivia's row and entries.
    let rows = 0;
    m.upsert.mockImplementation(async () => {
      rows += 1;
      if (rows === 2) throw new Error('SQL timeout');
    });
    await expect(drain()).rejects.toThrow('SQL timeout');
    expect(m.store.get('directory:import')).toMatchObject({ state: 'running' });
    // The platform retries the event: the consumer starts again from `written` (0 here: it
    // saves progress every 10 rows), so Olivia's entries are offered again with the same ids.
    m.upsert.mockReset();
    await runDirectoryJob({
      body: { kind: 'import', importId: r.importId },
      jobId: 'retry',
    } as AsyncEvent<DirectoryJob>);
    const ids = entries().map((e) => e.eventId);
    const olivia = ids.filter((id) => id.startsWith('directory.manager_changed:'));
    expect(new Set(olivia).size).toBe(1);
    expect(m.store.get('directory:import')).toMatchObject({ state: 'done' });
  });

  it('drops a job that is not the running import', async () => {
    await runDirectoryJob({
      body: { kind: 'import', importId: 'old' },
      jobId: 'x',
    } as AsyncEvent<DirectoryJob>);
    // And while another import runs, it leaves that import alone.
    await importDirectory(CSV, 'admin-id');
    await runDirectoryJob({
      body: { kind: 'import', importId: 'old' },
      jobId: 'y',
    } as AsyncEvent<DirectoryJob>);
    expect(m.upsert).not.toHaveBeenCalled();
    expect(m.writeLedger).not.toHaveBeenCalled();
    expect(m.store.get('directory:import')).toMatchObject({ state: 'running', written: 0 });
    expect(m.store.has('directory:import:running')).toBe(true);
  });

  it('never logs an email, a number or an account id', async () => {
    await importDirectory(CSV, 'admin-id');
    await drain();
    await importDirectory('person\nnobody@example.com', 'admin-id');
    const all = logs.join('\n');
    for (const secret of ['example.com', '0143', 'olivia-id', 'max-id', 'admin-id']) {
      expect(all).not.toContain(secret);
    }
  });
});

describe('a stalled import', () => {
  it('is resumed by the sweep or the Resume button, not while it still runs', async () => {
    await importDirectory(CSV, 'admin-id');
    m.push.mockClear();
    expect(await dir.resumeStalledImport()).toBe(false);
    const p = m.store.get('directory:import') as { updatedAtMs: number };
    m.store.set('directory:import', { ...p, updatedAtMs: Date.now() - 11 * 60_000 });
    expect(await dir.resumeStalledImport()).toBe(true);
    expect(m.push).toHaveBeenCalledOnce();
    await drain();
    expect(m.store.get('directory:import')).toMatchObject({ state: 'done' });
  });
});

describe('the baseline (D40)', () => {
  const row = (accountId: string, managerAccountId: string | null) => ({
    accountId,
    managerAccountId,
    phoneEnc: 'x',
    phoneMasked: '•••• 43',
    phoneHash: 'h',
    privileged: false,
    source: 'csv',
    createdAtMs: 1,
    updatedAtMs: 1,
  });

  beforeEach(() => {
    m.store.delete('directory:baseline');
  });

  it('records each existing row once, then marks itself done and the initial import', async () => {
    m.listAfter.mockResolvedValueOnce([row('max-id', null), row('olivia-id', 'max-id')]);
    await runBaseline();
    const base = ofType('directory.baseline');
    expect(base.map((e) => e.eventId)).toEqual([
      `directory.baseline:${REFS['max-id']}`,
      `directory.baseline:${REFS['olivia-id']}`,
    ]);
    expect(base[1]?.data).toEqual({
      person: ref('olivia-id'),
      manager: ref('max-id'),
      privileged: false,
      phoneMasked: '•••• 43',
    });
    expect(m.store.get('directory:baseline')).toMatchObject({ rows: 2 });
    expect(m.store.has('directory:initialImport')).toBe(true);
  });

  it('on an empty directory, leaves the initial import to the first real import', async () => {
    m.listAfter.mockResolvedValueOnce([]);
    await runBaseline();
    expect(m.writeLedger).not.toHaveBeenCalled();
    expect(m.store.get('directory:baseline')).toMatchObject({ rows: 0 });
    expect(m.store.has('directory:initialImport')).toBe(false);
  });

  it('runs once', async () => {
    m.store.set('directory:baseline', { doneAtMs: 1, rows: 3 });
    await runBaseline();
    expect(m.listAfter).not.toHaveBeenCalled();
    await dir.queueBaselineIfNeeded();
    expect(m.push).not.toHaveBeenCalled();
  });

  it('is queued after migrations until it has run', async () => {
    await dir.queueBaselineIfNeeded();
    expect(m.push).toHaveBeenCalledWith({ body: { kind: 'baseline' } });
  });
});

describe('removeFromDirectory', () => {
  beforeEach(() => {
    m.getEntry.mockResolvedValue({
      accountId: 'olivia-id',
      managerAccountId: 'max-id',
      phoneMasked: '•••• 43',
      privileged: true,
    });
  });

  it('ledgers the removal with refs and the old values, never the account id', async () => {
    m.remove.mockResolvedValue(true);
    expect(await removeFromDirectory('olivia-id', 'admin-id')).toBe('removed');
    const entry = entries()[0];
    expect(entry?.eventType).toBe('directory.removed');
    expect(entry?.data).toEqual({
      person: ref('olivia-id'),
      removed: 1,
      oldManager: ref('max-id'),
      wasPrivileged: true,
      oldPhoneMasked: '•••• 43',
    });
    expect(JSON.stringify(entry?.data)).not.toContain('olivia-id');
    expect(m.store.has('directory:import:running')).toBe(false);
  });

  it('writes nothing when the row was already gone', async () => {
    m.remove.mockResolvedValue(false);
    expect(await removeFromDirectory('olivia-id', 'admin-id')).toBe('absent');
    expect(m.writeLedger).not.toHaveBeenCalled();
  });

  it('is refused while an import runs', async () => {
    await importDirectory(CSV, 'admin-id');
    expect(await removeFromDirectory('olivia-id', 'admin-id')).toBe('import_running');
    expect(m.remove).not.toHaveBeenCalled();
  });
});

describe('a removal whose ledger entry failed is completed once (audit finding 10)', () => {
  // The directory row and the ledger as small fakes: the delete removes the row, and the ledger
  // keeps one entry per event id, as the real append does.
  let rowPresent: boolean;
  let ledger: Map<string, Entry>;
  const removals = () => [...ledger.values()].filter((e) => e.eventType === 'directory.removed');

  beforeEach(() => {
    rowPresent = true;
    ledger = new Map();
    m.getEntry.mockImplementation(async (id: string) =>
      rowPresent && id === 'olivia-id'
        ? {
            accountId: 'olivia-id',
            managerAccountId: 'max-id',
            phoneMasked: '•••• 43',
            privileged: true,
          }
        : null,
    );
    m.remove.mockImplementation(async () => {
      const was = rowPresent;
      rowPresent = false;
      return was;
    });
    m.writeLedger.mockImplementation(async (e: Entry) => {
      if (!ledger.has(e.eventId)) ledger.set(e.eventId, e);
      return 'written';
    });
  });

  it('a failed entry after the delete is written by the next removal, exactly once', async () => {
    m.writeLedger.mockRejectedValueOnce(new Error('ledger down'));
    await expect(removeFromDirectory('olivia-id', 'admin-id')).rejects.toThrow('ledger down');
    expect(rowPresent).toBe(false);
    expect(removals()).toHaveLength(0);
    expect(m.store.has('directory:import:running')).toBe(false);
    expect(m.store.has('directory:pending-removal')).toBe(true);

    // The admin tries again: the row is gone, and the stopped removal is recorded first.
    expect(await removeFromDirectory('olivia-id', 'admin-id')).toBe('absent');
    expect(removals()).toHaveLength(1);
    expect(removals()[0]?.data).toMatchObject({
      person: ref('olivia-id'),
      oldManager: ref('max-id'),
    });
    expect(m.store.has('directory:pending-removal')).toBe(false);
    expect(await dir.completePendingRemoval()).toBe('none');
    expect(removals()).toHaveLength(1);
  });

  it('the sweep completes it too, and a second run changes nothing', async () => {
    m.writeLedger.mockRejectedValueOnce(new Error('ledger down'));
    await expect(removeFromDirectory('olivia-id', 'admin-id')).rejects.toThrow();
    expect(await dir.completePendingRemoval()).toBe('recorded');
    expect(await dir.completePendingRemoval()).toBe('none');
    expect(removals()).toHaveLength(1);
    expect(m.store.has('directory:import:running')).toBe(false);
  });

  it('an entry written before a failure to clear the record is not written twice', async () => {
    await removeFromDirectory('olivia-id', 'admin-id');
    // Simulate the record surviving: put the same intent back.
    const id = [...ledger.keys()][0]?.split(':')[1] ?? '';
    m.store.set('directory:pending-removal', {
      intentId: id,
      accountId: 'olivia-id',
      actorAccountId: 'admin-id',
      data: {},
      atMs: 1,
    });
    expect(await dir.completePendingRemoval()).toBe('recorded');
    expect(removals()).toHaveLength(1);
  });

  it('a delete that never happened records nothing', async () => {
    m.remove.mockRejectedValueOnce(new Error('sql down'));
    await expect(removeFromDirectory('olivia-id', 'admin-id')).rejects.toThrow('sql down');
    expect(await dir.completePendingRemoval()).toBe('dropped');
    expect(removals()).toHaveLength(0);
  });

  it('an import records a stopped removal before it can add the row back', async () => {
    m.writeLedger.mockRejectedValueOnce(new Error('ledger down'));
    await expect(removeFromDirectory('olivia-id', 'admin-id')).rejects.toThrow();
    await importDirectory(CSV, 'admin-id');
    expect(removals()).toHaveLength(1);
    expect(m.store.has('directory:pending-removal')).toBe(false);
  });

  it('waits while an import holds the lock', async () => {
    m.writeLedger.mockRejectedValueOnce(new Error('ledger down'));
    await expect(removeFromDirectory('olivia-id', 'admin-id')).rejects.toThrow();
    m.store.set('directory:import:running', { owner: 'imp', takenAtMs: 1 });
    expect(await dir.completePendingRemoval()).toBe('busy');
    expect(m.store.has('directory:pending-removal')).toBe(true);
  });
});
