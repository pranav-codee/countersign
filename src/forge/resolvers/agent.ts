// Agent issue panel resolver. The issue comes from the server-side context, never the payload.
import Resolver from '@forge/resolver';
import {
  approvalSection,
  canSendApproval,
  MAX_APPROVALS_PER_TYPE,
  otherApproverIds,
  refusalMessage,
} from '../../core/approval';
import { bypassEventId } from '../../core/bypass';
import { callbackSection, canRevealCallback, MAX_CALLBACKS } from '../../core/callback';
import { flagEventId, flagText } from '../../core/flag';
import { canReport, REASON_MIN, responseView, type ResponseView } from '../../core/impersonation';
import { MAX_ATTEMPTS } from '../../core/codes';
import type { LedgerRow } from '../../core/ledger';
import { ledgerSummary } from '../../core/ledgerText';
import { refusedOnDoneText, UPGRADE_PENDING_ACTION_TEXT } from '../../core/panelView';
import { refFromActor, resolveActor } from '../../core/peopleRef';
import { canCancelOwnerCheck, canStartOwnerCheck, MAX_OWNER_CHECKS } from '../../core/ownerCheck';
import { isMapped, type Policy } from '../../core/policy';
import { freshRootKeys, proofSentence, proofStatus } from '../../core/proof';
import { deniedByTypes, isActiveFactor, VOUCH_TYPE, type DeniedBy } from '../../core/types';
import { VOUCH_TEXT } from '../../core/vouch';
import type {
  ActionResponse,
  ApprovalPanelView,
  AskOverridePayload,
  GraphDiagnosticsResponse,
  CallbackPanelView,
  CallerNumberPayload,
  CancelApprovalPayload,
  CancelOwnerCheckPayload,
  FactorView,
  LedgerView,
  OverrideDecisionPayload,
  OverrideReviewResponse,
  PanelResponse,
  PanelState,
  ReportImpersonationPayload,
  SubmitCodePayload,
  WithdrawPayload,
  SendVouchPayload,
  VouchPanelView,
  VouchShortlistResponse,
} from '../contracts';
import {
  cancelApproval,
  cancelManagerApproval,
  sendManagerApproval,
  setCallerCantSignIn,
} from '../approval';
import { getVouchShortlist, sendTeammateVouch } from '../vouch';
import { recordCallback, revealCallbackNumber, type RecordCallbackPayload } from '../callback';
import { callbackAgentIds } from '../callbacks';
import { assessNow } from '../assess';
import { recordCallerNumber, reportImpersonation } from '../impersonation';
import { issueFromContext, rethrowIfConsentNeeded, viewerFromContext } from '../context';
import {
  getIssueFacts,
  getIssueStatus,
  getRequestInfo,
  isNotFound,
  type IssueStatus,
} from '../jira';
import { onePersonMayPlayAll } from '../kvs/demo';
import { getPolicy } from '../kvs/store';
import {
  activeOwnerFactor,
  cancelOwnerCheck,
  startOwnerCheck,
  submitCode,
  withdrawCheck,
} from '../ownerCheck';
import {
  approveOverride,
  askOverride,
  overridePanel,
  overrideReview,
  refuseOverrideAsk,
  withdrawOverride,
} from '../override';
import { membersOfTeam, teamsOfUser } from '../graph';
import { isDevelopment } from '../privacyProbe';
import { currentLockdown, lockdownView } from '../lockdown';
import { proofLife } from '../proofLife';
import { reconcileQuietly } from '../reconcile';
import { isMigrationPending, isUpgradePending } from '../schema';
import { isCodeKeyPresent } from '../secrets';
import { describeError } from '../sql/db';
import { getDirectoryEntry, type DirectoryEntry } from '../sql/directory';
import { countCallerNumbers } from '../sql/callerNumbers';
import { getLedgerEntry, listLedgerForCheck, listLedgerForIssue } from '../sql/ledger';
import { CALLER_NUMBERS_MIGRATION } from '../sql/migrations';
import { accountsForRefs } from '../sql/people';
import {
  getCheck,
  getCheckByIssue,
  getClassification,
  getFactorByConfirmationIssueId,
  listFactors,
  listSignals,
  purgedAtOrNull,
  type Check,
  type Factor,
} from '../sql/records';

const resolver = new Resolver();

/** The factor type whose wording a denial uses. */
const DENIED_BY_TYPE: Record<DeniedBy, string> = {
  report: 'agent_report',
  owner: 'owner_check',
  callback: 'callback',
  manager: 'manager_approval',
  teammate: 'teammate_vouch',
};

function toFactorView(f: Factor): FactorView {
  return {
    id: f.id,
    type: f.type,
    status: f.status,
    confirmationIssueKey: f.confirmationIssueKey,
    attemptsLeft: Math.max(0, MAX_ATTEMPTS - f.attempts),
    codesIssued: f.codesIssued,
    codeExpiresAtMs: f.codeExpiresAtMs,
    sentByAccountId: f.sentByAccountId,
    expiresAtMs: isActiveFactor(f.status) ? f.expiresAtMs : null,
    createdAtMs: f.createdAtMs,
    finishedAtMs: f.finishedAtMs,
    approverAccountId: f.approverAccountId,
  };
}

async function settled<T>(what: string, run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    console.warn(`Panel input "${what}" unavailable: ${describeError(error)}`);
    return fallback;
  }
}

/**
 * The Manager approval section (step 4). The separation rules are worked out here only to
 * explain a disabled button; the server checks them again when the agent sends. As for owner
 * checks, the subject still sees the control enabled: the server refuses and records it (D23).
 */
async function approvalPanel(
  check: Check,
  issueKey: string,
  viewerId: string | null,
  factors: readonly Factor[],
  entry: DirectoryEntry | null,
  relaxed: boolean,
): Promise<ApprovalPanelView> {
  const subject = check.subjectAccountId;
  const manager = entry?.managerAccountId ?? null;
  const section = approvalSection({
    managerOnFile: manager,
    viewerAccountId: viewerId,
    demo: relaxed,
    factors,
  });
  const sendable = section.kind === 'ready' || section.kind === 'retry';
  // Who raised the request is one Jira read, made only when sending is otherwise possible.
  const creatorId =
    sendable && check.status === 'open'
      ? await settled('creator', async () => (await getIssueFacts(issueKey)).creatorId, null)
      : null;
  const verdict = canSendApproval({
    agentAccountId: viewerId,
    subjectAccountId: subject,
    managerAccountId: manager,
    requestCreatorId: creatorId,
    callbackAgentIds: await callbackAgentIds(check.id),
    demo: relaxed,
    checkStatus: check.status,
    factors,
    otherApproverIds: otherApproverIds('manager_approval', factors),
  });
  const canSend =
    verdict.ok || verdict.reason === 'self'
      ? { allowed: true, reason: null }
      : { allowed: false, reason: verdict.message };
  return {
    section: section.kind,
    factorId: section.factorId,
    ended: section.ended,
    used: section.used,
    max: MAX_APPROVALS_PER_TYPE,
    managerAccountId: manager,
    canSend,
    canCancel: section.kind === 'waiting' && check.status === 'open',
  };
}

/**
 * The Teammate vouch section (D60). Whether a particular teammate may be asked is only known
 * once the shortlist loads (getVouchShortlist) and is checked again on send; this says whether
 * sending is open at all.
 */
function vouchPanel(
  check: Check,
  viewerId: string | null,
  factors: readonly Factor[],
  relaxed: boolean,
): VouchPanelView {
  const section = approvalSection({
    type: VOUCH_TYPE,
    managerOnFile: null,
    viewerAccountId: viewerId,
    demo: relaxed,
    factors,
  });
  const factor = section.factorId ? factors.find((f) => f.id === section.factorId) : undefined;
  const reason =
    check.status !== 'open'
      ? 'The check is no longer open.'
      : factors.some((f) => f.status === 'denied')
        ? 'This request was denied. It can only be cancelled.'
        : !check.subjectAccountId
          ? VOUCH_TEXT.noSubject
          : section.kind === 'all_used'
            ? refusalMessage('all_used', VOUCH_TYPE)
            : null;
  const sendable = section.kind === 'ready' || section.kind === 'retry';
  return {
    section: section.kind,
    factorId: section.factorId,
    ended: section.ended,
    used: section.used,
    max: MAX_APPROVALS_PER_TYPE,
    approverAccountId: factor?.approverAccountId ?? null,
    canSend: { allowed: sendable && reason === null, reason },
    canCancel: section.kind === 'waiting' && check.status === 'open',
  };
}

/**
 * The Callback section (step 5). As for the other factors, the rules are worked out here only to
 * explain a disabled button; the server checks them again on Reveal and Record, and the subject
 * still sees the control enabled so the refusal is recorded (D23).
 */
function callbackPanel(
  check: Check,
  viewerId: string | null,
  factors: readonly Factor[],
  entry: DirectoryEntry | null,
  relaxed: boolean,
): CallbackPanelView {
  const facts = {
    agentAccountId: viewerId,
    subjectAccountId: check.subjectAccountId,
    entry: entry
      ? { managerAccountId: entry.managerAccountId, hasNumber: entry.phoneHash !== null }
      : null,
    demo: relaxed,
    checkStatus: check.status,
    factors,
  };
  const section = callbackSection(facts);
  const verdict = canRevealCallback(facts);
  return {
    section: section.kind,
    used: section.used,
    max: MAX_CALLBACKS,
    masked: entry?.phoneHash ? entry.phoneMasked : null,
    canReveal:
      verdict.ok || verdict.reason === 'self'
        ? { allowed: true, reason: null }
        : { allowed: false, reason: verdict.message },
  };
}

/**
 * Audit B, F7: the review flag on an unmapped request, as the panel's one line. A failed read
 * shows no note: the flag is also a label on the request and an entry in the ledger.
 */
function readFlag(issueId: string): Promise<string | null> {
  return settled(
    'review flag',
    async () => {
      const entry = await getLedgerEntry(flagEventId(issueId));
      const reasons = entry?.data.reasons;
      if (!Array.isArray(reasons)) return null;
      const texts = reasons.filter((r): r is string => typeof r === 'string');
      return texts.length > 0 ? flagText(texts) : null;
    },
    null,
  );
}

/**
 * The request type is mapped, from the one request lookup. A 404 means the issue isn't a JSM
 * request (audit B, F6), which is never sensitive.
 */
async function lookupMapped(policy: Policy, issueKey: string): Promise<boolean> {
  try {
    return isMapped(policy, (await getRequestInfo(issueKey)).requestTypeId);
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

/**
 * D43: the bypass the sweep recorded for this check, if any. A failed read shows no banner: the
 * banner only reports what already happened, and the admin page lists it too.
 */
function readBypass(checkId: string): Promise<{ atMs: number; statusName: string | null } | null> {
  return settled(
    'bypass',
    async () => {
      const entry = await getLedgerEntry(bypassEventId(checkId));
      if (!entry) return null;
      const name = entry.data.statusName;
      return { atMs: entry.createdAtMs, statusName: typeof name === 'string' ? name : null };
    },
    null,
  );
}

async function readRequestStatus(issueKey: string): Promise<IssueStatus> {
  try {
    return await getIssueStatus(issueKey);
  } catch (error) {
    console.warn(`Request status read failed issue=${issueKey}: ${describeError(error)}`);
    return { name: null, done: false };
  }
}

/**
 * 1.1.3: on a finished request (Done category) the agent actions are refused, so a panel left
 * open from before the request was resolved can't act. If the status can't be read, the action
 * goes ahead: read-only is a display rule, and the gate stays the control.
 */
export async function refuseIfRequestDone(issueKey: string): Promise<ActionResponse | null> {
  const status = await readRequestStatus(issueKey);
  if (!status.done) return null;
  console.log(`Action refused on a finished request issue=${issueKey}`);
  return { error: refusedOnDoneText(status.name) };
}

export async function panelState(
  issue: { id: string; key: string },
  viewerId: string | null,
  policy: Policy,
): Promise<PanelState> {
  const confirmation = await getFactorByConfirmationIssueId(issue.id);
  if (confirmation) {
    const parent = await getCheck(confirmation.checkId);
    return {
      kind: 'confirmation_request',
      forIssueKey: parent?.issueKey ?? null,
      factorType: confirmation.type,
    };
  }

  const stored = await getCheckByIssue(issue.id);
  if (!stored) {
    if (Object.keys(policy.mappings).length === 0) return { kind: 'not_set_up' };
    const classification = await getClassification(issue.id);
    const mapped = classification ? classification.mapped : await lookupMapped(policy, issue.key);
    // D73: a purged request keeps its classification, marked; the gate blocks completing it.
    if (classification?.mapped) {
      const purgedAtMs = await purgedAtOrNull(issue.id);
      if (purgedAtMs !== null) return { kind: 'purged', purgedAtMs };
    }
    if (mapped) return { kind: 'assessing', canAssessNow: true };
    return { kind: 'not_sensitive', flagged: await readFlag(issue.id) };
  }

  // Apply expiry, any half-finished change and missing ledger entries before showing the
  // check (D25). A failure here never stops the panel from loading.
  const [loadedSignals, loadedFactors, requestStatus] = await Promise.all([
    listSignals(stored.id),
    listFactors(stored.id),
    readRequestStatus(issue.key),
  ]);
  const reconciled = await reconcileQuietly(stored.id, {
    policy,
    preloaded: { check: stored, factors: loadedFactors, signals: loadedSignals },
  });
  const check = reconciled?.check ?? stored;
  const signals = reconciled?.signals ?? loadedSignals;
  const factors = reconciled?.factors ?? loadedFactors;
  const passed = factors.filter((f) => f.status === 'passed').map((f) => f.type);
  // D48: the same rule the gate and reconcile apply.
  const fresh = freshRootKeys(signals);
  const proof = proofStatus(check.tier, passed, fresh);
  const subject = check.subjectAccountId;
  const looked = subject
    ? await settled('directory', async () => ({ entry: await getDirectoryEntry(subject) }), null)
    : null;
  const entry = looked?.entry ?? null;
  // D78: as of now, not as scored, so an import since then counts. Null when it isn't known.
  const subjectInDirectory = looked ? looked.entry !== null : null;
  // The factors this check can still collect: no manager or no number on file drops one.
  const available = [
    'owner_check',
    ...(entry?.managerAccountId ? ['manager_approval'] : []),
    ...(entry?.phoneHash ? ['callback'] : []),
  ];
  const deniedFactors = factors.filter((f) => f.status === 'denied');
  const deniedBy =
    deniedFactors.length > 0 ? deniedByTypes(deniedFactors.map((f) => f.type)) : null;
  const sentence = proofSentence({
    status: check.status,
    tier: check.tier,
    passedTypes: passed,
    hasDeniedFactor: deniedBy !== null,
    deniedFactorType: deniedBy === null ? null : DENIED_BY_TYPE[deniedBy],
    freshKeys: fresh,
    available,
  });
  const viewerIsSubject = !!viewerId && viewerId === check.subjectAccountId;
  const ownerStatuses = factors.filter((f) => f.type === 'owner_check').map((f) => f.status);
  const eligibility = canStartOwnerCheck({
    checkStatus: check.status,
    ownerChecksSent: check.ownerChecksSent,
    ownerFactorStatuses: ownerStatuses,
    deniedBy: deniedBy ?? 'owner',
  });
  const active = activeOwnerFactor(factors);
  const cancel = canCancelOwnerCheck({
    checkStatus: check.status,
    ownerFactorStatuses: ownerStatuses,
  });
  const now = Date.now();
  // Audit C12: the server's own answer, so the panel never offers what an action would refuse.
  const relaxed = await onePersonMayPlayAll(check);

  let codeReason: string | null = null;
  if (check.status !== 'open') codeReason = `The check is ${check.status}.`;
  else if (!active) codeReason = 'Send an owner check first.';
  else if (active.status === 'awaiting_owner') {
    codeReason = 'Waiting for the owner to choose "Yes, it was me" in their help center.';
  } else if (active.codeExpiresAtMs !== null && now > active.codeExpiresAtMs) {
    codeReason = 'The code has expired. Ask the owner to choose "Get a new code".';
  }

  return {
    kind: 'check',
    check: {
      id: check.id,
      status: check.status,
      score: check.score,
      tier: check.tier,
      tierFloor: check.tierFloor,
      category: check.category,
      ownerChecksSent: check.ownerChecksSent,
      maxOwnerChecks: MAX_OWNER_CHECKS,
      demo: check.demo,
      separationRelaxed: relaxed,
    },
    signals,
    factors: factors.map(toFactorView),
    proof: {
      met: proof.met,
      required: proof.required,
      missing: sentence.final ? [] : proof.missing,
      sentence: sentence.text,
      final: sentence.final,
    },
    proofLife: await proofLife(check, policy, requestStatus.done),
    subjectAccountId: check.subjectAccountId,
    subjectInDirectory,
    subjectSource: check.subjectSource,
    viewerIsSubject,
    // The subject still sees enabled controls next to a warning: the server refuses the action
    // and records the refusal (D23), so the rule is visible and testable.
    start: eligibility.ok
      ? { allowed: true, reason: null }
      : { allowed: false, reason: eligibility.message },
    code: {
      allowed: codeReason === null,
      reason: codeReason,
      attemptsLeft: active ? Math.max(0, MAX_ATTEMPTS - active.attempts) : MAX_ATTEMPTS,
    },
    canCancelOwnerCheck: cancel.ok,
    canWithdraw: check.status === 'open' || check.status === 'locked',
    responseMinutes: policy.ownerResponseMinutes,
    request: { statusName: requestStatus.name, done: requestStatus.done },
    bypassed: await readBypass(check.id),
    // Who marked it is filled in from the ledger by getPanel.
    cantSignIn:
      check.cantSignInAtMs !== null ? { atMs: check.cantSignInAtMs, byAccountId: null } : null,
    approval: await approvalPanel(check, issue.key, viewerId, factors, entry, relaxed),
    vouch: vouchPanel(check, viewerId, factors, relaxed),
    callback: callbackPanel(check, viewerId, factors, entry, relaxed),
    deniedBy,
    response: check.status === 'denied' ? await responsePanel(check) : null,
    report: reportPanel(check.status, requestStatus.done),
    callerNumber: {
      allowed: check.status === 'open' && !requestStatus.done,
      recorded: await settled('caller numbers', () => callerNumbersOn(check.id), null),
    },
    override: await settled(
      'override',
      () => overridePanel(check, policy, factors, viewerId),
      null,
    ),
  };
}

type PanelResponseView = ResponseView & { lockedBeforeReport: boolean };

/** Step 6: the Response list, from the check's ledger entries. */
async function responsePanel(check: Check): Promise<PanelResponseView> {
  const rows = await settled('impersonation response', () => listLedgerForCheck(check.id, 500), []);
  const reported = rows.find((r) => r.eventType === 'impersonation.reported');
  return {
    ...responseView({
      checkId: check.id,
      entries: rows,
      deniedAtMs: check.updatedAtMs,
      nowMs: Date.now(),
    }),
    lockedBeforeReport: reported?.data.previousStatus === 'locked',
  };
}

/** The report rules without the reason, to explain a hidden or disabled control. */
function reportPanel(
  status: Check['status'],
  done: boolean,
): { allowed: boolean; reason: string | null } {
  const verdict = canReport({
    requestDone: done,
    checkStatus: status,
    reason: 'x'.repeat(REASON_MIN),
  });
  return verdict.ok ? { allowed: true, reason: null } : { allowed: false, reason: verdict.message };
}

async function callerNumbersOn(checkId: string): Promise<number | null> {
  if (await isMigrationPending(CALLER_NUMBERS_MIGRATION)) return null;
  return countCallerNumbers(checkId);
}

/** D33: who set "Caller can't sign in", from the newest mark in the ledger rows shown. */
export function withCantSignInActor(state: PanelState, ledger: readonly LedgerView[]): PanelState {
  if (state.kind !== 'check' || !state.cantSignIn) return state;
  const mark = [...ledger]
    .sort((a, b) => b.seq - a.seq)
    .find((e) => e.eventType === 'check.cant_sign_in');
  return {
    ...state,
    cantSignIn: { ...state.cantSignIn, byAccountId: mark?.actorAccountId ?? null },
  };
}

/** D39: the ledger stores opaque refs; the panel shows the person each one names. */
export async function ledgerViews(
  rows: readonly LedgerRow[],
  /** factorId to type, so entries written without a type are worded by it. */
  factorTypes: ReadonlyMap<string, string> = new Map(),
): Promise<LedgerView[]> {
  const refs = rows
    .map((r) => refFromActor(r.actorAccountId))
    .filter((ref): ref is string => ref !== null);
  const accounts = refs.length > 0 ? await accountsForRefs(refs) : new Map<string, string | null>();
  return rows.map((r) => {
    const actor = resolveActor(r.actorAccountId, accounts);
    return {
      seq: r.seq,
      eventType: r.eventType,
      actorAccountId: actor.kind === 'person' ? actor.accountId : null,
      actorErased: actor.kind === 'erased',
      createdAtMs: r.createdAtMs,
      summary: ledgerSummary(r.eventType, r.data, factorTypes),
      hashShort: r.hash.slice(0, 12),
    };
  });
}

/**
 * The panel for one request. Before a migration this build needs has run, the check can't be
 * read: the panel says "Database upgrade pending" instead of showing the SQL error (fix 2).
 */
export async function loadPanel(
  issue: { id: string; key: string },
  viewerId: string | null,
): Promise<PanelResponse> {
  try {
    const policy = await getPolicy();
    try {
      const state = await panelState(issue, viewerId, policy);
      // Read after reconcile, so entries it just wrote are shown. A confirmation request has no
      // entries of its own; the panel points to the request it confirms instead.
      const ledgerRows =
        state.kind === 'confirmation_request' ? [] : await listLedgerForIssue([issue.id], 50);
      const factorTypes = new Map(
        state.kind === 'check' ? state.factors.map((f) => [f.id, f.type] as const) : [],
      );
      const ledger = await ledgerViews(ledgerRows, factorTypes);
      return {
        mode: policy.mode,
        codeKeyPresent: isCodeKeyPresent(),
        state: withCantSignInActor(state, ledger),
        ledger,
        issueKey: issue.key,
        isDevelopment: isDevelopment(),
        lockdown: lockdownView(await currentLockdown(), Date.now()),
      };
    } catch (error) {
      if (!(await isUpgradePending(error))) throw error;
      console.warn(`Panel: database upgrade pending issue=${issue.id}: ${describeError(error)}`);
      return {
        mode: policy.mode,
        codeKeyPresent: isCodeKeyPresent(),
        state: { kind: 'upgrade_pending' },
        ledger: [],
        issueKey: issue.key,
        isDevelopment: isDevelopment(),
        lockdown: null,
      };
    }
  } catch (error) {
    const message = describeError(error);
    console.error(`getPanel failed: ${message}`);
    return { error: `Countersign couldn't load this request: ${message}` };
  }
}

resolver.define<unknown, PanelResponse>('getPanel', async ({ context }) => {
  try {
    return await loadPanel(issueFromContext(context), viewerFromContext(context));
  } catch (error) {
    const message = describeError(error);
    console.error(`getPanel failed: ${message}`);
    return { error: `Countersign couldn't load this request: ${message}` };
  }
});

/** What an agent action returns when it throws. A pending upgrade gets its own text (fix 2). */
export async function actionFailure(name: string, error: unknown): Promise<ActionResponse> {
  rethrowIfConsentNeeded(error);
  const message = describeError(error);
  if (await isUpgradePending(error)) {
    console.warn(`${name} refused: database upgrade pending: ${message}`);
    return { error: UPGRADE_PENDING_ACTION_TEXT };
  }
  console.error(`${name} failed: ${message}`);
  return { error: `Something went wrong: ${message}` };
}

async function act(name: string, run: () => Promise<ActionResponse>): Promise<ActionResponse> {
  try {
    return await run();
  } catch (error) {
    return actionFailure(name, error);
  }
}

type PanelContext = Parameters<typeof issueFromContext>[0];

/** Runs an agent action unless the request is finished (1.1.3). */
function actOpen(
  name: string,
  context: PanelContext,
  run: (issue: { id: string; key: string }) => Promise<ActionResponse>,
): Promise<ActionResponse> {
  return act(name, async () => {
    const issue = issueFromContext(context);
    return (await refuseIfRequestDone(issue.key)) ?? (await run(issue));
  });
}

resolver.define<unknown, ActionResponse>('startOwnerCheck', ({ context }) =>
  actOpen('startOwnerCheck', context, (issue) =>
    startOwnerCheck(issue, viewerFromContext(context)),
  ),
);

resolver.define<SubmitCodePayload, ActionResponse>('submitCode', ({ payload, context }) =>
  actOpen('submitCode', context, (issue) =>
    submitCode(issue, viewerFromContext(context), String(payload?.code ?? '')),
  ),
);

resolver.define<CancelOwnerCheckPayload, ActionResponse>(
  'cancelOwnerCheck',
  ({ payload, context }) =>
    actOpen('cancelOwnerCheck', context, (issue) =>
      cancelOwnerCheck(issue, viewerFromContext(context), payload?.reason),
    ),
);

resolver.define<unknown, ActionResponse>('sendManagerApproval', ({ context }) =>
  actOpen('sendManagerApproval', context, (issue) =>
    sendManagerApproval(issue, viewerFromContext(context)),
  ),
);

resolver.define<CancelApprovalPayload, ActionResponse>(
  'cancelManagerApproval',
  ({ payload, context }) =>
    actOpen('cancelManagerApproval', context, (issue) =>
      cancelManagerApproval(issue, viewerFromContext(context), payload?.reason),
    ),
);

resolver.define<unknown, VouchShortlistResponse>('getVouchShortlist', async ({ context }) => {
  try {
    const issue = issueFromContext(context);
    return await getVouchShortlist(issue, viewerFromContext(context));
  } catch (error) {
    rethrowIfConsentNeeded(error);
    if (await isUpgradePending(error)) return { error: UPGRADE_PENDING_ACTION_TEXT };
    const message = describeError(error);
    console.error(`getVouchShortlist failed: ${message}`);
    return { error: `Countersign couldn't load the teammates: ${message}` };
  }
});

resolver.define<SendVouchPayload, ActionResponse>('sendTeammateVouch', ({ payload, context }) =>
  actOpen('sendTeammateVouch', context, (issue) =>
    sendTeammateVouch(issue, viewerFromContext(context), payload?.accountId),
  ),
);

resolver.define<CancelApprovalPayload, ActionResponse>(
  'cancelTeammateVouch',
  ({ payload, context }) =>
    actOpen('cancelTeammateVouch', context, (issue) =>
      cancelApproval(VOUCH_TYPE, issue, viewerFromContext(context), payload?.reason),
    ),
);

resolver.define<unknown, ActionResponse>('revealCallbackNumber', ({ context }) =>
  actOpen('revealCallbackNumber', context, (issue) =>
    revealCallbackNumber(issue, viewerFromContext(context)),
  ),
);

resolver.define<RecordCallbackPayload, ActionResponse>('recordCallback', ({ payload, context }) =>
  actOpen('recordCallback', context, (issue) =>
    recordCallback(issue, viewerFromContext(context), payload),
  ),
);

// Step 6: Report impersonation uses act, not actOpen: reportImpersonation checks Done itself,
// with its own text, because the Rovo action will call it directly too.
resolver.define<ReportImpersonationPayload, ActionResponse>(
  'reportImpersonation',
  ({ payload, context }) =>
    act('reportImpersonation', () =>
      reportImpersonation(issueFromContext(context), viewerFromContext(context), payload?.reason),
    ),
);

resolver.define<CallerNumberPayload, ActionResponse>('recordCallerNumber', ({ payload, context }) =>
  actOpen('recordCallerNumber', context, (issue) =>
    recordCallerNumber(issue, viewerFromContext(context), payload?.number),
  ),
);

resolver.define<unknown, ActionResponse>('markCantSignIn', ({ context }) =>
  actOpen('markCantSignIn', context, (issue) =>
    setCallerCantSignIn(issue, viewerFromContext(context), true),
  ),
);

resolver.define<unknown, ActionResponse>('clearCantSignIn', ({ context }) =>
  actOpen('clearCantSignIn', context, (issue) =>
    setCallerCantSignIn(issue, viewerFromContext(context), false),
  ),
);

resolver.define<unknown, ActionResponse>('assessNow', ({ context }) =>
  act('assessNow', () => assessNow(issueFromContext(context), viewerFromContext(context))),
);

resolver.define<WithdrawPayload, ActionResponse>('withdrawCheck', ({ payload, context }) =>
  actOpen('withdrawCheck', context, (issue) =>
    withdrawCheck(issue, viewerFromContext(context), payload?.reason),
  ),
);

// D86: the override. Only these five functions, all in this panel, reach it: no Rovo action, skill
// or MCP tool does. Withdrawing uses act, not actOpen: an approval left over on a request that is
// Done must still be stoppable.
resolver.define<AskOverridePayload, ActionResponse>('askOverride', ({ payload, context }) =>
  actOpen('askOverride', context, (issue) =>
    askOverride(issue, viewerFromContext(context), payload?.reason),
  ),
);

resolver.define<OverrideDecisionPayload, ActionResponse>(
  'approveOverride',
  ({ payload, context }) =>
    actOpen('approveOverride', context, (issue) =>
      approveOverride(issue, viewerFromContext(context), payload),
    ),
);

resolver.define<OverrideDecisionPayload, ActionResponse>('refuseOverride', ({ payload, context }) =>
  act('refuseOverride', () =>
    refuseOverrideAsk(issueFromContext(context), viewerFromContext(context), payload?.overrideId),
  ),
);

resolver.define<OverrideDecisionPayload, ActionResponse>(
  'withdrawOverride',
  ({ payload, context }) =>
    act('withdrawOverride', () =>
      withdrawOverride(issueFromContext(context), viewerFromContext(context), payload?.overrideId),
    ),
);

resolver.define<unknown, OverrideReviewResponse>('getOverrideReview', async ({ context }) => {
  try {
    return await overrideReview(issueFromContext(context), viewerFromContext(context));
  } catch (error) {
    rethrowIfConsentNeeded(error);
    if (await isUpgradePending(error)) return { error: UPGRADE_PENDING_ACTION_TEXT };
    const message = describeError(error);
    console.error(`getOverrideReview failed: ${message}`);
    return { error: `Countersign couldn't load the override: ${message}` };
  }
});

/**
 * P11 (development only): the Teamwork Graph as the viewing agent sees it, for this request's
 * subject: how many teams, how many members in the first, how long each took, and any error
 * code. No names or ids leave the server, and none are logged.
 */
resolver.define<unknown, GraphDiagnosticsResponse>('graphDiagnostics', async ({ context }) => {
  if (!isDevelopment()) return { error: 'Diagnostics run only in the development environment.' };
  try {
    const issue = issueFromContext(context);
    const check = await getCheckByIssue(issue.id);
    const subject = check?.subjectAccountId ?? null;
    if (!subject) return { error: 'This request has no Countersign check with a requester.' };
    const teams = await teamsOfUser(subject);
    if (!teams.ok) {
      console.log(`P11 teams=- code=${teams.code} status=${teams.status ?? '-'} ms=${teams.ms}`);
      return {
        teams: null,
        members: null,
        teamsMs: teams.ms,
        membersMs: 0,
        code: teams.code,
        status: teams.status,
      };
    }
    const first = teams.value[0];
    const members = first ? await membersOfTeam(first.ari) : null;
    const result = {
      teams: teams.value.length,
      members: members?.ok ? members.value.length : null,
      teamsMs: teams.ms,
      membersMs: members?.ms ?? 0,
      code: members && !members.ok ? members.code : null,
      status: members && !members.ok ? members.status : null,
    };
    console.log(
      `P11 check=${check?.id ?? '-'} teams=${result.teams} members=${result.members ?? '-'} teamsMs=${result.teamsMs} membersMs=${result.membersMs} code=${result.code ?? '-'}`,
    );
    return result;
  } catch (error) {
    rethrowIfConsentNeeded(error);
    const message = describeError(error);
    console.error(`P11 failed: ${message}`);
    return { error: `Diagnostics failed: ${message}` };
  }
});

export const agentPanelHandler = resolver.getDefinitions();
