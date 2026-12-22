// Requests raised by the removed probe P8 (on the dev site: ITH-43, ITH-44 and ITH-48) still carry
// the display property `{ v: 1, probe: 'P8' }`, so the portal panel still loads on them. They
// have no factor. The portal resolver must answer them with its neutral "no active check" view,
// never an error, and refuse every owner and approval action without touching storage or Jira.
//
// The resolver runs for real, with the real owner-check and approval code. SQL, the ledger,
// Jira, KVS, reconcile and the code key are mocked at their module boundaries.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultPolicy } from '../../src/core/policy';
import type { Check } from '../../src/forge/sql/records';

type Handler = (request: {
  payload?: unknown;
  context: Record<string, unknown>;
}) => Promise<unknown>;

const m = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  records: {
    answerManagerApproval: vi.fn(),
    claimOwnerCheckSlot: vi.fn(),
    denyCheck: vi.fn(),
    finishFactor: vi.fn(),
    getCheck: vi.fn(),
    getCheckByIssue: vi.fn(),
    getFactorByConfirmationIssueId: vi.fn(),
    getFactorByConfirmationKey: vi.fn(),
    insertFactor: vi.fn(),
    insertSignal: vi.fn(),
    issueFirstCode: vi.fn(),
    listFactors: vi.fn(),
    listSignals: vi.fn(),
    raiseSignal: vi.fn(),
    recordCodeOutcome: vi.fn(),
    reissueCode: vi.fn(),
    releaseFactorSlot: vi.fn(),
    releaseOwnerCheckSlot: vi.fn(),
    setCantSignIn: vi.fn(),
    setCheckStatus: vi.fn(),
    setFactorConfirmationIssue: vi.fn(),
  },
  jira: {
    addInternalComment: vi.fn(),
    canTransitionIssue: vi.fn(),
    getDisplayName: vi.fn(),
    getIssueFacts: vi.fn(),
    postAddCustomer: vi.fn(),
    postConfirmationRequest: vi.fn(),
    raiseConfirmationRequest: vi.fn(),
    setConfirmationProperty: vi.fn(),
  },
  writeLedger: vi.fn(),
  directory: { getDirectoryEntry: vi.fn(), getDirectoryTimes: vi.fn() },
  getPolicy: vi.fn(),
  reconcileQuietly: vi.fn(),
  closeOne: vi.fn(),
  isUpgradePending: vi.fn(),
}));

vi.mock('@forge/resolver', () => ({
  default: class {
    define(name: string, handler: Handler) {
      m.handlers.set(name, handler);
    }
    getDefinitions() {
      return {};
    }
  },
}));
vi.mock('../../src/forge/sql/records', () => m.records);
vi.mock('../../src/forge/sql/overrides', () => ({}));
vi.mock('../../src/forge/override', () => ({}));
vi.mock('../../src/forge/sql/ledger', () => ({
  writeLedger: m.writeLedger,
  storedActor: () => Promise.resolve(null),
}));
vi.mock('../../src/forge/jira', () => ({
  ...m.jira,
  JiraError: class JiraError extends Error {},
}));
vi.mock('../../src/forge/sql/directory', () => m.directory);
vi.mock('../../src/forge/kvs/store', () => ({ getPolicy: m.getPolicy }));
vi.mock('../../src/forge/reconcile', () => ({
  reconcileQuietly: m.reconcileQuietly,
  closeOne: m.closeOne,
}));
vi.mock('../../src/forge/secrets', () => ({
  MISSING_KEY_MESSAGE: 'missing key',
  MissingCodeKeyError: class extends Error {},
  isCodeKeyPresent: () => true,
  getInstallKey: () => Buffer.alloc(32, 7),
}));
vi.mock('../../src/forge/schema', () => ({ isUpgradePending: m.isUpgradePending }));
vi.mock('../../src/forge/sql/db', () => ({
  describeError: (e: unknown) => String(e),
  isDuplicateKey: () => false,
}));

await import('../../src/forge/resolvers/portal');

const PROBE_REQUESTS = ['ITH-43', 'ITH-44', 'ITH-48'];
const MAX = 'max';
const VIEWERS: [string, string | null][] = [
  ['Max, the person ITH-48 was raised for', MAX],
  ['Olivia', 'olivia'],
  ['an agent', 'agent'],
  ['nobody signed in', null],
];

const NEUTRAL = {
  kind: 'owner',
  view: 'none',
  action: null,
  requestKey: null,
  codeExpiresAtMs: null,
  codesLeft: 0,
  actions: { canConfirm: false, canDeny: false, canGetNewCode: false },
  override: null,
};
const NOT_A_CHECK = { error: 'This request is not an active Countersign check.' };
const NOT_AN_APPROVAL = { error: 'This request is not an active Countersign approval.' };

function call(name: string, key: string, viewer: string | null, payload?: unknown) {
  const handler = m.handlers.get(name);
  if (!handler) throw new Error(`No portal resolver function ${name}`);
  return handler({
    payload,
    context: { accountId: viewer ?? undefined, extension: { request: { key } } },
  });
}

/** An open check exists on the site, so a guard that fell through would have one to act on. */
function openCheck(): Check {
  return {
    id: 'c1',
    issueId: '1001',
    issueKey: 'ITH-52',
    projectId: '100',
    requestTypeId: '10',
    subjectAccountId: 'olivia',
    subjectSource: 'created_event',
    category: 'authentication_reset',
    channel: 'phone',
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
  };
}

let errors: string[];

beforeEach(() => {
  vi.clearAllMocks();
  errors = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(' '));
  });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  // The probe's requests have no factor: Countersign never stored one for them.
  m.records.getFactorByConfirmationKey.mockResolvedValue(null);
  m.records.getCheck.mockResolvedValue(openCheck());
  m.records.getCheckByIssue.mockResolvedValue(openCheck());
  m.getPolicy.mockResolvedValue(defaultPolicy());
  m.isUpgradePending.mockResolvedValue(false);
});

/** Nothing but the factor lookup ran: no other read, no write, no Jira call, no reconcile. */
function expectUntouched() {
  for (const [name, fn] of Object.entries(m.records)) {
    if (name !== 'getFactorByConfirmationKey') expect(fn, name).not.toHaveBeenCalled();
  }
  for (const [name, fn] of Object.entries(m.jira)) expect(fn, name).not.toHaveBeenCalled();
  expect(m.writeLedger).not.toHaveBeenCalled();
  expect(m.reconcileQuietly).not.toHaveBeenCalled();
  expect(m.closeOne).not.toHaveBeenCalled();
  expect(errors).toEqual([]);
}

describe("a request the removed probe P8 raised (property { v: 1, probe: 'P8' }, no factor)", () => {
  describe.each(PROBE_REQUESTS)('%s', (key) => {
    it.each(VIEWERS)('shows %s the neutral view, never an error', async (_who, viewer) => {
      expect(await call('getOwnerView', key, viewer)).toEqual(NEUTRAL);
      expect(m.records.getFactorByConfirmationKey).toHaveBeenCalledWith(key);
      expectUntouched();
    });

    it.each(VIEWERS)('refuses every owner action to %s', async (_who, viewer) => {
      for (const action of ['confirm', 'getNewCode', 'deny']) {
        expect(await call(action, key, viewer), action).toEqual(NOT_A_CHECK);
      }
      expectUntouched();
    });

    it.each(VIEWERS)('refuses approve and reject to %s', async (_who, viewer) => {
      const attested = { spokeDirectly: true, subjectAsked: true };
      expect(await call('approve', key, viewer, attested)).toEqual(NOT_AN_APPROVAL);
      expect(await call('reject', key, viewer)).toEqual(NOT_AN_APPROVAL);
      expectUntouched();
    });
  });
});
