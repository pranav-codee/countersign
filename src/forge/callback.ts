// The callback to the number on file (step 5; docs/STEP5-PLAN.md). The agent reveals the number
// (decrypted for this agent only; every reveal is ledgered with the agent and the check, never a
// digit), calls it, and records what happened. The rules are in core/callback.ts; this file
// reads the rows, checks them on the server and writes the factor and its ledger entry.
// Nothing here logs a number, a mask or a name: log lines carry check and factor ids only.
import { randomUUID } from 'crypto';
import {
  callbackRefusalMessage,
  canRecordCallback,
  canRevealCallback,
  isCallbackOutcome,
  isLedgeredRefusal,
  MAX_CALLBACKS,
  recordedText,
  ATTESTED,
  CALLBACK_INSTRUCTION,
  type CallbackFacts,
  type CallbackOutcome,
  type CallbackRefusal,
} from '../core/callback';
import { numberTag } from '../core/callbackTag';
import { effectiveTimes } from '../core/directory';
import { UPGRADE_PENDING_ACTION_TEXT } from '../core/panelView';
import { decryptPhone } from '../core/phone';
import { callbackReusedSignal, phoneChangeSignal, totalScore } from '../core/risk';
import { CALLBACK_TYPE, type FactorStatus } from '../core/types';
import { fail, guardVerifier, raiseAndLedger, withReconcile } from './actions';
import type { ActionResponse } from './contracts';
import { enqueueImpersonation } from './impersonation';
import { getReveal, setReveal } from './kvs/callback';
import { onePersonMayPlayAll } from './kvs/demo';
import { isMigrationPending } from './schema';
import { getPhoneKeys, MISSING_KEY_MESSAGE, MissingCodeKeyError, type PhoneKeys } from './secrets';
import { isDuplicateKey } from './sql/db';
import {
  getDirectoryEntry,
  getDirectoryTimes,
  getPhoneOnFile,
  phoneFactsFor,
} from './sql/directory';
import { writeLedger } from './sql/ledger';
import { FACTOR_STATUS_WIDTH_MIGRATION } from './sql/migrations';
import {
  denyCheck,
  getCheckByIssue,
  insertFactor,
  listFactors,
  listSignals,
  type Check,
  type Factor,
} from './sql/records';

export interface RecordCallbackPayload {
  outcome?: unknown;
  calledNumberOnFile?: unknown;
  personAsked?: unknown;
}

const STATUS_FOR: Record<CallbackOutcome, FactorStatus> = {
  confirmed: 'passed',
  denied: 'denied',
  not_reached: 'not_reached',
};

/** A rule-breaking refusal is its own event, so the id is unique per attempt (like D23's). */
async function ledgerRefusal(
  check: Check,
  actorAccountId: string | null,
  action: 'reveal' | 'record',
  reason: CallbackRefusal,
): Promise<void> {
  await writeLedger({
    eventId: `callback.refused:${check.id}:${action}:${reason}:${Date.now()}`,
    checkId: check.id,
    issueId: check.issueId,
    eventType: 'callback.refused',
    actorAccountId,
    data: { action, reason },
  });
  console.warn(`Callback refused check=${check.id} action=${action} reason=${reason}`);
}

function readKeys(): PhoneKeys | null {
  try {
    return getPhoneKeys();
  } catch (error) {
    if (error instanceof MissingCodeKeyError) return null;
    throw error;
  }
}

/** What both actions read: the factors, the subject's row, its times and the number on file. */
async function loadFacts(check: Check, callerId: string | null) {
  const subject = check.subjectAccountId;
  const [factors, entry, rowTimes, onFile, relaxed] = await Promise.all([
    listFactors(check.id),
    subject ? getDirectoryEntry(subject) : Promise.resolve(null),
    subject ? getDirectoryTimes(subject) : Promise.resolve(null),
    subject ? getPhoneOnFile(subject) : Promise.resolve(null),
    onePersonMayPlayAll(check),
  ]);
  const times = effectiveTimes(entry?.source ?? null, rowTimes, check.demo, Date.now());
  const facts: CallbackFacts = {
    agentAccountId: callerId,
    subjectAccountId: subject,
    entry: entry
      ? { managerAccountId: entry.managerAccountId, hasNumber: !!onFile?.phoneHash }
      : null,
    demo: relaxed,
    checkStatus: check.status,
    factors,
  };
  return { factors, entry, times, onFile, facts };
}

/**
 * D41 and decision 3 again when the agent acts: a number set or shared since the check was
 * scored still adds its risk, before the callback is made or counted.
 */
async function rescoreNumber(
  check: Check,
  callerId: string | null,
  loaded: Awaited<ReturnType<typeof loadFacts>>,
): Promise<void> {
  const now = Date.now();
  const phone = await phoneFactsFor(
    loaded.entry
      ? { accountId: loaded.entry.accountId, phoneHash: loaded.onFile?.phoneHash ?? null }
      : null,
    loaded.times,
  );
  for (const signal of [phoneChangeSignal(phone, now), callbackReusedSignal(phone)]) {
    await raiseAndLedger(check, signal, callerId, now);
  }
}

async function guarded(
  issue: { id: string; key: string },
  callerId: string | null,
  action: string,
  run: (check: Check) => Promise<ActionResponse>,
): Promise<ActionResponse> {
  // D54: a callback row may be 'not_reached'; the width guard is the one the send uses.
  if (await isMigrationPending(FACTOR_STATUS_WIDTH_MIGRATION)) {
    console.warn(`${action} refused: database upgrade pending: ${FACTOR_STATUS_WIDTH_MIGRATION}`);
    return { error: UPGRADE_PENDING_ACTION_TEXT };
  }
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail('Countersign has not assessed this request yet. Refresh in a moment.');
  const refused = await guardVerifier(check, callerId, issue.key, action);
  if (refused) return refused;
  return withReconcile(check, callerId, () => run(check));
}

// ---------- reveal ----------

export function revealCallbackNumber(
  issue: { id: string; key: string },
  callerId: string | null,
): Promise<ActionResponse> {
  return guarded(issue, callerId, 'reveal_callback', (check) => reveal(check, callerId));
}

async function reveal(check: Check, callerId: string | null): Promise<ActionResponse> {
  const loaded = await loadFacts(check, callerId);
  const verdict = canRevealCallback(loaded.facts);
  if (!verdict.ok) {
    if (isLedgeredRefusal(verdict.reason)) {
      await ledgerRefusal(check, callerId, 'reveal', verdict.reason);
    }
    return fail(verdict.message);
  }
  const subject = check.subjectAccountId;
  const { phoneEnc, phoneHash } = loaded.onFile ?? { phoneEnc: null, phoneHash: null };
  if (!subject || !callerId || !phoneEnc || !phoneHash) {
    return fail(callbackRefusalMessage('no_number'));
  }
  const keys = readKeys();
  if (!keys) return fail(MISSING_KEY_MESSAGE);
  let number: string;
  try {
    // The account id is the ciphertext's additional data: a number copied to another row fails.
    number = decryptPhone(keys.encrypt, subject, phoneEnc);
  } catch {
    console.warn(`Callback number unreadable check=${check.id}`);
    return fail(callbackRefusalMessage('unreadable'));
  }
  await rescoreNumber(check, callerId, loaded);
  const now = Date.now();
  // The reveal is ledgered before the number leaves the server: no unrecorded reveal.
  await writeLedger({
    eventId: `callback.number_revealed:${check.id}:${now}:${randomUUID().slice(0, 8)}`,
    checkId: check.id,
    issueId: check.issueId,
    eventType: 'callback.number_revealed',
    actorAccountId: callerId,
    data: {},
  });
  await setReveal(check.id, callerId, {
    numberTag: numberTag(keys.hash, check.id, phoneHash),
    atMs: now,
  });
  console.log(`Callback number revealed check=${check.id}`);
  return { ok: true, tone: 'information', message: CALLBACK_INSTRUCTION, number };
}

// ---------- record ----------

export function recordCallback(
  issue: { id: string; key: string },
  callerId: string | null,
  payload: RecordCallbackPayload | null | undefined,
): Promise<ActionResponse> {
  return guarded(issue, callerId, 'record_callback', (check) => record(check, callerId, payload));
}

async function record(
  check: Check,
  callerId: string | null,
  payload: RecordCallbackPayload | null | undefined,
): Promise<ActionResponse> {
  const outcome = payload?.outcome;
  if (!isCallbackOutcome(outcome)) return fail(callbackRefusalMessage('bad_outcome'));
  const loaded = await loadFacts(check, callerId);
  const keys = readKeys();
  if (!keys) return fail(MISSING_KEY_MESSAGE);
  const phoneHash = loaded.onFile?.phoneHash ?? null;
  const now = Date.now();
  const verdict = canRecordCallback({
    ...loaded.facts,
    outcome,
    reveal: callerId ? await getReveal(check.id, callerId) : null,
    currentTag: phoneHash ? numberTag(keys.hash, check.id, phoneHash) : null,
    nowMs: now,
    attestations: {
      calledNumberOnFile: payload?.calledNumberOnFile === true,
      personAsked: payload?.personAsked === true,
    },
  });
  if (!verdict.ok) {
    if (isLedgeredRefusal(verdict.reason)) {
      await ledgerRefusal(check, callerId, 'record', verdict.reason);
    }
    return fail(verdict.message);
  }
  const subject = check.subjectAccountId;
  if (!subject) return fail(callbackRefusalMessage('no_subject'));

  await rescoreNumber(check, callerId, loaded);

  const factor: Factor = {
    id: randomUUID(),
    checkId: check.id,
    type: CALLBACK_TYPE,
    status: STATUS_FOR[outcome],
    subjectAccountId: subject,
    confirmationIssueId: null,
    confirmationIssueKey: null,
    codeHash: null,
    codeExpiresAtMs: null,
    codesIssued: 0,
    attempts: 0,
    sentByAccountId: callerId,
    expiresAtMs: null,
    createdAtMs: now,
    updatedAtMs: now,
    finishedAtMs: now,
    approverAccountId: null,
    slot: verdict.slot,
  };
  try {
    // The unique (check, type, slot) index: a second click gets no second row.
    await insertFactor(factor);
  } catch (error) {
    if (isDuplicateKey(error)) return fail(callbackRefusalMessage('slot_taken'));
    throw error;
  }

  const base = { factorId: factor.id, type: CALLBACK_TYPE };
  if (outcome === 'denied') {
    // Like the manager's Reject: the factor first, then the check. A failure in between leaves
    // a denied factor, which reconcile turns into a denied check.
    const score = Math.max(totalScore(await listSignals(check.id)), check.score);
    await denyCheck(check.id, score, now);
    await writeLedger({
      eventId: `callback.denied:${factor.id}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType: 'callback.denied',
      actorAccountId: callerId,
      data: { ...base, slot: verdict.slot, previousTier: check.tier, tier: 'critical' },
    });
    console.warn(`Callback denied check=${check.id} factor=${factor.id}`);
    await enqueueImpersonation(check.id);
  } else {
    const eventType = outcome === 'confirmed' ? 'callback.confirmed' : 'callback.not_reached';
    await writeLedger({
      eventId: `${eventType}:${factor.id}`,
      checkId: check.id,
      issueId: check.issueId,
      eventType,
      actorAccountId: callerId,
      data:
        outcome === 'confirmed'
          ? { ...base, slot: verdict.slot, attested: [...ATTESTED] }
          : { ...base, slot: verdict.slot },
    });
    console.log(`Callback recorded check=${check.id} factor=${factor.id} outcome=${outcome}`);
  }
  return {
    ok: true,
    tone: outcome === 'denied' ? 'error' : outcome === 'confirmed' ? 'success' : 'information',
    message: recordedText(outcome, MAX_CALLBACKS - verdict.slot),
    factorId: factor.id,
  };
}
