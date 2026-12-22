// Phase 3 (D63, D64): the radar's counts run as written against the in-memory database, and a
// run's effects: one campaign per bucket, one ledger entry, a lockdown only when the admin turned
// it on, one security request only with a destination, and the budgeted raise. Mutation-checked:
// a count that includes demo checks, a second lockdown, or a raise that ignores the budget fails.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestDb } from './sqlite';

const m = vi.hoisted(() => ({
  db: null as TestDb | null,
  ledger: [] as { eventId: string; eventType: string; data: Record<string, unknown> }[],
  kvs: new Map<string, unknown>(),
  getPolicy: vi.fn(),
  isMigrationPending: vi.fn(),
  ensureSecurityRequest: vi.fn(),
  reconcileCheck: vi.fn(),
  push: vi.fn(),
  linkRelates: vi.fn(),
}));

vi.mock('@forge/sql', () => ({ sql: {} }));
vi.mock('../../src/forge/sql/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/forge/sql/db')>()),
  exec: (sql: string, ...p: (string | number | boolean | null)[]) =>
    (m.db as TestDb).exec(sql, ...p),
  query: <T>(sql: string, ...p: (string | number | boolean | null)[]) =>
    (m.db as TestDb).query<T>(sql, ...p),
}));
vi.mock('../../src/forge/sql/ledger', () => ({
  writeLedger: (e: { eventId: string; eventType: string; data: Record<string, unknown> }) => {
    if (!m.ledger.some((r) => r.eventId === e.eventId)) m.ledger.push(e);
    return Promise.resolve();
  },
}));
vi.mock('../../src/forge/kvs/store', () => ({
  getPolicy: m.getPolicy,
  getLockdownState: () => Promise.resolve(m.kvs.get('radar:lockdown') ?? null),
  claimLockdownState: (state: unknown) => {
    if (m.kvs.has('radar:lockdown')) return Promise.resolve(false);
    m.kvs.set('radar:lockdown', state);
    return Promise.resolve(true);
  },
  clearLockdownState: () => {
    m.kvs.delete('radar:lockdown');
    return Promise.resolve();
  },
}));
vi.mock('../../src/forge/schema', () => ({ isMigrationPending: m.isMigrationPending }));
vi.mock('../../src/forge/sql/migrations', () => ({ PHASE3_MIGRATION: 'v009_test' }));
vi.mock('../../src/forge/securityRequest', () => ({
  ensureSecurityRequest: m.ensureSecurityRequest,
}));
vi.mock('../../src/forge/reconcile', () => ({ reconcileCheck: m.reconcileCheck }));
vi.mock('../../src/forge/queues', () => ({ radarQueue: { push: m.push } }));
vi.mock('../../src/forge/jira', () => ({ linkRelates: m.linkRelates }));

const radar = await import('../../src/forge/radar');
const counts = await import('../../src/forge/sql/radar');
const { defaultPolicy } = await import('../../src/core/policy');
const { campaignId } = await import('../../src/core/radar');
const { testDb } = await import('./sqlite');

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let db: TestDb;

function check(
  n: number,
  over: { subject?: string; demo?: boolean; at?: number; status?: string } = {},
) {
  db.run(
    `INSERT INTO checks (id, status, score, tier, updated_at_ms, issue_id, issue_key, created_at_ms, subject_account_id, demo)
     VALUES (?, ?, 30, 'elevated', ?, ?, ?, ?, ?, ?)`,
    uuid(n),
    over.status ?? 'open',
    over.at ?? NOW - MIN,
    `i${n}`,
    `ITH-${n}`,
    over.at ?? NOW - MIN,
    over.subject ?? `person-${n}`,
    over.demo ?? false,
  );
}

function privileged(account: string) {
  db.run('INSERT INTO directory (account_id, privileged) VALUES (?, 1)', account);
}

let seq = 0;
function denial(n: number, type = 'owner.denied', at = NOW - MIN) {
  seq += 1;
  db.run(
    'INSERT INTO ledger (event_id, check_id, event_type, data, created_at_ms) VALUES (?, ?, ?, ?, ?)',
    `e${seq}`,
    uuid(n),
    type,
    '{}',
    at,
  );
}

function number(n: number, hash: string, at = NOW - MIN) {
  db.run(
    'INSERT INTO caller_numbers (id, check_id, number_hash, created_at_ms) VALUES (?, ?, ?, ?)',
    `n${n}-${hash}`,
    uuid(n),
    hash,
    at,
  );
}

function cue(n: number, phrase: string, at = NOW - MIN) {
  db.run(
    'INSERT INTO check_cues (check_id, phrase_id, created_at_ms) VALUES (?, ?, ?)',
    uuid(n),
    phrase,
    at,
  );
}

const policy = (over: Partial<ReturnType<typeof defaultPolicy>> = {}) => ({
  ...defaultPolicy(),
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db = testDb();
  m.db = db;
  m.ledger = [];
  m.kvs.clear();
  seq = 0;
  m.getPolicy.mockResolvedValue(policy());
  m.isMigrationPending.mockResolvedValue(false);
  m.reconcileCheck.mockResolvedValue(null);
  m.ensureSecurityRequest.mockResolvedValue({ key: 'SEC-1', created: true });
  m.linkRelates.mockResolvedValue(undefined);
});

describe('the counts (SQLite)', () => {
  it('R1 counts checks on privileged people in the last hour, never demo ones (M)', async () => {
    privileged('max');
    check(1, { subject: 'max' });
    check(2, { subject: 'max' });
    check(3, { subject: 'max', demo: true });
    check(4, { subject: 'max', at: NOW - 2 * HOUR });
    check(5, { subject: 'olivia' });
    const r = await counts.countPrivilegedBurst(NOW);
    expect(r.count).toBe(2);
    expect([...r.checkIds].sort()).toEqual([uuid(1), uuid(2)]);
  });

  it('R2 counts distinct people behind one number, and the hash never leaves', async () => {
    check(1, { subject: 'a' });
    check(2, { subject: 'b' });
    check(3, { subject: 'c', demo: true });
    number(1, 'h1');
    number(2, 'h1');
    number(3, 'h2');
    const r = await counts.countSharedNumber(NOW);
    expect(r).toEqual({
      rule: 'R2',
      count: 2,
      checkIds: expect.arrayContaining([uuid(1), uuid(2)]),
    });
    expect(JSON.stringify(r)).not.toContain('h1');
  });

  it('R2: the same person twice is one person; a demo check never counts (M)', async () => {
    check(1, { subject: 'a' });
    check(2, { subject: 'a' });
    check(3, { subject: 'b', demo: true });
    number(1, 'h1');
    number(2, 'h1');
    number(3, 'h1');
    expect((await counts.countSharedNumber(NOW)).count).toBe(1);
  });

  it('R3 counts checks sharing a phrase id in 24 hours, never demo ones (M)', async () => {
    for (const n of [1, 2, 3]) check(n);
    check(4, { demo: true });
    for (const n of [1, 2, 4]) cue(n, 'urgency:0:aaaaaaaa');
    cue(3, 'urgency:0:bbbbbbbb');
    expect((await counts.countRepeatedPhrase(NOW)).count).toBe(2);
    cue(3, 'urgency:0:aaaaaaaa');
    const r = await counts.countRepeatedPhrase(NOW);
    expect(r.count).toBe(3);
    expect(JSON.stringify(r)).not.toContain('urgency');
  });

  it('R4 counts distinct denied checks in 24 hours, never demo ones (M)', async () => {
    check(1);
    check(2);
    check(3, { demo: true });
    denial(1, 'owner.denied');
    denial(1, 'check.denied');
    denial(2, 'teammate.rejected', NOW - 25 * HOUR);
    denial(3, 'manager.rejected');
    expect((await counts.countDenials(NOW)).count).toBe(1);
    denial(2, 'callback.denied');
    expect((await counts.countDenials(NOW)).count).toBe(2);
  });
});

describe('newest first (D69)', () => {
  it('R2 keeps the newest checks as evidence', async () => {
    for (let n = 1; n <= 12; n += 1) {
      check(n, { subject: `p${n}` });
      number(n, 'h1', NOW - (20 - n) * MIN);
    }
    const r = await counts.countSharedNumber(NOW);
    expect(r.checkIds).toHaveLength(10);
    expect(r.checkIds[0]).toBe(uuid(12));
    expect(r.checkIds).not.toContain(uuid(1));
    expect(r.checkIds).not.toContain(uuid(2));
  });

  it('R4 keeps the newest denied checks first', async () => {
    for (let n = 1; n <= 12; n += 1) {
      check(n);
      denial(n, 'owner.denied', NOW - (20 - n) * MIN);
    }
    const r = await counts.countDenials(NOW);
    expect(r.count).toBe(12);
    expect(r.checkIds).toHaveLength(10);
    expect(r.checkIds[0]).toBe(uuid(12));
    expect(r.checkIds).not.toContain(uuid(1));
  });
});

describe('campaign novelty across a bucket boundary (D69)', () => {
  const DAY = 24 * HOUR;
  // NOW sits inside a day bucket; the next bucket starts at the next multiple of DAY.
  const nextDay = (Math.floor(NOW / DAY) + 1) * DAY + MIN;

  function twoDenials() {
    check(1);
    check(2);
    denial(1);
    denial(2, 'impersonation.reported');
  }

  it('the same evidence after the boundary creates nothing (M)', async () => {
    twoDenials();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect((await radar.runRadar(NOW, () => false)).created).toEqual([campaignId('R4', NOW)]);
    expect(campaignId('R4', nextDay)).not.toBe(campaignId('R4', NOW));
    const again = await radar.runRadar(nextDay, () => false);
    expect(again.created).toEqual([]);
    expect(again.suppressed).toEqual([campaignId('R4', nextDay)]);
    expect(db.row<{ n: number }>('SELECT COUNT(*) AS n FROM campaigns').n).toBe(1);
    expect(m.ledger.filter((e) => e.eventType === 'campaign.detected')).toHaveLength(1);
    expect(log.mock.calls.map((c) => String(c[0]))).toContain(
      `Radar suppressed rule=R4 campaign=${campaignId('R4', nextDay)} reason=no_new_checks`,
    );
    log.mockRestore();
  });

  it('one new check after the boundary creates a campaign', async () => {
    twoDenials();
    await radar.runRadar(NOW, () => false);
    check(3);
    denial(3, 'owner.denied', nextDay - MIN / 2);
    const again = await radar.runRadar(nextDay, () => false);
    expect(again.created).toEqual([campaignId('R4', nextDay)]);
    expect(again.suppressed).toEqual([]);
    expect(db.row<{ n: number }>('SELECT COUNT(*) AS n FROM campaigns').n).toBe(2);
  });

  it('a campaign older than the rule window no longer suppresses', async () => {
    twoDenials();
    await radar.runRadar(NOW - 23 * HOUR, () => false);
    expect(db.row<{ n: number }>('SELECT COUNT(*) AS n FROM campaigns').n).toBe(1);
    // 25 hours later the old campaign is out of R4's 24-hour window.
    expect((await radar.runRadar(NOW + 2 * HOUR, () => false)).suppressed).toEqual([]);
  });

  it('a suppressed hit never starts a lockdown or opens a request (M)', async () => {
    twoDenials();
    await radar.runRadar(NOW, () => false);
    expect(m.kvs.has('radar:lockdown')).toBe(false);
    m.getPolicy.mockResolvedValue(
      policy({
        lockdown: { enabled: true, hours: 4 },
        securityDestination: { projectId: '200', issueTypeId: '10002' },
      }),
    );
    const again = await radar.runRadar(nextDay, () => false);
    expect(again.suppressed).toHaveLength(1);
    expect(again.lockdownStarted).toBeNull();
    expect(m.kvs.has('radar:lockdown')).toBe(false);
    expect(m.reconcileCheck).not.toHaveBeenCalled();
    expect(m.ensureSecurityRequest).not.toHaveBeenCalled();
    expect(m.ledger.map((e) => e.eventType)).toEqual(['campaign.detected']);
  });

  it('a demo campaign never suppresses a live one', async () => {
    twoDenials();
    db.run(
      `INSERT INTO campaigns (id, rule, window_start_ms, window_end_ms, evidence, created_at_ms, demo)
       VALUES ('demo-R4-1', 'R4', 0, 0, ?, ?, TRUE)`,
      JSON.stringify({ checkIds: [uuid(1), uuid(2)] }),
      NOW - HOUR,
    );
    expect((await radar.runRadar(NOW, () => false)).created).toEqual([campaignId('R4', NOW)]);
  });
});

describe('a radar run', () => {
  function twoDenials() {
    check(1);
    check(2);
    denial(1);
    denial(2, 'impersonation.reported');
  }

  it('stores one campaign per bucket and writes campaign.detected once', async () => {
    twoDenials();
    const first = await radar.runRadar(NOW, () => false);
    const second = await radar.runRadar(NOW + MIN, () => false);
    expect(first.created).toEqual([campaignId('R4', NOW)]);
    expect(second.created).toEqual([]);
    expect(db.row<{ n: number }>('SELECT COUNT(*) AS n FROM campaigns').n).toBe(1);
    expect(m.ledger.filter((e) => e.eventType === 'campaign.detected')).toHaveLength(1);
    const evidence = db.row<{ evidence: string }>('SELECT evidence FROM campaigns').evidence;
    expect(JSON.parse(evidence)).toMatchObject({ rule: 'R4', count: 2 });
  });

  it('nothing below a threshold', async () => {
    check(1);
    denial(1);
    expect((await radar.runRadar(NOW, () => false)).hits).toBe(0);
    expect(m.ledger).toEqual([]);
  });

  it('no lockdown unless the admin turned it on (Q1: off by default)', async () => {
    twoDenials();
    const r = await radar.runRadar(NOW, () => false);
    expect(r.lockdownStarted).toBeNull();
    expect(m.kvs.has('radar:lockdown')).toBe(false);
    expect(m.reconcileCheck).not.toHaveBeenCalled();
  });

  it('with lockdown on: one lockdown, recorded on the campaign and in the ledger, then the raise', async () => {
    twoDenials();
    m.getPolicy.mockResolvedValue(policy({ lockdown: { enabled: true, hours: 4 } }));
    const r = await radar.runRadar(NOW, () => false);
    expect(r.lockdownStarted).toBe(campaignId('R4', NOW));
    expect(m.kvs.get('radar:lockdown')).toMatchObject({ untilMs: NOW + 4 * HOUR, rule: 'R4' });
    const row = db.row<{ lockdown_until_ms: number }>('SELECT lockdown_until_ms FROM campaigns');
    expect(row.lockdown_until_ms).toBe(NOW + 4 * HOUR);
    expect(m.ledger.map((e) => e.eventType)).toEqual([
      'campaign.detected',
      'campaign.lockdown_started',
    ]);
    expect(m.reconcileCheck).toHaveBeenCalledWith(
      uuid(1),
      expect.objectContaining({ lockdown: true }),
    );
    expect(r.handled).toBe(2);
  });

  it('a second campaign while a lockdown runs starts no second lockdown (M)', async () => {
    twoDenials();
    m.getPolicy.mockResolvedValue(policy({ lockdown: { enabled: true, hours: 4 } }));
    await radar.runRadar(NOW, () => false);
    privileged('max');
    for (const n of [5, 6, 7]) check(n, { subject: 'max' });
    const r = await radar.runRadar(NOW + MIN, () => false);
    expect(r.created).toEqual([campaignId('R1', NOW + MIN)]);
    expect(r.lockdownStarted).toBeNull();
    expect(m.ledger.filter((e) => e.eventType === 'campaign.lockdown_started')).toHaveLength(1);
  });

  it('the raise stops at the budget and leaves the rest to the sweep (M, amendment 8)', async () => {
    twoDenials();
    for (const n of [3, 4, 5]) check(n);
    m.getPolicy.mockResolvedValue(policy({ lockdown: { enabled: true, hours: 4 } }));
    let calls = 0;
    const r = await radar.runRadar(NOW, () => (calls += 1) > 2);
    expect(r.handled).toBe(2);
    expect(r.left).toBe(3);
    expect(m.reconcileCheck).toHaveBeenCalledTimes(2);
  });

  it('the raise never touches demo or closed checks', async () => {
    twoDenials();
    check(8, { demo: true });
    check(9, { status: 'verified' });
    m.getPolicy.mockResolvedValue(policy({ lockdown: { enabled: true, hours: 4 } }));
    await radar.runRadar(NOW, () => false);
    const raised = m.reconcileCheck.mock.calls.map((c) => c[0] as string);
    expect(raised).not.toContain(uuid(8));
    expect(raised).not.toContain(uuid(9));
  });

  it('a security request only with a destination, through step 6, with request keys only', async () => {
    twoDenials();
    await radar.runRadar(NOW, () => false);
    expect(m.ensureSecurityRequest).not.toHaveBeenCalled();
    db.run('DELETE FROM campaigns');
    m.ledger = [];
    m.getPolicy.mockResolvedValue(
      policy({ securityDestination: { projectId: '200', issueTypeId: '10002' } }),
    );
    await radar.runRadar(NOW, () => false);
    expect(m.ensureSecurityRequest).toHaveBeenCalledTimes(1);
    const arg = m.ensureSecurityRequest.mock.calls[0]?.[0] as {
      ref: string;
      label: string;
      description: string[];
    };
    expect(arg.ref).toBe(`campaign:${campaignId('R4', NOW)}`);
    expect(arg.description.join('\n')).toContain('ITH-1, ITH-2');
    expect(m.ledger.map((e) => e.eventType)).toContain('campaign.security_request');
  });

  it('a new campaign request is linked to each listed request, best effort (item 3)', async () => {
    twoDenials();
    m.getPolicy.mockResolvedValue(
      policy({ securityDestination: { projectId: '200', issueTypeId: '10002' } }),
    );
    m.linkRelates.mockRejectedValueOnce(new Error('403'));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const r = await radar.runRadar(NOW, () => false);
    expect(r.created).toHaveLength(1);
    expect(m.linkRelates.mock.calls.map((c) => c as string[]).sort()).toEqual([
      ['ITH-1', 'SEC-1'],
      ['ITH-2', 'SEC-1'],
    ]);
    const line = log.mock.calls
      .map((c) => String(c[0]))
      .find((l) => l.startsWith('Campaign links'));
    expect(line).toBe(`Campaign links campaign=${campaignId('R4', NOW)} linked=1 failed=1`);
    log.mockRestore();
  });

  it('a reused request is not linked again', async () => {
    twoDenials();
    m.getPolicy.mockResolvedValue(
      policy({ securityDestination: { projectId: '200', issueTypeId: '10002' } }),
    );
    m.ensureSecurityRequest.mockResolvedValue({ key: 'SEC-1', created: false });
    await radar.runRadar(NOW, () => false);
    expect(m.ensureSecurityRequest).toHaveBeenCalledTimes(1);
    expect(m.linkRelates).not.toHaveBeenCalled();
  });

  it('waits for v009', async () => {
    m.isMigrationPending.mockResolvedValue(true);
    twoDenials();
    expect((await radar.runRadar(NOW, () => false)).ran).toBe(false);
  });
});

describe('ending a lockdown (D64)', () => {
  it('the sweep ends it once: campaign row, one ledger entry, KVS cleared', async () => {
    db.run(
      `INSERT INTO campaigns (id, rule, window_start_ms, window_end_ms, evidence, created_at_ms, lockdown_until_ms)
       VALUES ('R4:1', 'R4', 0, 1, '{}', 1, ?)`,
      NOW,
    );
    m.kvs.set('radar:lockdown', { campaignId: 'R4:1', rule: 'R4', startedAtMs: 1, untilMs: NOW });
    expect(await radar.endExpiredLockdown(NOW - 1)).toBe(false);
    expect(await radar.endExpiredLockdown(NOW)).toBe(true);
    expect(await radar.endExpiredLockdown(NOW + 1)).toBe(false);
    expect(m.kvs.has('radar:lockdown')).toBe(false);
    expect(db.row<{ ended_at_ms: number }>('SELECT ended_at_ms FROM campaigns').ended_at_ms).toBe(
      NOW,
    );
    expect(m.ledger.filter((e) => e.eventType === 'campaign.lockdown_ended')).toHaveLength(1);
  });
});

describe('enqueueRadar', () => {
  it('never throws when the queue refuses', async () => {
    m.push.mockRejectedValue(new Error('queue down'));
    await expect(radar.enqueueRadar('created', uuid(1))).resolves.toBeUndefined();
  });
});
