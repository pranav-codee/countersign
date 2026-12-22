// The owner check (PLAN.md section 3; D1, D3, D15, D17, D21, D23 to D29). The resolvers are thin
// wrappers around these functions. Account ids come from the server-side context only.
//
// Each action writes its own fact (the factor's new state and its ledger entry), then runs
// reconcile, which applies everything that follows from the stored rows: lockout signals, the
// tier, locking, verification, expiry and closing finished confirmation requests (D25).
import { SETUP_PAGE_NAME } from '../core/adminPages';
import { randomInt, randomUUID } from 'crypto';
import {
  checkCode,
  CODE_TTL_MS,
  generateCode,
  hashCode,
  MAX_ATTEMPTS,
  MAX_CODES_PER_FACTOR,
} from '../core/codes';
import {
  awaitingDeadline,
  canCancelOwnerCheck,
  canStartOwnerCheck,
  checkReason,
  codeIssuedDeadline,
  deniedMessage,
  lockoutMessage,
  MAX_OWNER_CHECKS,
  nextOwnerSlot,
  ownerCheckRequestText,
} from '../core/ownerCheck';
import { responseWindowMs } from '../core/policy';
import { ownerMayStillDeny, portalActions, portalView } from '../core/portal';
import { describeMissing, freshRootKeys } from '../core/proof';
import { reporterKey } from '../core/reporterChange';
import { confirmationTamperedSignal, totalScore } from '../core/risk';
import {
  ACTIVE_FACTOR_STATUSES,
  CATEGORY_ACTIONS,
  deniedByTypes,
  factorRecipient,
  isActiveFactor,
  isApprovalType,
} from '../core/types';
import {
  fail,
  guardVerifier,
  httpStatusOf,
  PANEL_ORIGIN,
  viaData,
  withReconcile,
  type ActionOrigin,
} from './actions';
import type { ActionResponse, CodeResponse, OwnerViewResponse } from './contracts';
import { enqueueImpersonation } from './impersonation';
import { tellSecurityOwnerDenied } from './override';
import {
  addInternalComment,
  noteReason,
  raiseConfirmationRequest,
  setConfirmationProperty,
} from './jira';
import { PROOF_UNKNOWN_TEXT, proofBlockNextStep } from '../core/proofLife';
import { getPolicy } from './kvs/store';
import { proofLife } from './proofLife';
import { closeOne, reconcileQuietly } from './reconcile';
import {
  getInstallKey,
  isCodeKeyPresent,
  MISSING_KEY_MESSAGE,
  MissingCodeKeyError,
} from './secrets';
import { describeError, isDuplicateKey } from './sql/db';
import { writeLedger } from './sql/ledger';
import { overrideOnCheck } from './sql/overrides';
import {
  claimOwnerCheckSlot,
  denyCheck,
  finishFactor,
  getCheck,
  getCheckByIssue,
  getFactorByConfirmationIssueId,
  getFactorByConfirmationKey,
  insertFactor,
  insertSignal,
  issueFirstCode,
  listFactors,
  listSignals,
  recordCodeOutcome,
  reissueCode,
  releaseFactorSlot,
  releaseOwnerCheckSlot,
  setCheckStatus,
  setFactorConfirmationIssue,
  type Check,
  type Factor,
} from './sql/records';

const minutesText = (n: number): string => `${n} minute${n === 1 ? '' : 's'}`;
const CHANGED_MEANWHILE = 'Someone else just changed this check. Refresh and try again.';
/** Every waiting status, approvals included: a withdraw or a tampered request ends them all. */
const ACTIVE = ACTIVE_FACTOR_STATUSES;
/** D90: the owner says no after the owner check is over: what it had become no longer stands. */
const LATE_DENY_FROM = [...ACTIVE, 'passed', 'locked', 'expired', 'void'] as const;

function passedTypes(factors: readonly Factor[]): string[] {
  return factors.filter((f) => f.status === 'passed').map((f) => f.type);
}

export function activeOwnerFactor(factors: readonly Factor[]): Factor | null {
  return (
    [...factors].reverse().find((f) => f.type === 'owner_check' && isActiveFactor(f.status)) ?? null
  );
}

// ---------- agent: start an owner check ----------

const ORPHAN_NOTE =
  'Countersign could not finish setting up this confirmation request, so it has been cancelled. ' +
  'It needs no action. The agent can send a new owner check from the original request.';

export async function startOwnerCheck(
  issue: { id: string; key: string },
  callerId: string | null,
  origin: ActionOrigin = PANEL_ORIGIN,
): Promise<ActionResponse> {
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail('Countersign has not assessed this request yet. Refresh in a moment.');
  const refused = await guardVerifier(check, callerId, issue.key, 'start_owner_check', origin);
  if (refused) return refused;
  return withReconcile(check, callerId, () => sendOwnerCheck(check, issue, callerId, origin));
}

/** D68: the demo setup acting as the app. Its only use is startDemoOwnerCheck below. */
const DEMO_SETUP_ORIGIN: ActionOrigin = {
  via: 'demo_setup',
  canWork: () => Promise.resolve(true),
};

/**
 * Step 12's owner-seat scenario (D68): the judge is the subject, so D23 stops them sending the
 * owner check to themselves. The setup sends it as the app instead, only for a check marked demo
 * whose issue the setup itself created (M). Entering the code is unchanged: D23 still refuses
 * the subject typing a code into their own request.
 */
export async function startDemoOwnerCheck(
  issue: { id: string; key: string },
  demoIssueIds: readonly string[],
): Promise<ActionResponse> {
  if (!demoIssueIds.includes(issue.id)) {
    return fail('Only a demo request the setup created can be sent this way.');
  }
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail('Countersign has not assessed this request yet. Refresh in a moment.');
  if (!check.demo) return fail('Only a demo check can be sent this way.');
  return withReconcile(check, null, () => sendOwnerCheck(check, issue, null, DEMO_SETUP_ORIGIN));
}

async function sendOwnerCheck(
  check: Check,
  issue: { id: string; key: string },
  callerId: string | null,
  origin: ActionOrigin,
): Promise<ActionResponse> {
  const factors = await listFactors(check.id);
  const eligible = canStartOwnerCheck({
    checkStatus: check.status,
    ownerChecksSent: check.ownerChecksSent,
    ownerFactorStatuses: factors.filter((f) => f.type === 'owner_check').map((f) => f.status),
    deniedBy: deniedByTypes(factors.filter((f) => f.status === 'denied').map((f) => f.type)),
  });
  if (!eligible.ok) return fail(eligible.message);

  const policy = await getPolicy();
  if (!policy.confirmation) {
    return fail(
      `No confirmation request type is set. Ask your Jira admin to choose one on ${SETUP_PAGE_NAME}.`,
    );
  }
  if (!isCodeKeyPresent()) return fail(MISSING_KEY_MESSAGE);
  const subject = check.subjectAccountId;
  if (!subject) return fail('This check has no recorded requester, so no owner check can be sent.');

  // Audit finding 9: the factor first, in a slot the unique index lets only one send take, then
  // the count. Two clicks can no longer both send: the second one's factor is refused.
  const slot = nextOwnerSlot(factors);
  if (slot === null) return fail(`All ${MAX_OWNER_CHECKS} owner checks have been used.`);
  const now = Date.now();
  const factorId = randomUUID();
  try {
    await insertFactor({
      id: factorId,
      checkId: check.id,
      type: 'owner_check',
      status: 'awaiting_owner',
      subjectAccountId: subject,
      confirmationIssueId: null,
      confirmationIssueKey: null,
      codeHash: null,
      codeExpiresAtMs: null,
      codesIssued: 0,
      attempts: 0,
      sentByAccountId: callerId,
      expiresAtMs: awaitingDeadline(now, responseWindowMs(policy)),
      createdAtMs: now,
      updatedAtMs: now,
      finishedAtMs: null,
      approverAccountId: null,
      slot,
    });
  } catch (error) {
    if (isDuplicateKey(error)) return fail(CHANGED_MEANWHILE);
    throw error;
  }
  if (!(await claimOwnerCheckSlot(check.id, check.ownerChecksSent, now))) {
    // Another send changed the count first: this factor never goes out. It is recorded as a
    // failed send, so reconcile repairs nothing for it, and its slot is given back.
    await finishFactor(factorId, ACTIVE, 'void', Date.now());
    await releaseFactorSlot(factorId, Date.now());
    await writeLedger({
      eventId: `owner_check.failed:${factorId}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'owner_check.failed',
      actorAccountId: callerId,
      data: { factorId, stage: 'claim', status: null },
    });
    return fail(CHANGED_MEANWHILE);
  }

  // Step 1: raise the confirmation request on the owner's behalf (D1).
  let created: { issueId: string; issueKey: string };
  try {
    created = await raiseConfirmationRequest({
      serviceDeskId: policy.confirmation.serviceDeskId,
      requestTypeId: policy.confirmation.requestTypeId,
      onBehalfOf: subject,
      text: ownerCheckRequestText(issue.key),
    });
  } catch (error) {
    const status = httpStatusOf(error);
    console.error(`Owner check not sent check=${check.id}: ${describeError(error)}`);
    await finishFactor(factorId, ACTIVE, 'void', Date.now());
    await releaseFactorSlot(factorId, Date.now());
    await releaseOwnerCheckSlot(check.id, Date.now());
    await writeLedger({
      eventId: `owner_check.failed:${factorId}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'owner_check.failed',
      actorAccountId: callerId,
      data: { factorId, stage: 'raise', status },
    });
    return fail(
      `The owner check could not be sent${status ? ` (Jira answered HTTP ${status})` : ''}. Try again, or ask your admin to check forge logs.`,
    );
  }

  // Step 2: link it to the factor and switch its portal panel on (D4). If this fails, the
  // request exists and the owner was notified, so it is cancelled and noted (finding 7).
  try {
    await setFactorConfirmationIssue(factorId, created.issueId, created.issueKey, Date.now());
    await setConfirmationProperty(created.issueKey, { v: 1, checkId: check.id, factorId });
  } catch (error) {
    const status = httpStatusOf(error);
    console.error(`Owner check not linked check=${check.id}: ${describeError(error)}`);
    await finishFactor(factorId, ACTIVE, 'void', Date.now());
    await releaseFactorSlot(factorId, Date.now());
    await releaseOwnerCheckSlot(check.id, Date.now());
    await writeLedger({
      eventId: `owner_check.failed:${factorId}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'owner_check.failed',
      actorAccountId: callerId,
      data: { factorId, stage: 'link', status, confirmationIssueKey: created.issueKey },
    });
    try {
      await addInternalComment(created.issueKey, ORPHAN_NOTE);
    } catch (noteError) {
      console.warn(`Orphan note not added check=${check.id}: ${describeError(noteError)}`);
    }
    await closeOne(check, { factorId, issueKey: created.issueKey, outcome: 'other' }, callerId);
    return fail(
      `The owner check was raised as ${created.issueKey} but could not be linked, so it was cancelled. Try again.`,
    );
  }

  await writeLedger({
    eventId: `owner_check.sent:${factorId}`,
    checkId: check.id,
    issueId: check.issueId,
    eventType: 'owner_check.sent',
    actorAccountId: callerId,
    data: {
      factorId,
      confirmationIssueKey: created.issueKey,
      number: check.ownerChecksSent + 1,
      responseMinutes: policy.ownerResponseMinutes,
      ...viaData(origin),
    },
  });
  return {
    ok: true,
    tone: 'success',
    factorId,
    message:
      `Owner check sent (${created.issueKey}). Ask the caller to open it in their help center now, ` +
      `choose "Yes, it was me" and read you the 6-digit code. It expires if nobody answers within ${minutesText(policy.ownerResponseMinutes)}.`,
  };
}

// ---------- agent: enter the code ----------

export async function submitCode(
  issue: { id: string; key: string },
  callerId: string | null,
  rawCode: string,
): Promise<ActionResponse> {
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail('Countersign has not assessed this request yet.');
  const refused = await guardVerifier(check, callerId, issue.key, 'submit_code');
  if (refused) return refused;
  if (check.status !== 'open')
    return fail(`This check is ${check.status}; no code can be entered.`);
  return withReconcile(check, callerId, () => enterCode(check, callerId, rawCode));
}

async function enterCode(
  check: Check,
  callerId: string | null,
  rawCode: string,
): Promise<ActionResponse> {
  const factors = await listFactors(check.id);
  const denied = factors.filter((f) => f.status === 'denied');
  if (denied.length > 0) return fail(deniedMessage(deniedByTypes(denied.map((f) => f.type))));
  const factor = activeOwnerFactor(factors);
  if (!factor) return fail('No owner check is waiting for a code. Send an owner check first.');

  let installKey: Buffer;
  try {
    installKey = getInstallKey();
  } catch (error) {
    if (error instanceof MissingCodeKeyError) return fail(MISSING_KEY_MESSAGE);
    throw error;
  }
  // D72: a closed account's subject was erased, so no code can be bound to it any more.
  if (!factor.subjectAccountId) return fail(ERASED_SUBJECT_MESSAGE);
  const binding = {
    checkId: check.id,
    factorId: factor.id,
    subjectAccountId: factor.subjectAccountId,
  };
  const now = Date.now();
  const result = checkCode(
    {
      status: factor.status,
      codeHash: factor.codeHash,
      expiresAtMs: factor.codeExpiresAtMs,
      attempts: factor.attempts,
    },
    typeof rawCode === 'string' ? rawCode : '',
    now,
    (code) => hashCode(installKey, binding, code),
  );

  switch (result.outcome) {
    case 'invalid_format':
      return fail('Enter the 6-digit code the caller reads to you.');
    case 'not_issued':
      return fail(
        'The owner has not confirmed yet. Ask them to choose "Yes, it was me" in their help center.',
      );
    case 'expired':
      // Reconcile ends the factor once the last code has expired (D26).
      return fail(
        factor.codesIssued >= MAX_CODES_PER_FACTOR
          ? 'The last code has expired and no more codes can be issued for this owner check. Send a new owner check if one is left.'
          : 'That code has expired. Ask the owner to choose "Get a new code" in their help center.',
      );
    case 'already_used':
      return fail('That code was already used.');
    case 'already_locked':
    case 'closed':
      return fail('This owner check is closed. Refresh the panel.');
    case 'wrong': {
      const saved = await recordCodeOutcome(
        factor,
        { status: 'code_issued', attempts: result.attempts, clearCode: false },
        now,
      );
      if (!saved) return fail('Another code was entered at the same time. Refresh and try again.');
      await writeLedger({
        eventId: `code.wrong:${factor.id}:${result.attempts}`,
        checkId: check.id,
        issueId: check.issueId,
        eventType: 'code.wrong',
        actorAccountId: callerId,
        data: { factorId: factor.id, attemptsLeft: result.attemptsLeft },
      });
      return {
        ok: false,
        tone: 'warning',
        message: `That code is wrong. ${result.attemptsLeft} attempt${result.attemptsLeft === 1 ? '' : 's'} left of ${MAX_ATTEMPTS}.`,
      };
    }
    case 'locked': {
      const saved = await recordCodeOutcome(
        factor,
        { status: 'locked', attempts: result.attempts, clearCode: true },
        now,
      );
      if (!saved) return fail('Another code was entered at the same time. Refresh and try again.');
      await writeLedger({
        eventId: `factor.locked:${factor.id}`,
        checkId: check.id,
        issueId: check.issueId,
        eventType: 'factor.locked',
        actorAccountId: callerId,
        data: { factorId: factor.id },
      });
      // Reconcile adds the +20 signal, re-tiers and, on the second lockout, locks the check.
      const after = await reconcileQuietly(check.id, {
        actorAccountId: callerId,
        closeConfirmations: true,
      });
      const c = after?.check;
      return fail(
        c
          ? lockoutMessage({ checkLocked: c.status === 'locked', tier: c.tier, score: c.score })
          : '3 wrong codes: this owner check is locked. Refresh the panel to see the new risk.',
      );
    }
    case 'passed': {
      const saved = await recordCodeOutcome(
        factor,
        { status: 'passed', attempts: result.attempts, clearCode: true },
        now,
      );
      if (!saved) return fail('That code was just used or replaced. Refresh the panel.');
      await writeLedger({
        eventId: `factor.passed:${factor.id}`,
        checkId: check.id,
        issueId: check.issueId,
        eventType: 'factor.passed',
        actorAccountId: callerId,
        data: { factorId: factor.id, type: factor.type },
      });
      // Reconcile verifies the check when the proof meets the tier (D15, D24).
      const after = await reconcileQuietly(check.id, {
        actorAccountId: callerId,
        closeConfirmations: true,
      });
      if (after?.check.status === 'verified') {
        // D82: the reporter or the type may have changed while the owner was answering.
        const life = await proofLife(after.check, await getPolicy());
        if (life && life.block !== null) {
          return {
            ok: true,
            tone: 'warning',
            message: `Code accepted, but the request is still blocked. ${
              life.block === 'unknown'
                ? PROOF_UNKNOWN_TEXT
                : proofBlockNextStep(life.block, life.hours)
            }`,
          };
        }
        return {
          ok: true,
          tone: 'success',
          message:
            'Code accepted. The requester is verified, and the request can now be resolved. Reset only the account below.',
          verifiedAccountId: factor.subjectAccountId ?? undefined,
        };
      }
      const types = passedTypes(after?.factors ?? (await listFactors(check.id)));
      const tier = after?.check.tier ?? check.tier;
      const fresh = freshRootKeys(after?.signals ?? (await listSignals(check.id)));
      return {
        ok: true,
        tone: 'warning',
        message: `Code accepted: the owner check passed. Still not verified: ${describeMissing(tier, types, fresh)}`,
      };
    }
  }
}

// ---------- agent: cancel an owner check nobody is answering (D26) ----------

export async function cancelOwnerCheck(
  issue: { id: string; key: string },
  callerId: string | null,
  rawReason: unknown,
): Promise<ActionResponse> {
  const reason = checkReason(rawReason);
  if (!reason.ok) return fail(reason.message);
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail('There is no check on this request.');
  const refused = await guardVerifier(check, callerId, issue.key, 'cancel_owner_check');
  if (refused) return refused;
  return withReconcile(check, callerId, async () => {
    const factors = await listFactors(check.id);
    const eligible = canCancelOwnerCheck({
      checkStatus: check.status,
      ownerFactorStatuses: factors.filter((f) => f.type === 'owner_check').map((f) => f.status),
    });
    if (!eligible.ok) return fail(eligible.message);
    const factor = activeOwnerFactor(factors);
    if (!factor || !(await finishFactor(factor.id, ACTIVE, 'void', Date.now()))) {
      return fail('The owner check changed in the meantime. Refresh the panel.');
    }
    await writeLedger({
      eventId: `factor.voided:${factor.id}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'owner_check.cancelled',
      actorAccountId: callerId,
      data: { factorId: factor.id, reasonLength: reason.reason.length },
    });
    const unsaved = await noteReason(issue.key, 'The owner check was cancelled', reason.reason);
    return {
      ok: true,
      tone: 'information',
      message: `Owner check cancelled. It still counts as one of the ${MAX_OWNER_CHECKS} owner checks.${unsaved}`,
    };
  });
}

// ---------- agent: withdraw ----------

export async function withdrawCheck(
  issue: { id: string; key: string },
  callerId: string | null,
  rawReason: unknown,
): Promise<ActionResponse> {
  const reason = checkReason(rawReason);
  if (!reason.ok) return fail(reason.message);
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail('There is no check to withdraw.');
  // Finding 20: nobody acts on their own request, withdrawing included (D23).
  const refused = await guardVerifier(check, callerId, issue.key, 'withdraw');
  if (refused) return refused;
  return withReconcile(check, callerId, async () => {
    const now = Date.now();
    if (!(await setCheckStatus(check.id, ['open', 'locked'], 'withdrawn', now))) {
      return fail(`This check is ${check.status} and cannot be withdrawn.`);
    }
    for (const f of await listFactors(check.id)) {
      if (await finishFactor(f.id, ACTIVE, 'void', now)) {
        await writeLedger({
          eventId: `factor.voided:${f.id}`,
          checkId: check.id,
          issueId: check.issueId,
          eventType: 'factor.voided',
          actorAccountId: callerId,
          data: { factorId: f.id, type: f.type, reason: 'The check was withdrawn.' },
        });
      }
    }
    await writeLedger({
      eventId: `check.withdrawn:${check.id}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'check.withdrawn',
      actorAccountId: callerId,
      data: { reasonLength: reason.reason.length },
    });
    const unsaved = await noteReason(issue.key, 'The check was withdrawn', reason.reason);
    return {
      ok: true,
      tone: 'information',
      message: `Check withdrawn. The request can be cancelled, but not resolved.${unsaved}`,
    };
  });
}

// ---------- a confirmation request's reporter changed (D21, D29) ----------

/**
 * Someone pointed a confirmation request at a different account. The factor is voided (so no
 * one sees a code), the change is recorded with who made it, and the original request gets the
 * confirmation_tampered signal (+30), which re-tiers it.
 *
 * The entry is keyed on the factor and the new reporter, not the changelog (1.1.1): one reporter
 * edit can arrive as several changelogs, and two of them can be handled at once. Every write
 * here is conditional or unique, so concurrent runs record each fact once. A change back to the
 * owner is recorded too, and changes nothing else: the void and the signal stay (D29).
 */
export async function onConfirmationReporterChanged(
  confirmationIssueId: string,
  actorAccountId: string | null,
  changelogId: string | null,
  reporterTo: string | null = null,
): Promise<boolean> {
  const factor = await getFactorByConfirmationIssueId(confirmationIssueId);
  if (!factor) return false;
  const check = await getCheck(factor.checkId);
  if (!check) return false;
  const key = reporterKey(reporterTo, changelogId);

  // D29: the request belongs to the owner for an owner check, and to the approver for an approval.
  if (reporterTo !== null && reporterTo === factorRecipient(factor)) {
    await writeLedger({
      eventId: `confirmation.restored:${factor.id}:${key}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'confirmation.restored',
      actorAccountId,
      data: {
        factorId: factor.id,
        type: factor.type,
        confirmationIssueKey: factor.confirmationIssueKey,
        changelogId,
      },
    });
    const recipient = isApprovalType(factor.type) ? 'manager' : 'owner';
    console.log(`Confirmation request pointed back at the ${recipient} check=${check.id}`);
    return true;
  }

  const now = Date.now();
  const voided = await finishFactor(factor.id, ACTIVE, 'void', now);
  await writeLedger({
    eventId: `confirmation.tampered:${factor.id}:${key}`,
    checkId: check.id,
    issueId: check.issueId,
    eventType: 'confirmation.tampered',
    actorAccountId,
    // Only facts every concurrent run agrees on, so whichever run records it, it reads the same.
    data: {
      factorId: factor.id,
      confirmationIssueKey: factor.confirmationIssueKey,
      changelogId,
    },
  });
  if (voided) {
    await writeLedger({
      eventId: `factor.voided:${factor.id}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'factor.voided',
      actorAccountId,
      data: {
        factorId: factor.id,
        type: factor.type,
        reason: 'The reporter of the confirmation request was changed.',
        confirmationIssueKey: factor.confirmationIssueKey,
      },
    });
  }
  const signal = confirmationTamperedSignal();
  const added = await insertSignal(check.id, signal, now);
  const after = await reconcileQuietly(check.id, { actorAccountId, closeConfirmations: true });
  if (added && after) {
    await writeLedger({
      eventId: `check.rescored:${check.id}:${signal.key}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'check.rescored',
      actorAccountId,
      data: {
        score: after.check.score,
        tier: after.check.tier,
        previousTier: check.tier,
        reason: signal.reason,
      },
    });
  }
  console.warn(`Confirmation request reporter changed check=${check.id} voided=${voided}`);
  return true;
}

// ---------- portal: the owner's side ----------

const NOT_YOURS = 'Only the person this check was created for can answer it.';
const NOT_OWNER_CHECK = 'This request is not an owner check.';

/** Owner checks only: an approval's request never reaches the owner flow (step 4, 5.4). */
async function loadForPortal(requestKey: string) {
  const factor = await getFactorByConfirmationKey(requestKey);
  if (!factor || factor.type !== 'owner_check') return null;
  const check = await getCheck(factor.checkId);
  if (!check) return null;
  return { factor, check };
}

export async function getOwnerView(
  requestKey: string,
  viewerId: string | null,
): Promise<OwnerViewResponse> {
  const none: OwnerViewResponse = {
    kind: 'owner',
    view: 'none',
    action: null,
    requestKey: null,
    codeExpiresAtMs: null,
    codesLeft: 0,
    actions: { canConfirm: false, canDeny: false, canGetNewCode: false },
    override: null,
  };
  const first = await loadForPortal(requestKey);
  if (!first) return none;
  // Apply expiry and any repair before showing the owner anything (D25, D26).
  const reconciled = await reconcileQuietly(first.check.id);
  const loaded = reconciled
    ? {
        check: reconciled.check,
        factor: reconciled.factors.find((f) => f.id === first.factor.id) ?? first.factor,
      }
    : first;
  const { factor, check } = loaded;
  const view = portalView({
    viewerAccountId: viewerId,
    subjectAccountId: factor.subjectAccountId,
    factorStatus: factor.status,
    checkStatus: check.status,
    codeExpiresAtMs: factor.codeExpiresAtMs,
    codesIssued: factor.codesIssued,
    nowMs: Date.now(),
    expiresAtMs: factor.expiresAtMs,
  });
  const isSubject = view !== 'waiting' && view !== 'closed';
  const override =
    viewerId !== null && viewerId === factor.subjectAccountId
      ? await overrideOnCheck(check.id)
      : null;
  return {
    kind: 'owner',
    view,
    action: isSubject ? CATEGORY_ACTIONS[check.category] : null,
    requestKey: isSubject ? check.issueKey : null,
    codeExpiresAtMs: isSubject ? factor.codeExpiresAtMs : null,
    codesLeft: isSubject ? Math.max(0, MAX_CODES_PER_FACTOR - factor.codesIssued) : 0,
    actions: portalActions(
      view,
      factor.codesIssued,
      ownerMayStillDeny({
        viewerAccountId: viewerId,
        subjectAccountId: factor.subjectAccountId,
        checkStatus: check.status,
        overrideAsked: override !== null,
      }),
    ),
    override,
  };
}

async function loadSubjectAction(requestKey: string, viewerId: string | null) {
  const factor = await getFactorByConfirmationKey(requestKey);
  if (factor && factor.type !== 'owner_check') {
    console.warn(`Owner action refused on a ${factor.type} factor=${factor.id}`);
    return { ok: false as const, error: NOT_OWNER_CHECK };
  }
  const check = factor ? await getCheck(factor.checkId) : null;
  if (!factor || !check)
    return { ok: false as const, error: 'This request is not an active Countersign check.' };
  const loaded = { factor, check };
  if (!viewerId || viewerId !== loaded.factor.subjectAccountId)
    return { ok: false as const, error: NOT_YOURS };
  const view = portalView({
    viewerAccountId: viewerId,
    subjectAccountId: loaded.factor.subjectAccountId,
    factorStatus: loaded.factor.status,
    checkStatus: loaded.check.status,
    codeExpiresAtMs: loaded.factor.codeExpiresAtMs,
    codesIssued: loaded.factor.codesIssued,
    nowMs: Date.now(),
    expiresAtMs: loaded.factor.expiresAtMs,
  });
  const late = ownerMayStillDeny({
    viewerAccountId: viewerId,
    subjectAccountId: loaded.factor.subjectAccountId,
    checkStatus: loaded.check.status,
    overrideAsked: (await overrideOnCheck(loaded.check.id)) !== null,
  });
  return {
    ok: true as const,
    ...loaded,
    late,
    actions: portalActions(view, loaded.factor.codesIssued, late),
  };
}

function newCode(
  check: Check,
  factor: Factor,
): { code: string; hash: string; expiresAtMs: number } {
  const installKey = getInstallKey();
  // The caller already checked that the viewer is the subject, so an erased subject (D72) can't
  // reach here; refuse anyway rather than bind a code to nobody.
  if (!factor.subjectAccountId) throw new Error('Owner check has no subject');
  const code = generateCode(randomInt);
  const hash = hashCode(
    installKey,
    { checkId: check.id, factorId: factor.id, subjectAccountId: factor.subjectAccountId },
    code,
  );
  return { code, hash, expiresAtMs: Date.now() + CODE_TTL_MS };
}

const SETUP_ERROR = "Countersign isn't fully set up. Tell the help desk.";
const ERASED_SUBJECT_MESSAGE =
  "This owner check's requester account was closed, so its code can't be checked.";

export async function confirmAsOwner(
  requestKey: string,
  viewerId: string | null,
): Promise<CodeResponse> {
  const loaded = await loadSubjectAction(requestKey, viewerId);
  if (!loaded.ok) return { error: loaded.error };
  if (!loaded.actions.canConfirm)
    return { error: 'This check can no longer be confirmed. Reload the page.' };
  const { check, factor } = loaded;
  let fresh: ReturnType<typeof newCode>;
  try {
    fresh = newCode(check, factor);
  } catch (error) {
    if (error instanceof MissingCodeKeyError) return { error: SETUP_ERROR };
    throw error;
  }
  const policy = await getPolicy();
  const deadline = codeIssuedDeadline(fresh.expiresAtMs, 1, responseWindowMs(policy));
  if (!(await issueFirstCode(factor.id, fresh.hash, fresh.expiresAtMs, deadline, Date.now()))) {
    return { error: 'This check has expired or was already answered. Reload the page.' };
  }
  await writeLedger({
    eventId: `owner.confirmed:${factor.id}`,
    checkId: check.id,
    issueId: check.issueId,
    eventType: 'owner.confirmed',
    actorAccountId: viewerId,
    data: { factorId: factor.id, confirmationIssueKey: requestKey },
  });
  return { code: fresh.code, expiresAtMs: fresh.expiresAtMs };
}

export async function newCodeAsOwner(
  requestKey: string,
  viewerId: string | null,
): Promise<CodeResponse> {
  const loaded = await loadSubjectAction(requestKey, viewerId);
  if (!loaded.ok) return { error: loaded.error };
  if (!loaded.actions.canGetNewCode)
    return { error: 'No more codes can be issued for this check.' };
  const { check, factor } = loaded;
  let fresh: ReturnType<typeof newCode>;
  try {
    fresh = newCode(check, factor);
  } catch (error) {
    if (error instanceof MissingCodeKeyError) return { error: SETUP_ERROR };
    throw error;
  }
  const policy = await getPolicy();
  const number = factor.codesIssued + 1;
  const deadline = codeIssuedDeadline(fresh.expiresAtMs, number, responseWindowMs(policy));
  const ok = await reissueCode(
    factor.id,
    fresh.hash,
    fresh.expiresAtMs,
    factor.codesIssued,
    MAX_CODES_PER_FACTOR,
    deadline,
    Date.now(),
  );
  if (!ok)
    return { error: 'The code changed or the check expired in the meantime. Reload the page.' };
  await writeLedger({
    eventId: `code.reissued:${factor.id}:${number}`,
    checkId: check.id,
    issueId: check.issueId,
    eventType: 'code.reissued',
    actorAccountId: viewerId,
    data: { factorId: factor.id, codeNumber: number },
  });
  return { code: fresh.code, expiresAtMs: fresh.expiresAtMs };
}

/**
 * "This wasn't me" (finding 3). The check is denied first, with its tier and floor, in one
 * conditional statement; then the factor; then the ledger. A failure after the first write
 * leaves the check denied, which is the safe half, and reconcile finishes the rest.
 */
export async function denyAsOwner(
  requestKey: string,
  viewerId: string | null,
): Promise<ActionResponse> {
  const loaded = await loadSubjectAction(requestKey, viewerId);
  if (!loaded.ok) return { error: loaded.error };
  if (!loaded.actions.canDeny)
    return { error: 'This check can no longer be answered. Reload the page.' };
  const { check, factor, late } = loaded;
  const now = Date.now();
  try {
    const score = Math.max(totalScore(await listSignals(check.id)), check.score);
    if (!(await denyCheck(check.id, score, now, late))) {
      return { error: 'This check was already answered. Reload the page.' };
    }
    await finishFactor(factor.id, late ? LATE_DENY_FROM : ACTIVE, 'denied', now);
    await writeLedger({
      eventId: `check.denied:${check.id}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'owner.denied',
      actorAccountId: viewerId,
      data: { factorId: factor.id, previousTier: check.tier, tier: 'critical' },
    });
    console.warn(`Owner denied check=${check.id}`);
    await enqueueImpersonation(check.id);
    if (late) await tellSecurityOwnerDenied(check, now);
    return { ok: true, tone: 'success', message: "Thanks, we've stopped this request." };
  } finally {
    await reconcileQuietly(check.id, { actorAccountId: viewerId, closeConfirmations: true });
  }
}
