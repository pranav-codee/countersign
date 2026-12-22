// Manager approval (step 4; D33 to D35, D42) and the "Caller can't sign in" mark (D33).
//
// The agent sends an approval to the subject's manager on file; Countersign adds the manager as a
// customer of the confirmation desk (D53), raises a confirmation request as the app, on the
// manager's behalf, and the manager answers in the help center's portal panel. An approval
// counts only when the expected signed-in account answers inside Countersign's interface,
// checked here on the server. Comments never count.
//
// The portal side dispatches on the factor's type: owner actions refuse approvals (ownerCheck.ts)
// and the actions here refuse owner checks, so neither flow can reach the other.
import { SETUP_PAGE_NAME } from '../core/adminPages';
import { randomUUID } from 'crypto';
import {
  APPROVAL_ORPHAN_NOTE,
  APPROVED_TEXT,
  approvalQuestion,
  approvalRequestText,
  approvalView,
  ATTESTED,
  canAnswerApproval,
  canSendApproval,
  customerRoleRefusalMessage,
  isStaleRefusal,
  vouchCustomerRoleRefusalMessage,
  MAX_APPROVALS_PER_TYPE,
  otherApproverIds,
  REJECTED_TEXT,
  refusalMessage,
  type ApprovalRefusal,
} from '../core/approval';
import {
  isCustomerRoleRefusal,
  readCreatedRequest,
  readJsmError,
  type CreatedRequestData,
} from '../core/jsm';
import { effectiveTimes } from '../core/directory';
import { checkReason } from '../core/ownerCheck';
import { UPGRADE_PENDING_ACTION_TEXT } from '../core/panelView';
import { responseWindowMs } from '../core/policy';
import { cantSignInClearedEventId, cantSignInEventId } from '../core/reconcile';
import { managerChangeSignal, totalScore } from '../core/risk';
import {
  ACTIVE_FACTOR_STATUSES,
  approvalEvents,
  isActiveFactor,
  isApprovalType,
  VOUCH_TYPE,
  type ApprovalType,
} from '../core/types';
import type { Policy } from '../core/policy';
import {
  fail,
  guardVerifier,
  httpStatusOf,
  PANEL_ORIGIN,
  raiseAndLedger,
  viaData,
  withReconcile,
  type ActionOrigin,
} from './actions';
import type { ActionResponse, ApprovalViewData, ApprovePayload } from './contracts';
import {
  addInternalComment,
  noteReason,
  getDisplayName,
  getIssueFacts,
  postAddCustomer,
  postConfirmationRequest,
  setConfirmationProperty,
  type HttpResult,
} from './jira';
import { enqueueImpersonation } from './impersonation';
import { onePersonMayPlayAll } from './kvs/demo';
import { getPolicy } from './kvs/store';
import { closeOne, reconcileQuietly } from './reconcile';
import { callbackAgentIds } from './callbacks';
import { isMigrationPending } from './schema';
import { describeError, isDuplicateKey } from './sql/db';
import { getDirectoryEntry, getDirectoryTimes } from './sql/directory';
import { storedActor, writeLedger } from './sql/ledger';
import { FACTOR_STATUS_WIDTH_MIGRATION } from './sql/migrations';
import {
  answerManagerApproval,
  answerTeammateVouch,
  denyCheck,
  finishFactor,
  getCheck,
  getCheckByIssue,
  getFactorByConfirmationKey,
  insertFactor,
  listFactors,
  listSignals,
  releaseFactorSlot,
  setCantSignIn,
  setFactorConfirmationIssue,
  type Check,
  type Factor,
} from './sql/records';

const TYPE = 'manager_approval' as const;
const minutesText = (n: number): string => `${n} minute${n === 1 ? '' : 's'}`;

/** Every refusal of a rule is its own event, so the id is unique per attempt (like D23's). */
export async function ledgerRefusal(
  check: Check,
  actorAccountId: string | null,
  action: 'send' | 'approve' | 'reject',
  reason: ApprovalRefusal,
  type: ApprovalType = TYPE,
  origin: ActionOrigin = PANEL_ORIGIN,
): Promise<void> {
  await writeLedger({
    eventId: `approval.refused:${check.id}:${action}:${reason}:${Date.now()}`,
    checkId: check.id,
    issueId: check.issueId,
    eventType: 'approval.refused',
    actorAccountId,
    data: { type, action, reason, ...viaData(origin) },
  });
  console.warn(`Approval refused type=${type} check=${check.id} action=${action} reason=${reason}`);
}

/** Who raised the original request for the caller (D34, Q2). Throws when it can't be read. */
export async function requestCreator(issueKey: string): Promise<string | null> {
  return (await getIssueFacts(issueKey)).creatorId;
}

// ---------- agent: send ----------

export async function sendManagerApproval(
  issue: { id: string; key: string },
  callerId: string | null,
  origin: ActionOrigin = PANEL_ORIGIN,
): Promise<ActionResponse> {
  // D54: until v007 widens factors.status, Forge SQL would truncate 'awaiting_approver' with no
  // error and reconcile would close the request just sent. No SQL error shows this, so the
  // send refuses up front, with the same text as any action during the upgrade window.
  if (await isMigrationPending(FACTOR_STATUS_WIDTH_MIGRATION)) {
    console.warn(
      `sendManagerApproval refused: database upgrade pending: ${FACTOR_STATUS_WIDTH_MIGRATION}`,
    );
    return { error: UPGRADE_PENDING_ACTION_TEXT };
  }
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail('Countersign has not assessed this request yet. Refresh in a moment.');
  const refused = await guardVerifier(check, callerId, issue.key, 'send_manager_approval', origin);
  if (refused) return refused;
  return withReconcile(check, callerId, () => sendApproval(check, issue, callerId, origin));
}

function parsedBody(result: HttpResult): unknown {
  try {
    return JSON.parse(result.body) as unknown;
  } catch {
    return null;
  }
}

/**
 * Jira's answer to adding the approver as a customer (D53): ledgered with the send. The status is
 * null when the call threw without one. A type, not an interface, so it is ledger JSON.
 */
type CustomerAdd = { status: number | null; i18nKey: string | null };

/**
 * D53: adds the approver as a customer of the confirmation desk (idempotent: 204 when they
 * already are one). Its answer never stops the send: on an Open desk the raise can work without
 * it, so a 403 (no Service desk administrator permission) or any error still goes on to the
 * raise. On a desk restricted to its customers, this lets the manager raise any request there,
 * which is why the outcome is ledgered. The log carries no account id and no Jira text.
 */
async function addApproverAsCustomer(
  serviceDeskId: string,
  approverAccountId: string,
  ids: { checkId: string; factorId: string },
): Promise<CustomerAdd> {
  let outcome: CustomerAdd;
  let thrown: unknown = null;
  try {
    const result = await postAddCustomer(serviceDeskId, approverAccountId);
    outcome = { status: result.status, i18nKey: readJsmError(result.body).i18nKey };
  } catch (error) {
    thrown = error;
    outcome = { status: httpStatusOf(error), i18nKey: null };
  }
  const ok = outcome.status !== null && outcome.status >= 200 && outcome.status < 300;
  const line =
    `Manager approval customer add check=${ids.checkId} factor=${ids.factorId} ` +
    `status=${outcome.status ?? '-'} i18nKey=${outcome.i18nKey ?? '-'}` +
    (thrown ? ` error=${describeError(thrown)}` : '');
  if (ok) console.log(line);
  else console.warn(line);
  return outcome;
}

async function sendApproval(
  check: Check,
  issue: { id: string; key: string },
  callerId: string | null,
  origin: ActionOrigin,
): Promise<ActionResponse> {
  const started = Date.now();
  const policy = await getPolicy();
  if (!policy.confirmation) {
    return fail(
      `No confirmation request type is set. Ask your Jira admin to choose one on ${SETUP_PAGE_NAME}.`,
    );
  }
  const subject = check.subjectAccountId;
  const [factors, entry, times] = await Promise.all([
    listFactors(check.id),
    subject ? getDirectoryEntry(subject) : Promise.resolve(null),
    subject ? getDirectoryTimes(subject) : Promise.resolve(null),
  ]);
  let creatorId: string | null;
  try {
    creatorId = await requestCreator(issue.key);
  } catch (error) {
    // Fail closed: without the creator, the separation rule can't be checked (D34).
    console.warn(`Manager approval: creator unreadable check=${check.id}: ${describeError(error)}`);
    return fail(
      "Countersign couldn't read who raised this request, so it can't check who may approve it. Try again.",
    );
  }
  const verdict = canSendApproval({
    agentAccountId: callerId,
    subjectAccountId: subject,
    managerAccountId: entry?.managerAccountId ?? null,
    requestCreatorId: creatorId,
    callbackAgentIds: await callbackAgentIds(check.id),
    demo: await onePersonMayPlayAll(check),
    checkStatus: check.status,
    factors,
    otherApproverIds: otherApproverIds(TYPE, factors),
  });
  if (!verdict.ok) {
    await ledgerRefusal(check, callerId, 'send', verdict.reason, TYPE, origin);
    return fail(verdict.message);
  }
  if (!subject) return fail('This check has no recorded requester.');

  // D42 at send time: a manager set after the check was scored still adds its risk.
  const now = Date.now();
  const setTimes = effectiveTimes(entry?.source ?? null, times, check.demo, now);
  const signal = managerChangeSignal(setTimes ? setTimes.managerSetAtMs : undefined, now);
  await raiseAndLedger(check, signal, callerId, now);

  return deliverApproval({
    check,
    issue,
    callerId,
    origin,
    policy,
    confirmation: policy.confirmation,
    started,
    type: TYPE,
    subject,
    approverAccountId: verdict.approverAccountId,
    slot: verdict.slot,
    callbackOffered: !!entry?.phoneHash,
    sentData: {},
  });
}

/** What each approval type's send says. */
const SEND_TEXT: Record<
  ApprovalType,
  { label: string; lower: string; raced: string; who: string; notCustomer: (cb: boolean) => string }
> = {
  manager_approval: {
    label: 'Manager approval',
    lower: 'manager approval',
    raced: 'Someone else just sent a manager approval. Refresh the panel.',
    who: 'The manager',
    notCustomer: customerRoleRefusalMessage,
  },
  teammate_vouch: {
    label: 'Vouch request',
    lower: 'vouch request',
    raced: 'Someone else just sent a vouch request. Refresh the panel.',
    who: 'The teammate',
    notCustomer: vouchCustomerRoleRefusalMessage,
  },
};

export interface DeliverApproval {
  check: Check;
  issue: { id: string; key: string };
  callerId: string | null;
  origin: ActionOrigin;
  policy: Policy;
  confirmation: NonNullable<Policy['confirmation']>;
  started: number;
  type: ApprovalType;
  subject: string;
  approverAccountId: string;
  slot: number;
  /** Step 5: whether the refusal for a non-customer may suggest the callback. */
  callbackOffered: boolean;
  /** Extra ledger data for the sent entry (the vouch's counts). Never names. */
  sentData: Record<string, number | string | boolean | null>;
}

/**
 * Step 4's send, for either approval type (D60): the factor in its slot, the approver as a
 * customer (D53), the confirmation request as the app on the approver's behalf, the link and
 * the property, then `{type}.sent`. Each failure voids the factor and frees its slot.
 */
export async function deliverApproval(a: DeliverApproval): Promise<ActionResponse> {
  const { check, issue, callerId, origin, policy, started } = a;
  const text = SEND_TEXT[a.type];
  const now = Date.now();
  const factorId = randomUUID();
  try {
    await insertFactor({
      id: factorId,
      checkId: check.id,
      type: a.type,
      status: 'awaiting_approver',
      subjectAccountId: a.subject,
      confirmationIssueId: null,
      confirmationIssueKey: null,
      codeHash: null,
      codeExpiresAtMs: null,
      codesIssued: 0,
      attempts: 0,
      sentByAccountId: callerId,
      expiresAtMs: now + responseWindowMs(policy),
      createdAtMs: now,
      updatedAtMs: now,
      finishedAtMs: null,
      approverAccountId: a.approverAccountId,
      slot: a.slot,
    });
  } catch (error) {
    // The unique (check, type, slot) index: another click claimed this slot first.
    if (isDuplicateKey(error)) {
      return fail(text.raced);
    }
    throw error;
  }

  // D53: make the manager a customer of the confirmation desk first. Never fails the send.
  const customerAdd = await addApproverAsCustomer(
    a.confirmation.serviceDeskId,
    a.approverAccountId,
    { checkId: check.id, factorId },
  );

  // Raise the request as the app, on the manager's behalf (D1, D34). Jira's text is never
  // logged or stored: it can carry a name. Only the status and JSM's i18n key are.
  let result: HttpResult | null = null;
  let thrown: unknown = null;
  try {
    result = await postConfirmationRequest({
      serviceDeskId: a.confirmation.serviceDeskId,
      requestTypeId: a.confirmation.requestTypeId,
      onBehalfOf: a.approverAccountId,
      text: approvalRequestText(issue.key),
    });
  } catch (error) {
    thrown = error;
  }
  const created: CreatedRequestData | null =
    result && result.status >= 200 && result.status < 300
      ? readCreatedRequest(parsedBody(result))
      : null;
  if (!created) {
    const status = result?.status ?? httpStatusOf(thrown);
    const i18nKey = result ? readJsmError(result.body).i18nKey : null;
    // D53: the manager lacks the site's JSM customer role, which only an org admin can grant.
    const notCustomer = isCustomerRoleRefusal(status, i18nKey);
    console.error(
      `${text.label} not sent check=${check.id} factor=${factorId} status=${status ?? '-'} i18nKey=${i18nKey ?? '-'}` +
        (thrown && status === null ? ` error=${describeError(thrown)}` : ''),
    );
    await finishFactor(factorId, ['awaiting_approver'], 'void', Date.now());
    await releaseFactorSlot(factorId, Date.now());
    await writeLedger({
      eventId: `${a.type}.failed:${factorId}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: `${a.type}.failed`,
      actorAccountId: callerId,
      data: {
        factorId,
        type: a.type,
        stage: 'raise',
        status,
        i18nKey,
        customerAdd,
        ...(notCustomer ? { reason: 'approver_not_customer' } : {}),
      },
    });
    if (notCustomer) {
      // Step 5: the callback is offered when the person has a number on file.
      return fail(text.notCustomer(a.callbackOffered));
    }
    return fail(
      `The ${text.lower} could not be sent${status ? ` (Jira answered HTTP ${status})` : ''}. ` +
        "It doesn't count as one of the two. Try again, or ask your admin to check forge logs.",
    );
  }

  // Link it to the factor and switch its portal panel on (D4). If this fails, the request
  // exists and the manager was notified, so it is cancelled and noted (finding 7).
  try {
    await setFactorConfirmationIssue(factorId, created.issueId, created.issueKey, Date.now());
    await setConfirmationProperty(created.issueKey, { v: 1, checkId: check.id, factorId });
  } catch (error) {
    const status = httpStatusOf(error);
    console.error(
      `${text.label} not linked check=${check.id} factor=${factorId} status=${status ?? '-'}`,
    );
    await finishFactor(factorId, ['awaiting_approver'], 'void', Date.now());
    await releaseFactorSlot(factorId, Date.now());
    await writeLedger({
      eventId: `${a.type}.failed:${factorId}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: `${a.type}.failed`,
      actorAccountId: callerId,
      data: {
        factorId,
        type: a.type,
        stage: 'link',
        status,
        confirmationIssueKey: created.issueKey,
        customerAdd,
      },
    });
    try {
      await addInternalComment(created.issueKey, APPROVAL_ORPHAN_NOTE);
    } catch (noteError) {
      console.warn(`Orphan note not added check=${check.id}: ${describeError(noteError)}`);
    }
    await closeOne(check, { factorId, issueKey: created.issueKey, outcome: 'other' }, callerId);
    return fail(
      `The ${text.lower} was raised as ${created.issueKey} but could not be linked, so it was cancelled. Try again.`,
    );
  }

  await writeLedger({
    eventId: `${a.type}.sent:${factorId}`,
    checkId: check.id,
    issueId: check.issueId,
    eventType: `${a.type}.sent`,
    actorAccountId: callerId,
    data: {
      factorId,
      type: a.type,
      confirmationIssueKey: created.issueKey,
      approver: await storedActor(a.approverAccountId),
      number: a.slot,
      responseMinutes: policy.ownerResponseMinutes,
      customerAdd,
      ...a.sentData,
      ...viaData(origin),
    },
  });
  console.log(`${text.label} sent check=${check.id} factor=${factorId} ms=${Date.now() - started}`);
  return {
    ok: true,
    tone: 'success',
    factorId,
    message:
      `${text.label} sent (${created.issueKey}). ${text.who} answers it in their help center. ` +
      `It expires if they don't answer within ${minutesText(policy.ownerResponseMinutes)}.`,
  };
}

// ---------- agent: cancel a waiting approval (D26's cancel with a reason) ----------

export function cancelManagerApproval(
  issue: { id: string; key: string },
  callerId: string | null,
  rawReason: unknown,
): Promise<ActionResponse> {
  return cancelApproval(TYPE, issue, callerId, rawReason);
}

/** D26's cancel with a reason, for either approval type. */
export async function cancelApproval(
  type: ApprovalType,
  issue: { id: string; key: string },
  callerId: string | null,
  rawReason: unknown,
): Promise<ActionResponse> {
  const text = SEND_TEXT[type];
  const reason = checkReason(rawReason);
  if (!reason.ok) return fail(reason.message);
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail('There is no check on this request.');
  const action = type === TYPE ? 'cancel_manager_approval' : 'cancel_teammate_vouch';
  const refused = await guardVerifier(check, callerId, issue.key, action);
  if (refused) return refused;
  return withReconcile(check, callerId, async () => {
    if (check.status !== 'open') return fail(`This check is ${check.status}.`);
    const factor =
      [...(await listFactors(check.id))]
        .reverse()
        .find((f) => f.type === type && isActiveFactor(f.status)) ?? null;
    if (!factor) return fail(`No ${text.lower} is waiting. Refresh the panel.`);
    if (!(await finishFactor(factor.id, ACTIVE_FACTOR_STATUSES, 'void', Date.now()))) {
      return fail(`The ${text.lower} changed in the meantime. Refresh the panel.`);
    }
    await writeLedger({
      eventId: `factor.voided:${factor.id}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'approval.cancelled',
      actorAccountId: callerId,
      data: { factorId: factor.id, type, reasonLength: reason.reason.length },
    });
    const unsaved = await noteReason(issue.key, `The ${text.lower} was cancelled`, reason.reason);
    return {
      ok: true,
      tone: 'information',
      message: `${text.label} cancelled. It still counts as one of the ${MAX_APPROVALS_PER_TYPE}.${unsaved}`,
    };
  });
}

// ---------- agent: "Caller can't sign in" (D33) ----------

/**
 * Marks or clears "Caller can't sign in". It changes only the order of the panel's factor
 * sections: no points, no tier, no waived factor. The same guard as every agent action.
 */
export async function setCallerCantSignIn(
  issue: { id: string; key: string },
  callerId: string | null,
  marked: boolean,
): Promise<ActionResponse> {
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail('There is no check on this request.');
  const action = marked ? 'mark_cant_sign_in' : 'clear_cant_sign_in';
  const refused = await guardVerifier(check, callerId, issue.key, action);
  if (refused) return refused;
  if (check.status !== 'open') return fail(`This check is ${check.status}.`);
  const now = Date.now();
  // Audit B, F10: the entry is keyed on the stored mark (its time), so reconcile can write a
  // missing mark entry under the same id. A clear is keyed on the mark it cleared.
  const clearedMarkMs = check.cantSignInAtMs;
  if (!(await setCantSignIn(check.id, marked ? now : null, now))) {
    return fail(
      marked
        ? 'It is already marked, or the check changed. Refresh the panel.'
        : 'It is already cleared, or the check changed. Refresh the panel.',
    );
  }
  await writeLedger(
    marked
      ? {
          eventId: cantSignInEventId(check.id, now),
          checkId: check.id,
          issueId: check.issueId,
          eventType: 'check.cant_sign_in',
          actorAccountId: callerId,
          data: { markedAtMs: now },
        }
      : {
          eventId: cantSignInClearedEventId(check.id, clearedMarkMs ?? now),
          checkId: check.id,
          issueId: check.issueId,
          eventType: 'check.cant_sign_in_cleared',
          actorAccountId: callerId,
          data: { markedAtMs: clearedMarkMs },
        },
  );
  console.log(`Caller can't sign in ${marked ? 'marked' : 'cleared'} check=${check.id}`);
  return {
    ok: true,
    tone: 'information',
    message: marked
      ? "Marked: the caller can't sign in. Send the manager approval first. Nothing about the proof changes."
      : "Cleared: the caller can't sign in.",
  };
}

// ---------- portal: the approver's side ----------

async function loadApproval(requestKey: string): Promise<{ factor: Factor; check: Check } | null> {
  const factor = await getFactorByConfirmationKey(requestKey);
  if (!factor || !isApprovalType(factor.type)) return null;
  const check = await getCheck(factor.checkId);
  return check ? { factor, check } : null;
}

/** The approval's portal view, or null when this request isn't an approval. */
export async function getApprovalView(
  requestKey: string,
  viewerId: string | null,
): Promise<ApprovalViewData | null> {
  const first = await loadApproval(requestKey);
  if (!first) return null;
  // Apply expiry and a manager change before showing the approver anything (D25, Q3).
  const reconciled = await reconcileQuietly(first.check.id);
  const check = reconciled?.check ?? first.check;
  const factor = reconciled?.factors.find((f) => f.id === first.factor.id) ?? first.factor;
  const view = approvalView({
    viewerAccountId: viewerId,
    approverAccountId: factor.approverAccountId,
    factorStatus: factor.status,
    checkStatus: check.status,
    expiresAtMs: factor.expiresAtMs,
    nowMs: Date.now(),
  });
  const isApprover = !!viewerId && viewerId === factor.approverAccountId;
  let question: ApprovalViewData['question'] = null;
  if (view === 'approve') {
    let name: string | null = null;
    try {
      // D72: an erased (closed) subject has no account left to name.
      name = factor.subjectAccountId ? await getDisplayName(factor.subjectAccountId) : null;
    } catch (error) {
      console.warn(`Approval view: name unavailable factor=${factor.id}: ${describeError(error)}`);
    }
    question = approvalQuestion({
      type: isApprovalType(factor.type) ? factor.type : TYPE,
      subjectName: name,
      category: check.category,
      requestKey: check.issueKey,
    });
  }
  return {
    kind: 'approval',
    type: isApprovalType(factor.type) ? factor.type : TYPE,
    view,
    requestKey: isApprover ? check.issueKey : null,
    question,
    expiresAtMs: view === 'approve' ? factor.expiresAtMs : null,
  };
}

type Answer = 'approve' | 'reject';

const ALREADY_ANSWERED = 'This approval was already answered. Reload the page.';

/**
 * The guarded write changed nothing (fix 1). If the approval still waits and its window hasn't
 * closed, the only condition that failed is the manager on file, which changed after the earlier
 * read: refuse it as a changed manager, ledgered. Otherwise someone answered first, or it expired.
 */
async function answerNotWritten(
  requestKey: string,
  factor: Factor,
  check: Check,
  viewerId: string | null,
  action: Answer,
): Promise<ActionResponse> {
  const current = await getFactorByConfirmationKey(requestKey);
  if (current?.id !== factor.id || current.status !== 'awaiting_approver') {
    return { error: ALREADY_ANSWERED };
  }
  // The window closed between the read and the write (D26, audit finding 8): a stale page.
  if (current.expiresAtMs !== null && Date.now() > current.expiresAtMs) {
    return { error: refusalMessage('expired', isApprovalType(factor.type) ? factor.type : TYPE) };
  }
  if (factor.type === VOUCH_TYPE) {
    // A vouch has no manager tie: its guarded write only fails on a race.
    return { error: ALREADY_ANSWERED };
  }
  await ledgerRefusal(check, viewerId, action, 'manager_changed');
  return { error: refusalMessage('manager_changed') };
}

async function answerApproval(
  action: Answer,
  requestKey: string,
  viewerId: string | null,
  payload: ApprovePayload | null | undefined,
): Promise<ActionResponse> {
  const factor = await getFactorByConfirmationKey(requestKey);
  if (factor && !isApprovalType(factor.type)) {
    console.warn(`Approval action refused on a ${factor.type} factor=${factor.id}`);
    return { error: 'This request is not an approval.' };
  }
  const check = factor ? await getCheck(factor.checkId) : null;
  if (!factor || !check || !isApprovalType(factor.type)) {
    return { error: 'This request is not an active Countersign approval.' };
  }
  const type = factor.type;
  const events = approvalEvents(type);

  const subject = check.subjectAccountId;
  const entry = subject ? await getDirectoryEntry(subject) : null;
  let creatorId: string | null = null;
  const relaxed = await onePersonMayPlayAll(check);
  // D23-demo relaxes the manager's separation only (core/approval.ts), so a vouch always reads it.
  if (action === 'approve' && (!relaxed || type === VOUCH_TYPE)) {
    try {
      creatorId = await requestCreator(check.issueKey);
    } catch (error) {
      console.warn(`Approval: creator unreadable check=${check.id}: ${describeError(error)}`);
      return { error: "Countersign couldn't check this approval. Try again in a moment." };
    }
  }
  const verdict = canAnswerApproval({
    action,
    viewerAccountId: viewerId,
    factor: {
      type: factor.type,
      status: factor.status,
      approverAccountId: factor.approverAccountId,
      sentByAccountId: factor.sentByAccountId,
      expiresAtMs: factor.expiresAtMs,
    },
    subjectAccountId: subject,
    managerOnFile: entry?.managerAccountId ?? null,
    requestCreatorId: creatorId,
    callbackAgentIds: await callbackAgentIds(check.id),
    demo: relaxed,
    checkStatus: check.status,
    nowMs: Date.now(),
    attestations: {
      spokeDirectly: payload?.spokeDirectly === true,
      subjectAsked: payload?.subjectAsked === true,
    },
    otherApproverIds: otherApproverIds(type, await listFactors(check.id)),
  });
  if (!verdict.ok) {
    if (!isStaleRefusal(verdict.reason) && verdict.reason !== 'attestation_missing') {
      await ledgerRefusal(check, viewerId, action, verdict.reason, type);
    }
    // A stale page or a changed manager: reconcile ends the factor if it should.
    await reconcileQuietly(check.id, { actorAccountId: viewerId, closeConfirmations: true });
    return { error: verdict.message };
  }

  const now = Date.now();
  try {
    // The guarded write: the manager's also checks the manager still on file; the vouch's
    // checks the viewer is still its approver (D60).
    const write = (to: 'passed' | 'denied') =>
      type === VOUCH_TYPE
        ? answerTeammateVouch(factor.id, viewerId ?? '', to, now)
        : answerManagerApproval(factor.id, to, now);
    if (action === 'approve') {
      if (!(await write('passed'))) {
        return await answerNotWritten(requestKey, factor, check, viewerId, action);
      }
      await writeLedger({
        eventId: `${events.approved}:${factor.id}`,
        checkId: check.id,
        issueId: check.issueId,
        eventType: events.approved,
        actorAccountId: viewerId,
        data: { factorId: factor.id, type, attested: [...ATTESTED] },
      });
      console.log(`Approval approved type=${type} check=${check.id} factor=${factor.id}`);
      return { ok: true, tone: 'success', message: APPROVED_TEXT };
    }
    // Reject: the factor first, as the guard against a double click; then the check. A failure
    // in between leaves a denied factor, which reconcile turns into a denied check. The same
    // guard as Approve: a former manager can't reject either (Q3).
    if (!(await write('denied'))) {
      return await answerNotWritten(requestKey, factor, check, viewerId, action);
    }
    const score = Math.max(totalScore(await listSignals(check.id)), check.score);
    await denyCheck(check.id, score, now);
    await writeLedger({
      eventId: `${events.rejected}:${factor.id}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: events.rejected,
      actorAccountId: viewerId,
      data: { factorId: factor.id, type, previousTier: check.tier, tier: 'critical' },
    });
    console.warn(`Approval rejected type=${type} check=${check.id} factor=${factor.id}`);
    await enqueueImpersonation(check.id);
    return { ok: true, tone: 'success', message: REJECTED_TEXT };
  } finally {
    // Verifies (or denies) the check from the stored rows, and closes the request (D25).
    await reconcileQuietly(check.id, { actorAccountId: viewerId, closeConfirmations: true });
  }
}

export function approveAsApprover(
  requestKey: string,
  viewerId: string | null,
  payload: ApprovePayload | null | undefined,
): Promise<ActionResponse> {
  return answerApproval('approve', requestKey, viewerId, payload);
}

export function rejectAsApprover(
  requestKey: string,
  viewerId: string | null,
): Promise<ActionResponse> {
  return answerApproval('reject', requestKey, viewerId, null);
}
