// The agent panel's override buttons, with the real panel, the real Forge reconciler and a server
// whose answers the test releases one by one. After ask, approve, refuse and withdraw the panel
// must show the new state without Refresh, and the old review must not stay usable meanwhile.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POLL_FAST_MS } from '../../src/core/panelView';
import type { ActionResponse, OverridePanelView, PanelData } from '../../src/forge/contracts';

interface Doc {
  type: string;
  props: Record<string, unknown>;
  children: Doc[];
}
interface Pending {
  fn: string;
  payload: unknown;
  resolve: (value: unknown) => void;
}

// The reconciler sends the rendered tree to the bridge that Jira puts on the page.
const bridge = vi.hoisted(() => {
  const b = { invoke: vi.fn(), root: null as unknown };
  const callBridge = (cmd: string, data?: { forgeDoc?: unknown }) => {
    if (cmd === 'reconcile') b.root = data?.forgeDoc;
    return Promise.resolve();
  };
  Object.assign(globalThis, { self: globalThis, __bridge: { callBridge } });
  return b;
});
vi.mock('@forge/bridge', () => ({
  invoke: bridge.invoke,
  rovo: { isEnabled: () => Promise.resolve(false), open: () => Promise.resolve() },
}));

type Current = OverridePanelView['current'];
const current = (state: NonNullable<Current>['state']): Current => ({
  id: 'o1',
  state,
  askedByAccountId: 'agent',
  askedAtMs: 1,
  decidedByAccountId: state === 'approved' ? 'agent' : null,
  endsAtMs: 2,
  samePerson: false,
  viewerIsAsker: true,
});

function panel(override: Current, ended: string | null = null): PanelData {
  return {
    mode: 'enforce',
    codeKeyPresent: true,
    issueKey: 'DESK-3',
    isDevelopment: false,
    lockdown: null,
    ledger: [],
    state: {
      kind: 'check',
      check: {
        id: 'c1',
        status: 'open',
        score: 60,
        tier: 'high',
        tierFloor: null,
        category: 'authentication_reset',
        ownerChecksSent: 1,
        maxOwnerChecks: 2,
        demo: true,
        separationRelaxed: true,
      },
      signals: [],
      factors: [],
      proof: { met: false, required: 'two factors', missing: [], sentence: '', final: false },
      proofLife: null,
      subjectAccountId: 'owner',
      subjectInDirectory: true,
      subjectSource: null,
      viewerIsSubject: false,
      start: { allowed: false, reason: null },
      code: { allowed: false, reason: null, attemptsLeft: 3 },
      canCancelOwnerCheck: false,
      canWithdraw: true,
      responseMinutes: 60,
      cantSignIn: null,
      approval: {
        section: 'all_used',
        factorId: null,
        ended: null,
        used: 0,
        max: 2,
        managerAccountId: null,
        canSend: { allowed: false, reason: null },
        canCancel: false,
      },
      vouch: {
        section: 'all_used',
        factorId: null,
        ended: null,
        used: 0,
        max: 2,
        approverAccountId: null,
        canSend: { allowed: false, reason: null },
        canCancel: false,
      },
      callback: {
        section: 'all_used',
        used: 0,
        max: 2,
        masked: null,
        canReveal: { allowed: false, reason: null },
      },
      deniedBy: null,
      request: { statusName: 'Open', done: false },
      bypassed: null,
      response: null,
      report: { allowed: false, reason: null },
      callerNumber: { allowed: false, recorded: null },
      override: {
        show: true,
        current: override,
        used: null,
        ask: { allowed: override === null, reason: null },
        ended,
        count: override ? 1 : 0,
        max: 2,
        onePerson: true,
      },
    },
  };
}

const REVIEW = {
  kind: 'review',
  overrideId: 'o1',
  canApprove: { allowed: true, reason: null },
  canRefuse: true,
  reason: 'Payroll closes in an hour',
  ownerCheckAtMs: null,
  ownerToldAtMs: null,
  managerMissing: false,
  history: [],
  onePerson: true,
};
const done = (message: string): ActionResponse => ({ ok: true, tone: 'information', message });

// ---------- the screen ----------

const all = (d: Doc): Doc[] => [d, ...d.children.flatMap(all)];
const textIn = (d: Doc): string =>
  all(d)
    .map((x) => (x.type === 'String' ? String(x.props.text) : ''))
    .join('');
const nodes = () => (bridge.root ? all(bridge.root as Doc) : []);
const buttons = () => nodes().filter((d) => d.type === 'Button' || d.type === 'LoadingButton');
const button = (label: string) => buttons().find((d) => textIn(d) === label);
const boxes = () => nodes().filter((d) => d.type === 'Checkbox');
const screen = () => textIn(bridge.root as Doc);

async function click(label: string) {
  const b = button(label);
  if (!b) throw new Error(`No button "${label}"`);
  if (b.props.isDisabled) throw new Error(`"${label}" is disabled`);
  (b.props.onClick as () => void)();
  await settle();
}

// ---------- the server ----------

let calls: Pending[] = [];
const waiting = (fn: string) => calls.filter((c) => c.fn === fn);
async function answer(fn: string, value: unknown, which: 'oldest' | 'newest' = 'oldest') {
  const list = waiting(fn);
  const c = which === 'oldest' ? list[0] : list[list.length - 1];
  if (!c) throw new Error(`Nothing waits for ${fn}`);
  calls = calls.filter((x) => x !== c);
  c.resolve(value);
  await settle();
}

/** React renders through setImmediate, which stays real; only the panel's poll timer is faked. */
async function settle() {
  for (let i = 0; i < 12; i += 1) await new Promise((r) => setImmediate(r));
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  calls = [];
  bridge.root = null;
  vi.clearAllTimers();
  bridge.invoke.mockReset();
  bridge.invoke.mockImplementation(
    (fn: string, payload: unknown) =>
      new Promise((resolve) => {
        calls.push({ fn, payload, resolve });
      }),
  );
  vi.resetModules();
  await import('../../src/ui/agent-panel');
  await settle();
});

async function ask() {
  await click('Ask for an override...');
  const area = nodes().find((d) => d.type === 'TextArea' && d.props.name === 'overrideReason');
  (area?.props.onChange as (e: unknown) => void)({ target: { value: 'x'.repeat(30) } });
  await settle();
  await click('Ask for an override');
}

const tickBoth = async () => {
  for (const b of boxes()) {
    (b.props.onChange as (e: unknown) => void)({ target: { checked: true } });
  }
  await settle();
};

const ACTIONS: {
  name: string;
  fn: string;
  before: PanelData;
  after: PanelData;
  act: () => Promise<void>;
  /** True once the screen shows the state after the action. */
  isNew: () => boolean;
  /** The button that must not be usable again before that. */
  used: string;
}[] = [
  {
    name: 'ask',
    fn: 'askOverride',
    before: panel(null),
    after: panel(current('asked')),
    act: ask,
    isNew: () => boxes().length === 2 && !!button('Approve this override') && !!button('Refuse'),
    used: 'Ask for an override...',
  },
  {
    name: 'approve',
    fn: 'approveOverride',
    before: panel(current('asked')),
    after: panel(current('approved')),
    act: async () => {
      await tickBoth();
      await click('Approve this override');
    },
    isNew: () => boxes().length === 0 && screen().includes('Approved by'),
    used: 'Approve this override',
  },
  {
    name: 'refuse',
    fn: 'refuseOverride',
    before: panel(current('asked')),
    after: panel(null, 'The last override was refused.'),
    act: () => click('Refuse'),
    isNew: () => boxes().length === 0 && screen().includes('The last override was refused.'),
    used: 'Refuse',
  },
  {
    name: 'withdraw',
    fn: 'withdrawOverride',
    before: panel(current('asked')),
    after: panel(null, 'The last override was withdrawn.'),
    act: () => click('Withdraw this override'),
    isNew: () => boxes().length === 0 && screen().includes('The last override was withdrawn.'),
    used: 'Withdraw this override',
  },
];

async function open(data: PanelData) {
  // StrictMode loads twice in React's development build.
  while (waiting('getPanel').length > 0) await answer('getPanel', data);
  await answerReviews();
}
async function answerReviews() {
  while (waiting('getOverrideReview').length > 0) await answer('getOverrideReview', REVIEW);
}

describe.each(ACTIONS)('after $name', ({ fn, before, after, act, isNew, used }) => {
  it('shows the new state without Refresh, and stays busy until it does', async () => {
    await open(before);
    await act();
    expect(waiting('getPanel')).toHaveLength(0);
    await answer(fn, done('Done.'));
    expect(waiting('getPanel')).toHaveLength(1);
    expect(isNew()).toBe(false);
    expect(button(used)?.props.isDisabled).toBe(true);

    await answer('getPanel', after);
    await answerReviews();
    expect(isNew()).toBe(true);
    expect(buttons().filter((b) => b.props.isLoading)).toHaveLength(0);
  });

  it('keeps the new state when a poll from before the action answers last', async () => {
    await open(before);
    await act();
    await vi.advanceTimersByTimeAsync(POLL_FAST_MS);
    await settle();
    expect(waiting('getPanel')).toHaveLength(1);
    await answer(fn, done('Done.'));
    await answer('getPanel', after, 'newest');
    await answerReviews();
    expect(isNew()).toBe(true);

    await answer('getPanel', before);
    expect(isNew()).toBe(true);
  });
});

it('still shows what a later poll brings', async () => {
  await open(panel(current('asked')));
  await vi.advanceTimersByTimeAsync(POLL_FAST_MS);
  await answer('getPanel', panel(null, 'The last override ran out.'));
  expect(screen()).toContain('The last override ran out.');
});
