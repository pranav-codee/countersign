// Phase 3 (D58, D59): the Rovo actions and MCP tools on the server. Jira, the panel's state and
// the write paths are mocked at their module boundaries. Mutation-checked: identity read from an
// input, a read tool asking for TRANSITION_ISSUES, the chain letting "couldn't ask" through, or a
// write tool skipping the chain, each fails a test here.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TOOL_TEXT } from '../../src/core/agentTools';
import { defaultPolicy } from '../../src/core/policy';

const CALLER = '712020:aaaaaaaa-1111-2222-3333-444444444444';
const ATTACKER = '712020:bbbbbbbb-1111-2222-3333-444444444444';
const ISSUE = { id: '10052', key: 'ITH-52' };

const m = vi.hoisted(() => ({
  lookupIssueAsApp: vi.fn(),
  myPermissionRaw: vi.fn(),
  bulkPermissionAsApp: vi.fn(),
  getPolicy: vi.fn(),
  panelState: vi.fn(),
  startOwnerCheck: vi.fn(),
  sendManagerApproval: vi.fn(),
  reportImpersonation: vi.fn(),
  isUpgradePending: vi.fn(),
  lockdownOn: vi.fn(),
}));

vi.mock('../../src/forge/jira', () => ({
  lookupIssueAsApp: m.lookupIssueAsApp,
  myPermissionRaw: m.myPermissionRaw,
  bulkPermissionAsApp: m.bulkPermissionAsApp,
}));
vi.mock('../../src/forge/kvs/store', () => ({ getPolicy: m.getPolicy }));
vi.mock('../../src/forge/lockdown', () => ({ lockdownOn: m.lockdownOn }));
vi.mock('../../src/forge/resolvers/agent', () => ({ panelState: m.panelState }));
vi.mock('../../src/forge/ownerCheck', () => ({ startOwnerCheck: m.startOwnerCheck }));
vi.mock('../../src/forge/approval', () => ({ sendManagerApproval: m.sendManagerApproval }));
vi.mock('../../src/forge/impersonation', () => ({
  reportImpersonation: m.reportImpersonation,
}));
vi.mock('../../src/forge/schema', () => ({ isUpgradePending: m.isUpgradePending }));
vi.mock('../../src/forge/sql/db', () => ({ describeError: (e: unknown) => String(e) }));

const tools = await import('../../src/forge/agentTools');

const ctx = (over: Record<string, unknown> = {}) => ({ principal: { accountId: CALLER }, ...over });

function userSays(allowed: boolean | 'down') {
  m.myPermissionRaw.mockImplementation((permission: string) =>
    allowed === 'down'
      ? Promise.resolve({ status: 403, body: null })
      : Promise.resolve({
          status: 200,
          body: { permissions: { [permission]: { havePermission: allowed } } },
        }),
  );
}

function appSays(allowed: boolean | 'down') {
  m.bulkPermissionAsApp.mockImplementation((_a: string, issueId: string, permission: string) =>
    allowed === 'down'
      ? Promise.resolve({ status: 403, body: null })
      : Promise.resolve({
          status: 200,
          body: {
            projectPermissions: [
              { permission, issues: allowed ? [Number(issueId)] : [], projects: [] },
            ],
          },
        }),
  );
}

function checkState(over: Record<string, unknown> = {}) {
  return {
    kind: 'check',
    check: { status: 'open', tier: 'high', score: 64, demo: false },
    signals: [
      { key: 'channel', points: 10, available: true, reason: 'Arrived by email', label: 'x' },
      {
        key: 'cues',
        points: 15,
        available: true,
        reason: 'Quoted: "ring me on +1 202 555 0178"',
        label: 'y',
      },
    ],
    factors: [],
    proof: {
      met: false,
      required: 'Two factors',
      missing: ['a strong factor'],
      sentence: 'Needs two.',
    },
    start: { allowed: true },
    code: { allowed: false },
    request: { done: false },
    deniedBy: null,
    subjectAccountId: ATTACKER,
    callback: { masked: '•••• 78' },
    ...over,
  };
}

let logs: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  logs = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
  m.lookupIssueAsApp.mockResolvedValue(ISSUE);
  m.getPolicy.mockResolvedValue(defaultPolicy());
  m.panelState.mockResolvedValue(checkState());
  m.isUpgradePending.mockResolvedValue(false);
  userSays(true);
  appSays(true);
});

describe('identity comes only from the function context', () => {
  it('reads context.principal.accountId', async () => {
    await tools.getStatusAction({ issueKey: 'ITH-52' }, ctx());
    expect(m.panelState).toHaveBeenCalledWith(ISSUE, CALLER, expect.anything());
  });

  it('also reads context.accountId', async () => {
    await tools.getStatusAction({ issueKey: 'ITH-52' }, { accountId: CALLER });
    expect(m.panelState).toHaveBeenCalledWith(ISSUE, CALLER, expect.anything());
  });

  it('ignores an accountId input: no context, no call (M)', async () => {
    const r = await tools.startCheckAction(
      { issueKey: 'ITH-52', accountId: CALLER, principal: { accountId: CALLER } },
      {},
    );
    expect(r).toEqual({ ok: false, message: TOOL_TEXT.noCaller });
    expect(m.lookupIssueAsApp).not.toHaveBeenCalled();
    expect(m.startOwnerCheck).not.toHaveBeenCalled();
  });

  it('acts as the context caller even when an input names someone else (M)', async () => {
    m.startOwnerCheck.mockResolvedValue({ ok: true, tone: 'success', message: 'Sent' });
    await tools.startCheckAction({ issueKey: 'ITH-52', accountId: ATTACKER }, ctx());
    expect(m.startOwnerCheck).toHaveBeenCalledWith(ISSUE, CALLER, expect.anything());
    expect(m.bulkPermissionAsApp).not.toHaveBeenCalled();
  });
});

describe('which request', () => {
  const on = (named: unknown, open = 'ITH-52') => ({
    issueKey: named,
    reason: 'Pushy caller',
    context: { jira: { issueKey: open } },
  });

  it('a read answers for the request that was named, else for the open one (audit C11)', async () => {
    await tools.getStatusAction(on('OPS-1'), ctx());
    expect(m.lookupIssueAsApp).toHaveBeenLastCalledWith('OPS-1');
    await tools.getStatusAction(on(undefined), ctx());
    expect(m.lookupIssueAsApp).toHaveBeenLastCalledWith('ITH-52');
  });

  it.each(['OPS-1', 'ops-1', 'ITH-53', 'that other one', 42])(
    'a write refuses when %s is named and ITH-52 is open, before any read (audit C11, M)',
    async (named) => {
      for (const run of [tools.startCheckAction, tools.reportImpersonationAction]) {
        expect(await run(on(named), ctx())).toEqual({
          ok: false,
          message: TOOL_TEXT.otherRequest,
        });
      }
      expect(m.lookupIssueAsApp).not.toHaveBeenCalled();
      expect(m.startOwnerCheck).not.toHaveBeenCalled();
      expect(m.reportImpersonation).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, null, '', ' ith-52 ', 'ITH-52'])(
    'a write goes ahead on the open request when %s is named',
    async (named) => {
      m.startOwnerCheck.mockResolvedValue({ ok: true, tone: 'success', message: 'Sent' });
      await tools.startCheckAction(on(named), ctx());
      expect(m.lookupIssueAsApp).toHaveBeenCalledWith('ITH-52');
      expect(m.startOwnerCheck).toHaveBeenCalledWith(ISSUE, CALLER, expect.anything());
    },
  );

  it('refuses a malformed key without calling Jira', async () => {
    const r = await tools.getStatusAction({ issueKey: 'ITH-52 or anything' }, ctx());
    expect(r).toEqual({ ok: false, message: TOOL_TEXT.badKey });
    expect(m.lookupIssueAsApp).not.toHaveBeenCalled();
  });

  it('answers a missing issue and a hidden one the same way', async () => {
    m.lookupIssueAsApp.mockResolvedValueOnce(null);
    const missing = await tools.getStatusAction({ issueKey: 'ITH-99' }, ctx());
    userSays(false);
    const hidden = await tools.getStatusAction({ issueKey: 'ITH-52' }, ctx());
    expect(missing).toEqual(hidden);
    expect(hidden).toEqual({ ok: false, message: TOOL_TEXT.notVisible });
  });
});

describe('the caller chain (D58)', () => {
  it('read tools ask only BROWSE_PROJECTS (M)', async () => {
    await tools.getStatusAction({ issueKey: 'ITH-52' }, ctx());
    await tools.explainRiskAction({ issueKey: 'ITH-52' }, ctx());
    const asked = m.myPermissionRaw.mock.calls.map((c) => c[0] as string);
    expect(asked).toEqual(['BROWSE_PROJECTS', 'BROWSE_PROJECTS']);
  });

  it('write tools ask TRANSITION_ISSUES (M)', async () => {
    m.startOwnerCheck.mockResolvedValue({ ok: true, tone: 'success', message: 'Sent' });
    m.reportImpersonation.mockResolvedValue({ ok: true, tone: 'error', message: 'Reported' });
    await tools.startCheckAction({ issueKey: 'ITH-52' }, ctx());
    await tools.reportImpersonationAction({ issueKey: 'ITH-52', reason: 'Pushy caller' }, ctx());
    const asked = m.myPermissionRaw.mock.calls.map((c) => c[0] as string);
    expect(asked).toEqual(['TRANSITION_ISSUES', 'TRANSITION_ISSUES']);
  });

  it('a clear no from the user path is final: the app path is not asked (M)', async () => {
    userSays(false);
    const r = await tools.startCheckAction({ issueKey: 'ITH-52' }, ctx());
    expect(r).toEqual({ ok: false, message: TOOL_TEXT.notAllowed });
    expect(m.bulkPermissionAsApp).not.toHaveBeenCalled();
    expect(m.startOwnerCheck).not.toHaveBeenCalled();
  });

  it('falls back to the app path, for the context caller, when asUser fails', async () => {
    m.myPermissionRaw.mockRejectedValue(new Error('no user context'));
    m.startOwnerCheck.mockResolvedValue({ ok: true, tone: 'success', message: 'Sent' });
    const r = await tools.startCheckAction({ issueKey: 'ITH-52' }, ctx());
    expect(r).toMatchObject({ ok: true });
    expect(m.bulkPermissionAsApp).toHaveBeenCalledWith(CALLER, '10052', 'TRANSITION_ISSUES');
    expect(logs.some((l) => l.includes('path=as_app'))).toBe(true);
  });

  it('the app path saying no is final too', async () => {
    userSays('down');
    appSays(false);
    expect(await tools.startCheckAction({ issueKey: 'ITH-52' }, ctx())).toEqual({
      ok: false,
      message: TOOL_TEXT.notAllowed,
    });
    expect(m.startOwnerCheck).not.toHaveBeenCalled();
  });

  it('when neither path answers, every tool says to use the panel (M)', async () => {
    userSays('down');
    appSays('down');
    for (const run of [
      () => tools.getStatusAction({ issueKey: 'ITH-52' }, ctx()),
      () => tools.explainRiskAction({ issueKey: 'ITH-52' }, ctx()),
      () => tools.startCheckAction({ issueKey: 'ITH-52' }, ctx()),
      () => tools.reportImpersonationAction({ issueKey: 'ITH-52', reason: 'Pushy' }, ctx()),
    ]) {
      expect(await run()).toEqual({ ok: false, message: TOOL_TEXT.usePanel });
    }
    expect(m.panelState).not.toHaveBeenCalled();
    expect(m.startOwnerCheck).not.toHaveBeenCalled();
    expect(m.reportImpersonation).not.toHaveBeenCalled();
    expect(logs.some((l) => l.includes('path=refused'))).toBe(true);
  });

  it('logs ids, statuses and timings, never the caller (M)', async () => {
    userSays('down');
    await tools.getStatusAction({ issueKey: 'ITH-52' }, ctx());
    expect(logs.join('\n')).not.toContain(CALLER);
    expect(logs.join('\n')).not.toContain('712020');
    expect(logs.some((l) => /tool=get-status .*ms=\d+/.test(l))).toBe(true);
  });
});

describe('what the tools return', () => {
  it('get-status carries no person, number or mask (M)', async () => {
    const r = await tools.getStatusAction({ issueKey: 'ITH-52' }, ctx());
    expect(r).toMatchObject({ ok: true, state: 'check', check: { tier: 'High', verified: false } });
    const json = JSON.stringify(r);
    expect(json).not.toContain(ATTACKER);
    expect(json).not.toContain('•');
    expect(json).not.toContain('555');
  });

  it('a waiting or approved override changes no answer; a used one reads as never verified (M)', async () => {
    const answers = async (override: unknown) => {
      m.panelState.mockResolvedValue(checkState({ override }));
      const on = { issueKey: 'ITH-52' };
      return JSON.stringify([
        await tools.getStatusAction(on, ctx()),
        await tools.explainRiskAction(on, ctx()),
      ]);
    };
    const none = await answers(null);
    for (const state of ['asking', 'asked', 'approving', 'approved']) {
      const current = { id: 'o1', state, endsAtMs: 9e15 };
      expect(await answers({ show: true, current, used: null })).toBe(none);
    }
    const used = await answers({ show: true, current: null, used: { atMs: 1, samePerson: false } });
    expect(used).toContain('never verified');
    expect(used).toContain('"verified":false');
  });

  it('get-status says so while a campaign lockdown runs (D64)', async () => {
    m.lockdownOn.mockResolvedValue(true);
    const r = await tools.getStatusAction({ issueKey: 'ITH-52' }, ctx());
    expect(JSON.stringify(r)).toContain('campaign lockdown is on');
    m.lockdownOn.mockResolvedValue(false);
    const quiet = await tools.getStatusAction({ issueKey: 'ITH-52' }, ctx());
    expect(JSON.stringify(quiet)).not.toContain('lockdown');
  });

  it('explain-risk lists the signals, scrubbed (M)', async () => {
    const r = await tools.explainRiskAction({ issueKey: 'ITH-52' }, ctx());
    expect(r).toMatchObject({ ok: true, tier: 'High', score: 64 });
    expect(JSON.stringify(r)).not.toContain('555');
  });

  it('explain-risk on a request without a check says what it is', async () => {
    m.panelState.mockResolvedValue({ kind: 'not_sensitive', flagged: null });
    expect(await tools.explainRiskAction({ issueKey: 'ITH-52' }, ctx())).toMatchObject({
      ok: true,
      state: 'not_sensitive',
      sensitive: false,
    });
  });
});

describe('start-check', () => {
  beforeEach(() => {
    m.startOwnerCheck.mockResolvedValue({
      ok: true,
      tone: 'success',
      message: 'Owner check sent (ITH-53).',
    });
    m.sendManagerApproval.mockResolvedValue({
      ok: true,
      tone: 'success',
      message: 'Manager approval sent (ITH-54).',
    });
  });

  it('sends the owner check by default, with the agent_tool origin for this issue only', async () => {
    const r = await tools.startCheckAction({ issueKey: 'ITH-52' }, ctx());
    expect(r).toEqual({ ok: true, issueKey: 'ITH-52', message: 'Owner check sent (ITH-53).' });
    const origin = m.startOwnerCheck.mock.calls[0]?.[2] as {
      via: string;
      canWork: (k: string) => Promise<boolean>;
    };
    expect(origin.via).toBe('agent_tool');
    expect(await origin.canWork('ITH-52')).toBe(true);
    expect(await origin.canWork('ITH-1')).toBe(false);
  });

  it('sends a manager approval when asked', async () => {
    await tools.startCheckAction({ issueKey: 'ITH-52', factor: 'manager_approval' }, ctx());
    expect(m.sendManagerApproval).toHaveBeenCalledWith(ISSUE, CALLER, expect.anything());
    expect(m.startOwnerCheck).not.toHaveBeenCalled();
  });

  it('refuses the teammate vouch and anything else', async () => {
    expect(
      await tools.startCheckAction({ issueKey: 'ITH-52', factor: 'teammate_vouch' }, ctx()),
    ).toEqual({ ok: false, message: TOOL_TEXT.vouchInPanel });
    expect(await tools.startCheckAction({ issueKey: 'ITH-52', factor: 'approve' }, ctx())).toEqual({
      ok: false,
      message: TOOL_TEXT.badFactor,
    });
    expect(m.startOwnerCheck).not.toHaveBeenCalled();
    expect(m.sendManagerApproval).not.toHaveBeenCalled();
  });

  it("relays the panel's refusal", async () => {
    m.startOwnerCheck.mockResolvedValue({
      ok: false,
      tone: 'error',
      message: "You can't verify your own request.",
    });
    expect(await tools.startCheckAction({ issueKey: 'ITH-52' }, ctx())).toEqual({
      ok: false,
      issueKey: 'ITH-52',
      message: "You can't verify your own request.",
    });
  });

  it('turns an error into a refusal', async () => {
    m.startOwnerCheck.mockRejectedValue(new Error('boom'));
    expect(await tools.startCheckAction({ issueKey: 'ITH-52' }, ctx())).toMatchObject({
      ok: false,
    });
  });
});

describe('report-impersonation', () => {
  it('passes the reason and the tool origin to the panel function', async () => {
    m.reportImpersonation.mockResolvedValue({ ok: true, tone: 'error', message: 'Reported.' });
    await tools.reportImpersonationAction({ issueKey: 'ITH-52', reason: 'Pushy caller' }, ctx());
    expect(m.reportImpersonation).toHaveBeenCalledWith(
      ISSUE,
      CALLER,
      'Pushy caller',
      expect.objectContaining({ via: 'agent_tool' }),
    );
  });
});

describe('read tools never carry write permission', () => {
  it("a read tool's origin can't work on anything", async () => {
    const prepared = await tools.prepareToolCall(
      'get-status',
      'read',
      { issueKey: 'ITH-52' },
      ctx(),
    );
    expect('origin' in prepared && (await prepared.origin.canWork('ITH-52'))).toBe(false);
  });
});
