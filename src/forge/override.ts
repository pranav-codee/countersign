// The two-person override: asking, deciding, using and repairing it (D86 to D91). The rules are in
// core/override.ts and the races in sql/overrides.ts. Forge SQL has no transactions, so each step is
// written before the next and the gate opens last: a crash anywhere leaves it shut, and no
// background job ever finishes an approval.
import { randomUUID } from 'crypto';
import {
  APPROVAL_WINDOW_MS,
  approvedEntry,
  askedCommentText,
  askedEntry,
  ASK_FAILED_COMMENT,
  ASK_WINDOW_MS,
  canApproveOverride,
  canAskOverride,
  checkOverrideReason,
  currentStatus,
  DENIED_LOOKBACK_MS,
  endedOverrideText,
  expectedOverrideEntries,
  HISTORY_LOOKBACK_MS,
  isLiveOverride,
  isSamePerson,
  isSeparationRefusal,
  MAX_OVERRIDES,
  noticesDue,
  OVERRIDE_TEXT,
  overrideData,
  overrideIds,
  overrideLabel,
  overrideRef,
  overrideRefusalText,
  overrideSecurityDescription,
  overrideSecuritySummary,
  ownerAskedAtMs,
  ownerAskedText,
  ownerNoticeKey,
  ownerUsedText,
  SECURITY_COUNT_MS,
  securityUpdateText,
  tookPart,
  usedEntry,
  type Override,
  type OverrideFacts,
  type OverrideNotice,
  type OverrideRefusal,
} from '../core/override';
import { transitionTarget } from '../core/bypass';
import type { Policy } from '../core/policy';
import { ASK_OVERRIDE_ACTION } from '../core/verifier';
import { fail, guardVerifier, httpStatusOf } from './actions';
import type {
  ActionResponse,
  OverrideDecisionPayload,
  OverridePanelView,
  OverrideReviewResponse,
} from './contracts';
import { rethrowIfConsentNeeded } from './context';
import {
  addInternalComment,
  addPublicComment,
  commentOnSecurityIssue,
  getIssueFacts,
  isJiraAdmin,
} from './jira';
import { onePersonMayPlayAll } from './kvs/demo';
import { getOverrideReason, putOverrideReason } from './kvs/override';
import { getPolicy } from './kvs/store';
import { forgetReason, settleOverrides, writeOverrideEntry } from './overrideEnd';
import type { GateEvent } from './queues';
import { ensureSecurityRequest } from './securityRequest';
import { describeError, isDuplicateKey, isMissingTable } from './sql/db';
import { getDirectoryEntry } from './sql/directory';
import { ledgerEventExists } from './sql/ledger';
import {
  beginApproval,
  countOverridesSince,
  deniedSince,
  endOverride,
  failAsk,
  finishApproval,
  finishAsk,
  getOverride,
  insertOverride,
  listOverrides,
  listOverridesToSweep,
  markNoticeSent,
  markOverrideUsed,
  refuseOverride,
  setOverrideSecurityKey,
  subjectHistory,
} from './sql/overrides';
import { getCheck, getCheckByIssue, listFactors, readChangeMarks } from './sql/records';
import type { Check, Factor } from './sql/records';

type Issue = { id: string; key: string };

const NO_CHECK = 'There is no Countersign check on this request to override.';
const UNREADABLE =
  "Countersign couldn't read everything it must check first, so nothing was done. Try again.";

// ---------- the facts ----------

/**
 * Everything the rules look at, read now. Any failed read throws, and the caller refuses: an
 * override that couldn't be checked is not allowed (fail closed).
 */
async function readFacts(check: Check, policy: Policy, factors: readonly Factor[]) {
  const nowMs = Date.now();
  const subject = check.subjectAccountId;
  const [entry, marks, denied, onePerson] = await Promise.all([
    subject ? getDirectoryEntry(subject) : Promise.resolve(null),
    readChangeMarks(check.id),
    subject ? deniedSince(subject, nowMs - DENIED_LOOKBACK_MS) : Promise.resolve(false),
    onePersonMayPlayAll(check),
  ]);
  const facts: OverrideFacts = {
    enabled: policy.overrides.enabled,
    hasSecurityProject: policy.securityDestination !== null,
    hasConfirmationType: policy.confirmation !== null,
    checkStatus: check.status,
    category: check.category,
    hasDeniedFactor: factors.some((f) => f.status === 'denied'),
    requestChanged: marks.reporterAtMs !== null || marks.typeAtMs !== null,
    subjectAccountId: subject,
    requestTypeId: check.requestTypeId,
    deniedRecently: denied,
    ownerAskedAtMs: ownerAskedAtMs(factors),
    managerAccountId: entry?.managerAccountId ?? null,
    onePerson,
    nowMs,
  };
  return facts;
}

/** Each refusal about who someone is gets its own entry, as D23's and D34's do. */
async function ledgerRefusal(
  check: Check,
  callerId: string | null,
  what: 'ask' | 'decide',
  reason: OverrideRefusal,
): Promise<void> {
  if (!isSeparationRefusal(reason)) return;
  await writeOverrideEntry({ checkId: check.id }, check.issueId, {
    eventId: overrideIds.notAllowed(check.id, what, Date.now()),
    eventType: 'override.not_allowed',
    actorAccountId: callerId,
    data: { action: what, reason, ...(check.demo ? { demo: true } : {}) },
  });
  console.warn(`Override ${what} refused check=${check.id} reason=${reason}`);
}

// ---------- asking (questions 1, 4, 6 and 7) ----------

export async function askOverride(
  issue: Issue,
  callerId: string | null,
  rawReason: unknown,
): Promise<ActionResponse> {
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail(NO_CHECK);
  const policy = await getPolicy();
  if (!policy.overrides.enabled) return fail(overrideRefusalText('off'));
  const refused = await guardVerifier(check, callerId, issue.key, ASK_OVERRIDE_ACTION);
  if (refused) return refused;
  const reason = checkOverrideReason(rawReason);
  if (!reason.ok) return fail(reason.message);

  const factors = await listFactors(check.id);
  const existing = await settleOverrides(check, await listOverrides(check.id));
  let facts: OverrideFacts;
  try {
    facts = await readFacts(check, policy, factors);
  } catch (error) {
    console.warn(`Override ask: facts unreadable check=${check.id}: ${describeError(error)}`);
    return fail(UNREADABLE);
  }
  const verdict = canAskOverride({ ...facts, askerId: callerId, existing });
  if (!verdict.ok) {
    await ledgerRefusal(check, callerId, 'ask', verdict.reason);
    return fail(verdict.message);
  }
  const { securityDestination } = policy;
  // canAskOverride has refused all three already; this is for the types.
  if (!check.subjectAccountId || !check.requestTypeId || !callerId || !securityDestination) {
    return fail(UNREADABLE);
  }

  const id = randomUUID();
  try {
    await insertOverride({
      id,
      checkId: check.id,
      slot: verdict.slot,
      subjectAccountId: check.subjectAccountId,
      requestTypeId: check.requestTypeId,
      tier: check.tier,
      askedByAccountId: callerId,
      demo: check.demo,
      reasonLength: reason.reason.length,
      nowMs: Date.now(),
    });
  } catch (error) {
    if (isDuplicateKey(error)) return fail(OVERRIDE_TEXT.raced);
    throw error;
  }

  // From here an ask that can't be finished is undone, and its place is free again. Nothing can be
  // approved before finishAsk.
  try {
    await putOverrideReason(id, reason.reason);
    await addInternalComment(issue.key, askedCommentText(reason.reason, check.demo));
  } catch (error) {
    await giveUpAsk(check, id, callerId, 'comment', error);
    return fail(
      "Countersign couldn't add your reason to the request as an internal comment, so the override wasn't asked for. Try again.",
    );
  }
  let securityKey: string;
  try {
    const request = await ensureSecurityRequest({
      ref: overrideRef(id),
      label: overrideLabel(id),
      destination: securityDestination,
      summary: overrideSecuritySummary(issue.key, check.demo),
      description: overrideSecurityDescription({
        issueKey: issue.key,
        category: check.category,
        tier: check.tier,
        score: check.score,
        atMs: Date.now(),
        recent: await recentOverrides(check.demo),
        demo: check.demo,
      }),
    });
    securityKey = request.key;
    await setOverrideSecurityKey(id, securityKey);
  } catch (error) {
    await giveUpAsk(check, id, callerId, 'security', error);
    try {
      await addInternalComment(issue.key, ASK_FAILED_COMMENT);
    } catch (commentError) {
      console.warn(
        `Override: no follow-up comment check=${check.id}: ${describeError(commentError)}`,
      );
    }
    return fail(
      "Countersign couldn't tell security, so the override wasn't asked for. Try again, or ask your Jira admin to check the security project.",
    );
  }

  const asking = await getOverride(id);
  if (!asking) throw new Error('The override was not found after it was written');
  await writeOverrideEntry(asking, check.issueId, askedEntry(asking));
  const now = Date.now();
  if (!(await finishAsk(id, now + ASK_WINDOW_MS, now))) {
    await settleAfterChange(check);
    return fail(OVERRIDE_TEXT.changedMeanwhile);
  }
  console.log(`Override asked check=${check.id} override=${id} security=${securityKey}`);
  await deliverQuietly(id, check, factors);
  return {
    ok: true,
    tone: 'information',
    message: `Override asked for. Security was told in ${securityKey}. ${OVERRIDE_TEXT.waiting}`,
  };
}

/** Overrides asked for in the last 7 days, demo and live apart. Never stops the ask. */
async function recentOverrides(demo: boolean): Promise<number | null> {
  try {
    return await countOverridesSince(Date.now() - SECURITY_COUNT_MS, demo);
  } catch (error) {
    console.warn(`Override count unreadable: ${describeError(error)}`);
    return null;
  }
}

async function giveUpAsk(
  check: Check,
  id: string,
  callerId: string,
  step: 'comment' | 'security',
  error: unknown,
): Promise<void> {
  console.warn(`Override ask failed check=${check.id} step=${step}: ${describeError(error)}`);
  if (!(await failAsk(id, Date.now()))) return;
  await writeOverrideEntry({ checkId: check.id }, check.issueId, {
    eventId: overrideIds.failed(id),
    eventType: 'override.failed',
    actorAccountId: callerId,
    data: {
      overrideId: id,
      ...(check.demo ? { demo: true } : {}),
      step,
      status: httpStatusOf(error),
    },
  });
  await forgetReason(id);
}

/** The check moved while we worked: end whatever no longer fits it. */
async function settleAfterChange(check: Check): Promise<void> {
  const fresh = (await getCheck(check.id)) ?? check;
  await settleOverrides(fresh, await listOverrides(check.id));
}

// ---------- deciding (questions 1, 2 and 8) ----------

/** Null when the person clicking is a Jira admin; otherwise the refusal, recorded. */
async function refuseNonAdmin(
  check: Check,
  callerId: string | null,
): Promise<ActionResponse | null> {
  if (!callerId) return fail(overrideRefusalText('no_account'));
  if (await isJiraAdmin()) return null;
  await ledgerRefusal(check, callerId, 'decide', 'not_admin');
  return fail(overrideRefusalText('not_admin'));
}

/** The override the panel names, only if it belongs to this request's check. */
async function overrideOf(check: Check, rawId: unknown): Promise<Override | null> {
  if (typeof rawId !== 'string' || rawId.length === 0) return null;
  const o = await getOverride(rawId);
  return o && o.checkId === check.id ? o : null;
}

const approvedAnswer = (o: Pick<Override, 'endsAtMs'>): ActionResponse => {
  const minutes = Math.max(1, Math.round(((o.endsAtMs ?? 0) - Date.now()) / 60_000));
  return {
    ok: true,
    tone: 'warning',
    message: `Override approved for ${minutes} minutes. ${OVERRIDE_TEXT.onlyAsker}`,
  };
};

export async function approveOverride(
  issue: Issue,
  callerId: string | null,
  payload: OverrideDecisionPayload | undefined,
): Promise<ActionResponse> {
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail(NO_CHECK);
  const refused = await refuseNonAdmin(check, callerId);
  if (refused) return refused;
  if (!callerId) return fail(overrideRefusalText('no_account'));
  if (payload?.needConfirmed !== true || payload.knowsUnverified !== true) {
    return fail(OVERRIDE_TEXT.ticksMissing);
  }
  const o = await overrideOf(check, payload.overrideId);
  if (!o) return fail(OVERRIDE_TEXT.decided);
  const status = currentStatus(o, Date.now());
  // A second click by the same admin, or a first click whose answer got lost.
  if (status === 'approved' && o.decidedByAccountId === callerId) return approvedAnswer(o);
  if (status !== 'asked' && status !== 'approving') return fail(OVERRIDE_TEXT.decided);

  const policy = await getPolicy();
  const factors = await listFactors(check.id);
  let verdict: ReturnType<typeof canApproveOverride>;
  try {
    verdict = canApproveOverride(await approverFacts(check, policy, factors, o, issue, callerId));
  } catch (error) {
    console.warn(`Override approval: facts unreadable check=${check.id}: ${describeError(error)}`);
    return fail(UNREADABLE);
  }
  if (!verdict.ok) {
    await ledgerRefusal(check, callerId, 'decide', verdict.reason);
    return fail(verdict.message);
  }

  if (!(await beginApproval(o.id, callerId, check.tier, Date.now()))) {
    return afterLostApproval(check, o.id, callerId);
  }
  const claimed = await getOverride(o.id);
  if (!claimed) throw new Error('The override was not found after it was claimed');
  await writeOverrideEntry(claimed, check.issueId, approvedEntry(claimed));
  // The gate opens here, and only here.
  const now = Date.now();
  const endsAtMs = now + APPROVAL_WINDOW_MS;
  if (!(await finishApproval(o.id, callerId, check.tier, endsAtMs, now))) {
    return afterLostApproval(check, o.id, callerId);
  }
  console.log(`Override approved check=${check.id} override=${o.id}`);
  await forgetReason(o.id);
  await deliverQuietly(o.id, check, factors);
  return approvedAnswer({ endsAtMs });
}

async function approverFacts(
  check: Check,
  policy: Policy,
  factors: readonly Factor[],
  o: Override,
  issue: Issue,
  approverId: string,
) {
  const [facts, people] = await Promise.all([
    readFacts(check, policy, factors),
    getIssueFacts(issue.key),
  ]);
  // Every request has a creator; an answer without one is an answer we can't judge by.
  if (people.creatorId === null) throw new Error('The request has no readable creator');
  return {
    ...facts,
    askerId: o.askedByAccountId,
    approverId,
    approverIsAdmin: true,
    creatorId: people.creatorId,
    reporterId: people.reporterId,
    tookPart: tookPart(factors),
  };
}

/** One of the approval's two UPDATEs changed no row: say what happened, and end a stale one. */
async function afterLostApproval(
  check: Check,
  id: string,
  callerId: string,
): Promise<ActionResponse> {
  const now = await getOverride(id);
  if (now?.status === 'approved' && now.decidedByAccountId === callerId) return approvedAnswer(now);
  if (now?.status === 'approved') return fail(OVERRIDE_TEXT.decided);
  if (now && now.status === 'approving' && now.decidedByAccountId !== callerId) {
    return fail(OVERRIDE_TEXT.decided);
  }
  await settleAfterChange(check);
  return fail(OVERRIDE_TEXT.changedMeanwhile);
}

export async function refuseOverrideAsk(
  issue: Issue,
  callerId: string | null,
  overrideId: unknown,
): Promise<ActionResponse> {
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail(NO_CHECK);
  const refused = await refuseNonAdmin(check, callerId);
  if (refused) return refused;
  const o = await overrideOf(check, overrideId);
  if (!o || !callerId || !(await refuseOverride(o.id, callerId, Date.now()))) {
    return fail(OVERRIDE_TEXT.decided);
  }
  const decided = (await getOverride(o.id)) ?? o;
  await writeOverrideEntry(decided, check.issueId, {
    eventId: overrideIds.refused(o.id),
    eventType: 'override.refused',
    actorAccountId: callerId,
    data: overrideData(decided),
  });
  await forgetReason(o.id);
  await deliverQuietly(o.id, check, await listFactors(check.id));
  return { ok: true, tone: 'information', message: OVERRIDE_TEXT.refusedDone };
}

/** The asker, or any Jira admin, at any time before it is used. It only ever shuts the gate. */
export async function withdrawOverride(
  issue: Issue,
  callerId: string | null,
  overrideId: unknown,
): Promise<ActionResponse> {
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail(NO_CHECK);
  if (!callerId) return fail(overrideRefusalText('no_account'));
  const o = await overrideOf(check, overrideId);
  if (!o) return fail(OVERRIDE_TEXT.decided);
  if (callerId !== o.askedByAccountId && !(await isJiraAdmin())) {
    return fail(OVERRIDE_TEXT.notWithdrawable);
  }
  if (!(await endOverride(o.id, 'withdrawn', Date.now()))) return fail(OVERRIDE_TEXT.decided);
  await writeOverrideEntry(o, check.issueId, {
    eventId: overrideIds.withdrawn(o.id),
    eventType: 'override.withdrawn',
    actorAccountId: callerId,
    data: { ...overrideData(o), was: o.status },
  });
  await forgetReason(o.id);
  return { ok: true, tone: 'information', message: OVERRIDE_TEXT.withdrawn };
}

// ---------- the notices (question 7) ----------

/**
 * Sends whatever this override still owes the account owner and security, and records each one.
 * Throws the first failure after trying them all; the sweep tries again.
 */
async function deliverNotices(
  o: Override,
  check: Pick<Check, 'issueKey' | 'category'>,
  factors: readonly Factor[],
): Promise<void> {
  let failure: unknown = null;
  for (const notice of noticesDue(o)) {
    try {
      if (await sendNotice(notice, o, check, factors)) {
        await markNoticeSent(o.id, notice, Date.now());
      }
    } catch (error) {
      failure ??= error;
      console.warn(`Override notice=${notice} failed override=${o.id}: ${describeError(error)}`);
    }
  }
  if (failure !== null) throw failure instanceof Error ? failure : new Error('Notice failed');
}

async function sendNotice(
  notice: OverrideNotice,
  o: Override,
  check: Pick<Check, 'issueKey' | 'category'>,
  factors: readonly Factor[],
): Promise<boolean> {
  if (notice === 'owner_asked' || notice === 'owner_used') {
    const key = ownerNoticeKey(factors);
    if (!key) return false;
    const text = notice === 'owner_asked' ? ownerAskedText : ownerUsedText;
    await addPublicComment(key, text(check.issueKey, check.category));
    return true;
  }
  if (!o.securityKey) return false;
  const update =
    notice === 'security_used'
      ? ({ kind: 'used', usedAtMs: o.usedAtMs ?? Date.now() } as const)
      : o.endsAtMs !== null
        ? ({ kind: 'approved', endsAtMs: o.endsAtMs } as const)
        : ({ kind: 'refused' } as const);
  await commentOnSecurityIssue(o.securityKey, securityUpdateText(update, check.issueKey));
  return true;
}

/** After a click: the decision stands whatever happens to its notices. */
async function deliverQuietly(id: string, check: Check, factors: readonly Factor[]): Promise<void> {
  try {
    const o = await getOverride(id);
    if (o) await deliverNotices(o, check, factors);
  } catch {
    // Logged where it failed; the sweep sends it again.
  }
}

// ---------- using it (questions 4a, 7 and 8) ----------

/**
 * The gate let a request through on an override. Runs from the gate's own event, so every step may
 * run twice. The first event spends it; a second one, from the seconds before this ran, is
 * recorded on its own and security is told at once.
 */
export async function recordOverrideUse(e: GateEvent): Promise<void> {
  if (e.decision !== 'passed' || e.reason !== 'override' || !e.overrideId) return;
  const atMs = e.atMs ?? Date.now();
  const toStatusId = transitionTarget(e.transition);
  await markOverrideUsed(e.overrideId, { eventId: e.eventId, atMs, toStatusId }, Date.now());
  const o = await getOverride(e.overrideId);
  if (!o) {
    // Its check was removed with the demo data in the meantime. gate.passed still says what passed.
    console.warn(`Override used but no longer stored override=${e.overrideId}`);
    return;
  }
  if (o.usedEventId !== e.eventId) {
    await writeOverrideEntry(o, e.issueId, {
      eventId: overrideIds.reused(o.id, e.eventId),
      eventType: 'override.reused',
      actorAccountId: e.actorAccountId,
      data: { ...overrideData(o), usedAtMs: atMs, toStatusId, gateEventId: e.eventId },
    });
    console.warn(`Override used twice check=${o.checkId} override=${o.id}`);
    // Thrown on failure, so the event is retried until security has heard.
    if (o.securityKey) {
      await commentOnSecurityIssue(
        o.securityKey,
        securityUpdateText({ kind: 'reused', atMs }, e.issueKey),
      );
    }
    return;
  }
  await writeOverrideEntry(o, e.issueId, usedEntry(o));
  console.warn(`Override used check=${o.checkId} override=${o.id}`);
  const check = await getCheck(o.checkId);
  if (!check) return;
  try {
    await deliverNotices(o, check, await listFactors(check.id));
  } catch {
    // Logged where it failed; the sweep sends it again.
  }
}

/** "This wasn't me" after the override was used: security hears where it heard about the use. */
export async function tellSecurityOwnerDenied(
  check: Pick<Check, 'id' | 'issueKey'>,
  atMs: number,
): Promise<void> {
  try {
    for (const o of await listOverrides(check.id)) {
      if (o.usedAtMs === null || !o.securityKey) continue;
      await commentOnSecurityIssue(
        o.securityKey,
        securityUpdateText({ kind: 'owner_denied', atMs }, check.issueKey),
      );
    }
  } catch (error) {
    // The impersonation response tells security too, in its own request (D56).
    if (isMissingTable(error)) return;
    console.warn(`Override: owner's denial not added check=${check.id}: ${describeError(error)}`);
  }
}

// ---------- the sweep's part (D83) ----------

const SWEEP_DAYS_MS = 3 * 24 * 60 * 60_000;
const SWEEP_LIMIT = 200;
/** Younger than this, the click or the queue may still be writing its own entries and notices. */
const SETTLE_MS = 2 * 60_000;

/**
 * Ends overrides whose time is up, writes entries a crash lost and sends notices again. It never
 * approves one: the gate can only be opened by a Jira admin's click.
 */
export async function sweepOverrides(overBudget: () => boolean): Promise<number> {
  let rows: Override[];
  try {
    rows = await listOverridesToSweep(Date.now() - SWEEP_DAYS_MS, SWEEP_LIMIT);
  } catch (error) {
    // Before v012 has run there are none.
    if (isMissingTable(error)) return 0;
    throw error;
  }
  let handled = 0;
  for (const row of rows) {
    if (overBudget()) break;
    try {
      const check = await getCheck(row.checkId);
      if (!check) continue;
      await settleOverrides(check, [row]);
      const o = await getOverride(row.id);
      if (!o) continue;
      const lastStep = Math.max(o.askedAtMs, o.decidedAtMs ?? 0, o.usedAtMs ?? 0);
      if (Date.now() - lastStep < SETTLE_MS) continue;
      await repairEntries(o, check.issueId);
      if (noticesDue(o).length > 0) await deliverNotices(o, check, await listFactors(check.id));
      handled += 1;
    } catch (error) {
      console.warn(`Sweep could not finish override=${row.id}: ${describeError(error)}`);
    }
  }
  return handled;
}

async function repairEntries(o: Override, issueId: string): Promise<void> {
  for (const entry of expectedOverrideEntries(o)) {
    if (await ledgerEventExists(entry.eventId)) continue;
    await writeOverrideEntry(o, issueId, { ...entry, data: { ...entry.data, repaired: true } });
  }
}

// ---------- the panel (question 3) ----------

const NOT_SHOWN: OverridePanelView = {
  show: false,
  current: null,
  used: null,
  ask: { allowed: false, reason: null },
  ended: null,
  count: 0,
  max: MAX_OVERRIDES,
  onePerson: false,
};

/**
 * The Override section. Like the other sections, the rules are worked out here only to explain a
 * disabled button; the server checks them again on every click. It never says who is an admin.
 */
export async function overridePanel(
  check: Check,
  policy: Policy,
  factors: readonly Factor[],
  viewerId: string | null,
): Promise<OverridePanelView> {
  let rows: Override[];
  try {
    rows = await settleOverrides(check, await listOverrides(check.id));
  } catch (error) {
    // Before v012 has run nothing can be asked for.
    if (isMissingTable(error)) return NOT_SHOWN;
    throw error;
  }
  const now = Date.now();
  const counted = rows.filter((o) => o.slot !== null);
  const live = rows.filter((o) => isLiveOverride(currentStatus(o, now))).at(-1);
  const used = rows.filter((o) => o.usedAtMs !== null).at(-1);
  const last = rows.at(-1);
  if (!policy.overrides.enabled && counted.length === 0) return NOT_SHOWN;

  let ask: OverridePanelView['ask'] = { allowed: false, reason: null };
  let onePerson = false;
  if (check.status === 'open' && policy.overrides.enabled && !live) {
    const facts = await readFacts(check, policy, factors);
    onePerson = facts.onePerson;
    const verdict = canAskOverride({ ...facts, askerId: viewerId, existing: rows });
    ask = verdict.ok
      ? { allowed: true, reason: null }
      : { allowed: false, reason: verdict.message };
  }
  return {
    show: true,
    current: live
      ? {
          id: live.id,
          state: currentStatus(live, now) as 'asking' | 'asked' | 'approving' | 'approved',
          askedByAccountId: live.askedByAccountId,
          askedAtMs: live.askedAtMs,
          decidedByAccountId: live.decidedByAccountId,
          endsAtMs: live.status === 'approved' ? live.endsAtMs : live.askEndsAtMs,
          samePerson: isSamePerson(live),
          viewerIsAsker: viewerId !== null && viewerId === live.askedByAccountId,
        }
      : null,
    used: used?.usedAtMs != null ? { atMs: used.usedAtMs, samePerson: isSamePerson(used) } : null,
    ask,
    ended: last && !live ? endedOverrideText(last.status) : null,
    count: counted.length,
    max: MAX_OVERRIDES,
    onePerson,
  };
}

const HISTORY_LIMIT = 10;

/**
 * What a Jira admin reads before deciding. Loaded on its own, so the panel's polling never asks
 * Jira who is an admin, and a person who isn't one gets nothing but that answer.
 */
export async function overrideReview(
  issue: Issue,
  viewerId: string | null,
): Promise<OverrideReviewResponse> {
  const check = await getCheckByIssue(issue.id);
  if (!check) return { kind: 'none' };
  const rows = await listOverrides(check.id);
  const now = Date.now();
  const o = rows.find((r) => ['asked', 'approving'].includes(currentStatus(r, now)));
  if (!o) return { kind: 'none' };
  if (!viewerId || !(await isJiraAdmin())) return { kind: 'not_admin' };

  const [policy, factors] = await Promise.all([getPolicy(), listFactors(check.id)]);
  const subject = check.subjectAccountId;
  const [facts, reason, history] = await Promise.all([
    quietly('facts', () => approverFacts(check, policy, factors, o, issue, viewerId)),
    quietly('reason', () => getOverrideReason(o.id)),
    quietly('history', () =>
      subject
        ? subjectHistory(subject, check.id, now - HISTORY_LOOKBACK_MS, HISTORY_LIMIT)
        : Promise.resolve([]),
    ),
  ]);
  const verdict = facts ? canApproveOverride(facts) : null;
  return {
    kind: 'review',
    overrideId: o.id,
    canApprove:
      verdict === null
        ? { allowed: false, reason: UNREADABLE }
        : verdict.ok
          ? { allowed: true, reason: null }
          : { allowed: false, reason: verdict.message },
    canRefuse: o.status === 'asked',
    reason,
    ownerCheckAtMs: facts?.ownerAskedAtMs ?? null,
    ownerToldAtMs: o.ownerAskedAtMs,
    managerMissing: facts !== null && facts.managerAccountId === null,
    history,
    onePerson: facts?.onePerson === true,
  };
}

async function quietly<T>(what: string, run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (error) {
    rethrowIfConsentNeeded(error);
    console.warn(`Override review: ${what} unreadable: ${describeError(error)}`);
    return null;
  }
}
