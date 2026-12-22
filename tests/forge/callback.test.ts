// Step 5: the callback on the server. Reveal (decrypt for this agent, ledger first, keep a tag
// of the number) and Record (reveal required, number unchanged, attestations, slot, deny path),
// and the one source of callback agents. SQL, the ledger, KVS, Jira and reconcile are mocked at
// their module boundaries; the crypto is real.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { numberTag } from '../../src/core/callbackTag';
import { UPGRADE_PENDING_ACTION_TEXT } from '../../src/core/panelView';
import { encryptPhone } from '../../src/core/phone';
import type { Check, Factor } from '../../src/forge/sql/records';

const KEYS = { encrypt: Buffer.alloc(32, 1), hash: Buffer.alloc(32, 2) };
const NUMBER = '+12025550143';
const HASH = 'h'.repeat(64);

const m = vi.hoisted(() => ({
  enqueueImpersonation: vi.fn(),
  onePersonMayPlayAll: vi.fn(),
  records: {
    denyCheck: vi.fn(),
    getCheckByIssue: vi.fn(),
    insertFactor: vi.fn(),
    listFactors: vi.fn(),
    listSignals: vi.fn(),
    raiseSignal: vi.fn(),
  },
  directory: {
    getDirectoryEntry: vi.fn(),
    getDirectoryTimes: vi.fn(),
    getPhoneOnFile: vi.fn(),
    phoneFactsFor: vi.fn(),
  },
  kvs: { getReveal: vi.fn(), setReveal: vi.fn() },
  writeLedger: vi.fn(),
  canTransitionIssue: vi.fn(),
  reconcileQuietly: vi.fn(),
  isMigrationPending: vi.fn(),
  getPhoneKeys: vi.fn(),
}));

vi.mock('../../src/forge/sql/records', () => m.records);
vi.mock('../../src/forge/kvs/demo', () => ({ onePersonMayPlayAll: m.onePersonMayPlayAll }));
vi.mock('../../src/forge/sql/directory', () => m.directory);
vi.mock('../../src/forge/kvs/callback', () => m.kvs);
vi.mock('../../src/forge/sql/ledger', () => ({ writeLedger: m.writeLedger }));
vi.mock('../../src/forge/jira', () => ({
  canTransitionIssue: m.canTransitionIssue,
  JiraError: class JiraError extends Error {},
}));
vi.mock('../../src/forge/impersonation', () => ({
  enqueueImpersonation: m.enqueueImpersonation,
}));
vi.mock('../../src/forge/reconcile', () => ({ reconcileQuietly: m.reconcileQuietly }));
vi.mock('../../src/forge/schema', () => ({ isMigrationPending: m.isMigrationPending }));
vi.mock('../../src/forge/sql/migrations', () => ({
  FACTOR_STATUS_WIDTH_MIGRATION: 'v007_factors_status_width',
}));
vi.mock('../../src/forge/sql/db', () => ({
  isDuplicateKey: (e: unknown) => String(e).includes('Duplicate entry'),
}));
vi.mock('../../src/forge/secrets', () => {
  class MissingCodeKeyError extends Error {}
  return {
    getPhoneKeys: m.getPhoneKeys,
    MissingCodeKeyError,
    MISSING_KEY_MESSAGE: 'key missing',
  };
});

const cb = await import('../../src/forge/callback');
const { callbackAgentIds } = await import('../../src/forge/callbacks');

const ISSUE = { id: '1001', key: 'ITH-70' };
const SUBJECT = 'olivia';
const MANAGER = 'max';
const AGENT = 'agent';

function check(over: Partial<Check> = {}): Check {
  return {
    id: 'c1',
    issueId: ISSUE.id,
    issueKey: ISSUE.key,
    projectId: '100',
    requestTypeId: '10',
    subjectAccountId: SUBJECT,
    subjectSource: 'created_event',
    category: 'authentication_reset',
    channel: 'jira',
    score: 30,
    tier: 'elevated',
    tierFloor: null,
    policyVersion: 1,
    status: 'open',
    ownerChecksSent: 0,
    createdAtMs: 1,
    updatedAtMs: 1,
    cantSignInAtMs: null,
    demo: false,
    ...over,
  };
}

function callbackRow(over: Partial<Factor> = {}): Factor {
  return {
    id: 'f1',
    checkId: 'c1',
    type: 'callback',
    status: 'not_reached',
    subjectAccountId: SUBJECT,
    confirmationIssueId: null,
    confirmationIssueKey: null,
    codeHash: null,
    codeExpiresAtMs: null,
    codesIssued: 0,
    attempts: 0,
    sentByAccountId: AGENT,
    expiresAtMs: null,
    createdAtMs: 1,
    updatedAtMs: 1,
    finishedAtMs: 1,
    approverAccountId: null,
    slot: 1,
    ...over,
  };
}

type Entry = { eventId: string; eventType: string; actorAccountId: string | null; data: object };
const entries = () => m.writeLedger.mock.calls.map((c) => c[0] as Entry);
const types = () => entries().map((e) => e.eventType);
const inserted = () => m.records.insertFactor.mock.calls[0]?.[0] as Factor | undefined;
const goodReveal = () => ({ numberTag: numberTag(KEYS.hash, 'c1', HASH), atMs: Date.now() - 1000 });
let logs: string[];
let order: string[];

beforeEach(() => {
  vi.clearAllMocks();
  logs = [];
  order = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
  m.isMigrationPending.mockResolvedValue(false);
  m.onePersonMayPlayAll.mockResolvedValue(false);
  m.canTransitionIssue.mockResolvedValue(true);
  m.getPhoneKeys.mockReturnValue(KEYS);
  m.records.getCheckByIssue.mockResolvedValue(check());
  m.records.listFactors.mockResolvedValue([]);
  m.records.listSignals.mockResolvedValue([]);
  m.records.denyCheck.mockResolvedValue(true);
  m.records.raiseSignal.mockResolvedValue(false);
  m.records.insertFactor.mockImplementation(() => {
    order.push('insert');
    return Promise.resolve();
  });
  m.directory.getDirectoryEntry.mockResolvedValue({
    accountId: SUBJECT,
    managerAccountId: MANAGER,
    phoneMasked: '•••• 43',
    phoneHash: HASH,
    privileged: false,
  });
  m.directory.getDirectoryTimes.mockResolvedValue({ managerSetAtMs: null, phoneSetAtMs: null });
  m.directory.getPhoneOnFile.mockResolvedValue({
    phoneEnc: encryptPhone(KEYS.encrypt, SUBJECT, NUMBER, (n) => Buffer.alloc(n, 9)),
    phoneHash: HASH,
  });
  m.directory.phoneFactsFor.mockResolvedValue({ hasNumber: true, setAtMs: null, sharedWith: 0 });
  m.kvs.getReveal.mockResolvedValue(goodReveal());
  m.kvs.setReveal.mockImplementation(() => {
    order.push('token');
    return Promise.resolve();
  });
  m.writeLedger.mockImplementation((e: Entry) => {
    order.push(e.eventType);
    return Promise.resolve();
  });
  m.reconcileQuietly.mockResolvedValue(null);
});

describe('reveal', () => {
  it('returns the number to this agent, ledgers the reveal first with no digits, keeps a tag', async () => {
    const r = await cb.revealCallbackNumber(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: true, number: NUMBER });
    const e = entries().find((x) => x.eventType === 'callback.number_revealed');
    expect(e).toMatchObject({ actorAccountId: AGENT, data: {} });
    expect(JSON.stringify(entries())).not.toContain('0143');
    expect(JSON.stringify(entries())).not.toContain('••••');
    expect(order.indexOf('callback.number_revealed')).toBeLessThan(order.indexOf('token'));
    expect(m.kvs.setReveal).toHaveBeenCalledWith('c1', AGENT, {
      numberTag: numberTag(KEYS.hash, 'c1', HASH),
      atMs: expect.any(Number),
    });
    expect(logs).toContain('Callback number revealed check=c1');
    expect(logs.join('\n')).not.toContain('0143');
  });

  it('each reveal is its own entry', async () => {
    await cb.revealCallbackNumber(ISSUE, AGENT);
    await cb.revealCallbackNumber(ISSUE, AGENT);
    const ids = entries()
      .filter((e) => e.eventType === 'callback.number_revealed')
      .map((e) => e.eventId);
    expect(new Set(ids).size).toBe(2);
  });

  it('no number when the ledger write fails', async () => {
    m.writeLedger.mockRejectedValue(new Error('sql down'));
    await expect(cb.revealCallbackNumber(ISSUE, AGENT)).rejects.toThrow('sql down');
    expect(m.kvs.setReveal).not.toHaveBeenCalled();
  });

  it('refuses the subject with the D23 entry, and shows nothing', async () => {
    const r = await cb.revealCallbackNumber(ISSUE, SUBJECT);
    expect(r).toMatchObject({ ok: false });
    expect(types()).toEqual(['verify.self_refused']);
  });

  it('refuses the manager on file, and ledgers it', async () => {
    const r = await cb.revealCallbackNumber(ISSUE, MANAGER);
    expect(r).toMatchObject({
      ok: false,
      message: "You are this person's manager on file, so another agent must make the callback.",
    });
    expect(entries()).toEqual([
      expect.objectContaining({
        eventType: 'callback.refused',
        actorAccountId: MANAGER,
        data: { action: 'reveal', reason: 'is_manager' },
      }),
    ]);
  });

  it("audit C12: on a demo check in a real account's name, the manager is still refused (M)", async () => {
    m.records.getCheckByIssue.mockResolvedValue(check({ demo: true }));
    expect(await cb.revealCallbackNumber(ISSUE, MANAGER)).toMatchObject({ ok: false });
    m.onePersonMayPlayAll.mockResolvedValue(true);
    expect(await cb.revealCallbackNumber(ISSUE, MANAGER)).toMatchObject({ ok: true });
  });

  it('audit C12: a number the demo loader wrote counts as set today on a real request (M)', async () => {
    const row = {
      accountId: SUBJECT,
      managerAccountId: MANAGER,
      phoneMasked: '•••• 43',
      phoneHash: HASH,
      privileged: false,
      source: 'demo',
    };
    m.directory.getDirectoryEntry.mockResolvedValue(row);
    const given = () =>
      m.directory.phoneFactsFor.mock.lastCall?.[1] as { phoneSetAtMs: number | null };
    await cb.revealCallbackNumber(ISSUE, AGENT);
    expect(given().phoneSetAtMs).not.toBeNull();
    m.records.getCheckByIssue.mockResolvedValue(check({ demo: true }));
    await cb.revealCallbackNumber(ISSUE, AGENT);
    expect(given().phoneSetAtMs).toBeNull();
  });

  it('a number copied to another row fails to decrypt, with no reveal entry', async () => {
    m.directory.getPhoneOnFile.mockResolvedValue({
      phoneEnc: encryptPhone(KEYS.encrypt, 'someone-else', NUMBER, (n) => Buffer.alloc(n, 9)),
      phoneHash: HASH,
    });
    const r = await cb.revealCallbackNumber(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("can't be read") });
    expect(types()).not.toContain('callback.number_revealed');
  });

  it('without a number on file there is nothing to reveal', async () => {
    m.directory.getPhoneOnFile.mockResolvedValue({ phoneEnc: null, phoneHash: null });
    const r = await cb.revealCallbackNumber(ISSUE, AGENT);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('no number') });
    expect(m.writeLedger).not.toHaveBeenCalled();
  });

  it('D41 again at reveal: a number set since the check was scored raises it, ledgered once', async () => {
    m.directory.phoneFactsFor.mockResolvedValue({
      hasNumber: true,
      setAtMs: Date.now() - 1000,
      sharedWith: 1,
    });
    m.records.raiseSignal.mockResolvedValue(true);
    m.reconcileQuietly.mockResolvedValue({ check: check({ score: 90, tier: 'critical' }) });
    await cb.revealCallbackNumber(ISSUE, AGENT);
    const raised = m.records.raiseSignal.mock.calls.map((c) => (c[1] as { key: string }).key);
    expect(raised).toEqual(['number_recently_set', 'callback_reused']);
    expect(types().filter((t) => t === 'check.rescored')).toHaveLength(2);
  });

  it('refuses during the upgrade window', async () => {
    m.isMigrationPending.mockResolvedValue(true);
    expect(await cb.revealCallbackNumber(ISSUE, AGENT)).toEqual({
      error: UPGRADE_PENDING_ACTION_TEXT,
    });
  });
});

describe('record', () => {
  const confirm = { outcome: 'confirmed', calledNumberOnFile: true, personAsked: true };

  it('confirmed: a passed callback row in slot 1, with the attestations ledgered', async () => {
    const r = await cb.recordCallback(ISSUE, AGENT, confirm);
    expect(r).toMatchObject({ ok: true, tone: 'success' });
    expect(inserted()).toMatchObject({
      type: 'callback',
      status: 'passed',
      sentByAccountId: AGENT,
      subjectAccountId: SUBJECT,
      slot: 1,
    });
    expect(entries().at(-1)).toMatchObject({
      eventType: 'callback.confirmed',
      eventId: `callback.confirmed:${inserted()?.id}`,
      data: { type: 'callback', slot: 1, attested: ['called_number_on_file', 'person_asked'] },
    });
    expect(JSON.stringify(entries())).not.toContain('0143');
    expect(JSON.stringify(entries())).not.toContain('••••');
  });

  it('requires a reveal by this agent, and ledgers the attempt', async () => {
    m.kvs.getReveal.mockResolvedValue(null);
    const r = await cb.recordCallback(ISSUE, AGENT, confirm);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('Reveal the number') });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
    expect(entries()).toEqual([
      expect.objectContaining({ data: { action: 'record', reason: 'no_reveal' } }),
    ]);
  });

  it('refuses a reveal older than one hour', async () => {
    m.kvs.getReveal.mockResolvedValue({ ...goodReveal(), atMs: Date.now() - 61 * 60_000 });
    expect(await cb.recordCallback(ISSUE, AGENT, confirm)).toMatchObject({ ok: false });
    expect(m.records.insertFactor).not.toHaveBeenCalled();
  });

  it('refuses when the number changed after the reveal', async () => {
    m.directory.getPhoneOnFile.mockResolvedValue({ phoneEnc: 'x', phoneHash: 'g'.repeat(64) });
    m.directory.getDirectoryEntry.mockResolvedValue({
      accountId: SUBJECT,
      managerAccountId: MANAGER,
      phoneMasked: '•••• 99',
      phoneHash: 'g'.repeat(64),
      privileged: false,
    });
    const r = await cb.recordCallback(ISSUE, AGENT, confirm);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('changed after') });
    expect(entries()[0]).toMatchObject({ data: { reason: 'number_changed' } });
  });

  it('confirmed needs both boxes, checked on the server', async () => {
    for (const p of [
      { ...confirm, calledNumberOnFile: false },
      { ...confirm, personAsked: 'yes' },
      { ...confirm, calledNumberOnFile: 1 },
    ]) {
      expect(await cb.recordCallback(ISSUE, AGENT, p)).toMatchObject({ ok: false });
    }
    expect(m.records.insertFactor).not.toHaveBeenCalled();
  });

  it("didn't ask: a denied row first, then the check denied at Critical", async () => {
    m.records.listSignals.mockResolvedValue([{ key: 'provenance', points: 30 }]);
    const r = await cb.recordCallback(ISSUE, AGENT, { outcome: 'denied' });
    expect(r).toMatchObject({ ok: true, tone: 'error' });
    expect(inserted()).toMatchObject({ status: 'denied' });
    expect(m.records.denyCheck).toHaveBeenCalledWith('c1', 30, expect.any(Number));
    expect(order.indexOf('insert')).toBeLessThan(order.indexOf('callback.denied'));
    expect(entries().at(-1)).toMatchObject({
      eventType: 'callback.denied',
      data: { previousTier: 'elevated', tier: 'critical' },
    });
    // Step 6: "didn't ask" queues the impersonation response.
    expect(m.enqueueImpersonation).toHaveBeenCalledWith('c1');
  });

  it('not reached: a row that uses the attempt, and the text says one is left', async () => {
    const r = await cb.recordCallback(ISSUE, AGENT, { outcome: 'not_reached' });
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('once more') });
    expect(inserted()).toMatchObject({ status: 'not_reached', slot: 1 });
    expect(m.records.denyCheck).not.toHaveBeenCalled();
    expect(m.enqueueImpersonation).not.toHaveBeenCalled();
  });

  it('the second attempt uses slot 2; after it nothing more', async () => {
    m.records.listFactors.mockResolvedValue([callbackRow()]);
    const r = await cb.recordCallback(ISSUE, AGENT, { outcome: 'not_reached' });
    expect(r).toMatchObject({ message: expect.stringContaining('Both callback attempts') });
    expect(inserted()).toMatchObject({ slot: 2 });
    m.records.listFactors.mockResolvedValue([callbackRow(), callbackRow({ id: 'f2', slot: 2 })]);
    expect(await cb.recordCallback(ISSUE, AGENT, { outcome: 'not_reached' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('Both callback attempts'),
    });
  });

  it('a double click gets no second row', async () => {
    m.records.insertFactor.mockRejectedValue(new Error('Duplicate entry for uq_factors'));
    const r = await cb.recordCallback(ISSUE, AGENT, confirm);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('Someone else') });
    expect(types()).not.toContain('callback.confirmed');
  });

  it('the approver of this check may not record (D34)', async () => {
    m.records.listFactors.mockResolvedValue([
      callbackRow({
        id: 'a1',
        type: 'manager_approval',
        status: 'passed',
        approverAccountId: AGENT,
      }),
    ]);
    const r = await cb.recordCallback(ISSUE, AGENT, confirm);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('asked to approve') });
    expect(entries()[0]).toMatchObject({ data: { reason: 'is_approver' } });
  });

  it('refuses an unknown outcome without reading anything', async () => {
    expect(await cb.recordCallback(ISSUE, AGENT, { outcome: 'maybe' })).toMatchObject({
      ok: false,
    });
    expect(m.records.listFactors).not.toHaveBeenCalled();
  });
});

describe('callbackAgentIds (decision 6, audit finding 12)', () => {
  it('every agent who recorded a callback, any outcome, once each', async () => {
    m.records.listFactors.mockResolvedValue([
      callbackRow({ sentByAccountId: 'a' }),
      callbackRow({ id: 'f2', status: 'passed', sentByAccountId: 'b' }),
      callbackRow({ id: 'f3', status: 'denied', sentByAccountId: 'a' }),
      callbackRow({ id: 'f4', type: 'manager_approval', sentByAccountId: 'c' }),
      callbackRow({ id: 'f5', sentByAccountId: null }),
    ]);
    expect(await callbackAgentIds('c1')).toEqual(['a', 'b']);
  });
});
