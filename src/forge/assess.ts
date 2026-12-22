// Classifying and scoring one request. Used by the requests consumer (issue events) and the
// backfill (install, upgrade and mapping changes). Every step is idempotent, so a retried
// event converges on the same state.
import { checkIdFor } from '../core/checkId';
import { phraseIds, readCues, type CueText } from '../core/cues';
import { FLAG_LABEL, flagEventId, flagReasons } from '../core/flag';
import {
  classifyAction,
  creationTypeFromHistory,
  mappedAfter,
  type CreationType,
} from '../core/classify';
import { effectiveTimes } from '../core/directory';
import type { Policy } from '../core/policy';
import { isMapped } from '../core/policy';
import { scoreRequest, tierFromScore, totalScore } from '../core/risk';
import type { JsonObject } from '../core/ledger';
import type { SubjectSource } from '../core/subject';
import {
  addIssueLabel,
  canTransitionIssue,
  getAppAccountId,
  getChangeHistory,
  getIssueFacts,
  getIssueRequestType,
  getOriginalReporter,
  getRequestChannel,
  getRequestInfo,
  getRequestTypeFieldId,
  getUserTimeZone,
  isHelpCenterAccount,
  isNotFound,
  type IssueFacts,
  type RequestInfo,
} from './jira';
import { onRequestTypeChanged } from './requestChanges';
import { isDemoIssue } from './kvs/demo';
import { getPolicy } from './kvs/store';
import { lockdownOn } from './lockdown';
import { enqueueRadar } from './radar';
import { isMigrationPending } from './schema';
import { describeError } from './sql/db';
import {
  directoryHasRows,
  getDirectoryEntry,
  getDirectoryTimes,
  phoneFactsFor,
} from './sql/directory';
import { ledgerEventExists, writeLedger } from './sql/ledger';
import { PHASE3_MIGRATION } from './sql/migrations';
import { insertCheckCues } from './sql/radar';
import {
  getCheckByIssue,
  getClassification,
  insertCheck,
  insertClassification,
  insertSignal,
  listSignals,
  markClassificationMapped,
  markClassificationUnmapped,
  purgedAtOrNull,
  type Check,
  type Classification,
} from './sql/records';

export interface AssessInput {
  issueId: string;
  issueKey: string;
  source: Classification['source'];
  reporterAtCreation: string | null;
  /**
   * Audit finding 1: the request type in the issue-created event. Undefined when the event
   * couldn't say (the history is read instead); null when the request had no type.
   */
  typeAtCreation?: string | null;
  /** Audit B, F3: the project id from the issue-created event, when known. */
  projectId?: string | null;
  typeChanged: boolean;
  /** D82: the changelog and who made it, when an event said the type changed. */
  changelogId?: string | null;
  actorAccountId?: string | null;
  removedTypeIds: readonly string[];
  /** Known from a search result, to skip the request lookup. */
  knownTypeId?: string | null;
  /**
   * The admin who loaded the demo: the app raises its requests for them, so they are scored as
   * the creator. Ignored unless the setup's own list says the issue is demo (D68).
   */
  demoRaisedBy?: string;
}

export type AssessOutcome =
  'not_covered' | 'confirmation' | 'unmapped' | 'checked' | 'purged' | 'scored';

/**
 * The request type at creation (audit finding 1). Read from the history only when it matters:
 * there is no classification yet, the event couldn't say, and the current type isn't sensitive
 * (when it is, the request is sensitive whatever it was created as). A history that can't be
 * read throws, so the queue retries.
 */
async function creationType(input: AssessInput, currentMapped: boolean): Promise<CreationType> {
  if (input.typeAtCreation !== undefined) return { kind: 'known', typeId: input.typeAtCreation };
  if (currentMapped) return { kind: 'unchanged' };
  const [history, typeFieldId] = await Promise.all([
    getChangeHistory(input.issueKey),
    getRequestTypeFieldId(),
  ]);
  return creationTypeFromHistory(history.histories, typeFieldId, history.complete);
}

/**
 * Sources that assess a request soon after it was raised. For them, a type change whose original
 * can't be read is treated as sensitive (fail closed). The install and mapping backfills read
 * requests that existed before Countersign covered them, and classify by the current type.
 */
const FAIL_CLOSED_SOURCES: readonly Classification['source'][] = ['trigger', 'sweep', 'manual'];

/** Classifies a request and, if it is mapped and has no check yet, scores it. */
export async function assessRequest(policy: Policy, input: AssessInput): Promise<AssessOutcome> {
  // Audit B, F3: a request created with a sensitive type is classified before any Jira read, so
  // a type change before scoring can't leave the gate judging by the new type while a read
  // fails and the job waits to be retried. The rest of this function then finds it classified.
  if (input.typeAtCreation && isMapped(policy, input.typeAtCreation)) {
    await classifyBeforeReads(policy, input, input.typeAtCreation);
  }
  let info: RequestInfo;
  try {
    info = await getRequestInfo(input.issueKey);
  } catch (error) {
    // Audit B, F6: an issue with no request type isn't a request, so it is never sensitive.
    if (isNotFound(error)) return notARequest(input, error);
    throw error;
  }
  const typeId = input.knownTypeId ?? info.requestTypeId;
  const isConfirmationType = !!policy.confirmation && typeId === policy.confirmation.requestTypeId;
  const coveredDesks = new Set(Object.values(policy.mappings).map((m) => m.serviceDeskId));
  const existing = await getClassification(input.issueId);
  if (!existing && (!info.serviceDeskId || !coveredDesks.has(info.serviceDeskId))) {
    // D2: Countersign never scores its own confirmation requests.
    return isConfirmationType ? 'confirmation' : 'not_covered';
  }

  const currentMapped = isMapped(policy, typeId);
  // A created job knows the type at creation without a read; it matters even when the request
  // is already classified (F3 wrote it), for the early type-change entry below.
  const creation: CreationType =
    existing && input.typeAtCreation === undefined
      ? { kind: 'unchanged' }
      : await creationType(input, currentMapped);
  const creationTypeId = creation.kind === 'known' ? creation.typeId : null;
  const creationMapped =
    creation.kind === 'known'
      ? isMapped(policy, creationTypeId)
      : creation.kind === 'unknown' && FAIL_CLOSED_SOURCES.includes(input.source);
  // D2: a confirmation request is never scored, unless the request was sensitive first and was
  // changed to the confirmation type to escape the gate (audit finding 1).
  if (isConfirmationType && !existing?.mapped && !creationMapped) return 'confirmation';

  // The type that makes the request sensitive: the one at creation when only it is mapped.
  const sensitiveTypeId =
    creationMapped && !currentMapped && creation.kind === 'known' ? creationTypeId : typeId;
  const mapping = sensitiveTypeId ? policy.mappings[sensitiveTypeId] : undefined;
  const classifyInput = {
    existing: existing ? { mapped: existing.mapped, requestTypeId: existing.requestTypeId } : null,
    currentTypeId: typeId,
    currentMapped,
    creationMapped,
    removedTypeIds: input.removedTypeIds,
    typeChanged: input.typeChanged,
    // D82: onRequestTypeChanged reads the rest and does nothing if nothing is left to do.
    retyped: input.typeChanged || (!!existing && typeId !== existing.requestTypeId),
  };
  const action = classifyAction(classifyInput);
  const now = Date.now();
  const facts = await getIssueFacts(input.issueKey);
  const projectId = facts.projectId ?? existing?.projectId ?? '';

  switch (action.kind) {
    case 'insert': {
      // Audit B, F7: an unmapped request's words are read once, when it is first classified.
      if (!action.mapped) await flagForReview(input, facts);
      const wrote = await insertClassification({
        issueId: input.issueId,
        issueKey: input.issueKey,
        projectId,
        requestTypeId: sensitiveTypeId,
        mapped: action.mapped,
        category: mapping?.category ?? (action.mapped ? 'other' : null),
        source: input.source,
        classifiedAtMs: now,
      });
      if (wrote && action.mapped) {
        await writeLedger({
          eventId: `classification.mapped:${input.issueId}:${sensitiveTypeId ?? '-'}`,
          checkId: null,
          issueId: input.issueId,
          eventType: 'classification.mapped',
          actorAccountId: null,
          data: {
            requestTypeId: sensitiveTypeId,
            category: mapping?.category ?? null,
            source: input.source,
          },
        });
      }
      if (wrote && action.mapped && !currentMapped) {
        await ledgerEarlyTypeChange(input.issueId, creation, typeId);
      }
      break;
    }
    case 'map':
      if (typeId && mapping) {
        await markClassificationMapped(input.issueId, typeId, mapping.category, input.source, now);
        await writeLedger({
          eventId: `classification.mapped:${input.issueId}:${typeId}`,
          checkId: null,
          issueId: input.issueId,
          eventType: 'classification.mapped',
          actorAccountId: null,
          data: { requestTypeId: typeId, category: mapping.category, source: input.source },
        });
      }
      break;
    case 'unmap': {
      await markClassificationUnmapped(input.issueId, now);
      const check = await getCheckByIssue(input.issueId);
      await writeLedger({
        eventId: `classification.unmapped:${input.issueId}:${policy.version}`,
        checkId: check?.id ?? null,
        issueId: input.issueId,
        eventType: 'classification.unmapped',
        actorAccountId: null,
        data: {
          requestTypeId: existing?.requestTypeId ?? null,
          policyVersion: policy.version,
          note: check ? 'The existing check still decides the gate.' : 'No check existed.',
        },
      });
      break;
    }
    case 'keep_after_type_change': {
      const check = await getCheckByIssue(input.issueId);
      await writeLedger({
        eventId: `request_type.changed:${input.issueId}:${existing?.requestTypeId ?? '-'}:${typeId ?? '-'}`,
        checkId: check?.id ?? null,
        issueId: input.issueId,
        eventType: 'request_type.changed',
        actorAccountId: null,
        data: {
          from: existing?.requestTypeId ?? null,
          to: typeId,
          note: 'Changed from a sensitive type to one that is not. The gate still applies.',
        },
      });
      break;
    }
    case 'retype':
      if (existing) {
        await onRequestTypeChanged(
          policy,
          {
            issueId: input.issueId,
            issueKey: input.issueKey,
            changelogId: input.changelogId ?? null,
            actorAccountId: input.actorAccountId ?? null,
          },
          existing,
        );
      }
      break;
    case 'none':
      // F3: the classification was written before the reads; the early type change is still
      // recorded, as the insert below would have (same deterministic id).
      if (
        existing?.mapped &&
        input.typeAtCreation !== undefined &&
        creationMapped &&
        !currentMapped
      ) {
        await ledgerEarlyTypeChange(input.issueId, creation, typeId);
      }
      break;
  }

  if (!mappedAfter(classifyInput, action)) return 'unmapped';
  if (await getCheckByIssue(input.issueId)) return 'checked';
  // D73: retention purged this request's finished check. Its classification stays, marked, and
  // no new check is made: the gate keeps completing it blocked.
  if (existing && (await purgedAtOrNull(input.issueId)) !== null) return 'purged';

  const category =
    mapping?.category ??
    (existing?.category as Check['category'] | null) ??
    (existing?.requestTypeId ? policy.mappings[existing.requestTypeId]?.category : undefined) ??
    'other';
  // D27: the subject is the reporter at creation. Only the issue-created event knows it
  // directly; every other path reads it from the change history (finding 8).
  const subject: { accountId: string | null; source: SubjectSource } = input.reporterAtCreation
    ? { accountId: input.reporterAtCreation, source: 'created_event' }
    : await getOriginalReporter(input.issueKey, facts.reporterId);
  await createCheck(policy, {
    issueId: input.issueId,
    issueKey: input.issueKey,
    projectId,
    // Finding 22: after unmapped to mapped, the type that made it sensitive is the one stored.
    requestTypeId:
      action.kind === 'map' || action.kind === 'retype'
        ? typeId
        : (existing?.requestTypeId ?? sensitiveTypeId),
    category,
    subjectAccountId: subject.accountId,
    subjectSource: subject.source,
    creatorId: facts.creatorId,
    demoRaisedBy: input.demoRaisedBy,
    createdAtMs: facts.createdAtMs,
    text: { summary: facts.summary, description: facts.description },
  });
  return 'scored';
}

/**
 * Audit B, F3: the classification for a request created with a sensitive type, written before
 * any Jira read. INSERT IGNORE, so it never overwrites one that exists.
 */
async function classifyBeforeReads(
  policy: Policy,
  input: AssessInput,
  typeId: string,
): Promise<void> {
  const mapping = policy.mappings[typeId];
  if (!mapping) return;
  const wrote = await insertClassification({
    issueId: input.issueId,
    issueKey: input.issueKey,
    projectId: input.projectId ?? '',
    requestTypeId: typeId,
    mapped: true,
    category: mapping.category,
    source: input.source,
    classifiedAtMs: Date.now(),
  });
  if (!wrote) return;
  await writeLedger({
    eventId: `classification.mapped:${input.issueId}:${typeId}`,
    checkId: null,
    issueId: input.issueId,
    eventType: 'classification.mapped',
    actorAccountId: null,
    data: { requestTypeId: typeId, category: mapping.category, source: input.source },
  });
}

/**
 * Audit B, F6: the request lookup answered 404. If the issue exists and has no request type, it
 * isn't a JSM request: it is classified unmapped, so the gate passes it from storage instead of
 * failing its lookup forever. If the issue has a request type, the 404 was transient and the
 * job is retried; if the issue is gone, there is nothing to do.
 */
async function notARequest(input: AssessInput, error: unknown): Promise<AssessOutcome> {
  const typeFieldId = await getRequestTypeFieldId();
  if (!typeFieldId) throw error;
  const issue = await getIssueRequestType(input.issueKey, typeFieldId);
  if (!issue) {
    console.log(`Issue not found issue=${input.issueId}; nothing to assess`);
    return 'not_covered';
  }
  if (issue.requestTypeId) throw error;
  const wrote = await insertClassification({
    issueId: input.issueId,
    issueKey: input.issueKey,
    projectId: issue.projectId ?? input.projectId ?? '',
    requestTypeId: null,
    mapped: false,
    category: null,
    source: input.source,
    classifiedAtMs: Date.now(),
  });
  console.log(`Not a request issue=${input.issueId} classified=${wrote ? 'unmapped' : 'already'}`);
  return 'not_covered';
}

/**
 * Audit B, F7 (D51): an unmapped request whose words ask for a sensitive change is flagged for
 * review: a label and one ledger entry. No score, no gate. Runs before the classification is
 * written, so a retry after a failure flags it again (the label and the entry are idempotent).
 * A label Jira refuses is noted in the entry; the flag itself is the entry.
 */
async function flagForReview(input: AssessInput, facts: IssueFacts): Promise<void> {
  const reasons = flagReasons({ summary: facts.summary, description: facts.description });
  if (reasons.length === 0) return;
  const eventId = flagEventId(input.issueId);
  if (await ledgerEventExists(eventId)) return;
  let labelAdded = true;
  try {
    await addIssueLabel(input.issueKey, FLAG_LABEL);
  } catch (error) {
    labelAdded = false;
    console.warn(`Review label not added issue=${input.issueId}: ${describeError(error)}`);
  }
  await writeLedger({
    eventId,
    checkId: null,
    issueId: input.issueId,
    eventType: 'request.flagged',
    actorAccountId: null,
    data: { reasons, label: FLAG_LABEL, labelAdded },
  });
  console.log(`Flagged for review issue=${input.issueId} reasons=${reasons.length}`);
}

/** Audit finding 1: the request is sensitive only because of the type it was created with. */
async function ledgerEarlyTypeChange(
  issueId: string,
  creation: CreationType,
  currentTypeId: string | null,
): Promise<void> {
  if (creation.kind === 'known') {
    await writeLedger({
      eventId: `request_type.changed:${issueId}:${creation.typeId ?? '-'}:${currentTypeId ?? '-'}`,
      checkId: null,
      issueId,
      eventType: 'request_type.changed',
      actorAccountId: null,
      data: {
        from: creation.typeId,
        to: currentTypeId,
        note: 'Changed from a sensitive type before Countersign assessed it. The gate still applies.',
      },
    });
    return;
  }
  await writeLedger({
    eventId: `request_type.original_unknown:${issueId}`,
    checkId: null,
    issueId,
    eventType: 'request_type.original_unknown',
    actorAccountId: null,
    data: {
      to: currentTypeId,
      note: "The request type changed before Countersign assessed it and the original can't be read, so the request is treated as sensitive.",
    },
  });
}

async function settle<T>(what: string, run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    console.warn(`Scoring input "${what}" unavailable: ${describeError(error)}`);
    return fallback;
  }
}

async function createCheck(
  policy: Policy,
  r: {
    issueId: string;
    issueKey: string;
    projectId: string;
    requestTypeId: string | null;
    category: Check['category'];
    subjectAccountId: string | null;
    subjectSource: SubjectSource;
    creatorId: string | null;
    demoRaisedBy: string | undefined;
    createdAtMs: number | null;
    text: CueText;
  },
): Promise<void> {
  const subject = r.subjectAccountId;
  // D44 (audit finding 5): the channel and the directory change the score, and a check is scored
  // once. A failed read throws, so the queue retries, instead of scoring 0 for good. "No such
  // property" (404) and "no directory row" are answers, and still score 0 or "unavailable".
  const [appAccountId, subjectTimeZone, channel, entry, rowTimes, hasRows] = await Promise.all([
    settle('app account', getAppAccountId, null),
    subject ? settle('time zone', () => getUserTimeZone(subject), null) : Promise.resolve(null),
    getRequestChannel(r.issueKey),
    subject ? getDirectoryEntry(subject) : Promise.resolve(null),
    // D42: when the manager was last set.
    subject ? getDirectoryTimes(subject) : Promise.resolve(null),
    // D47: a requester missing from a directory the site keeps.
    subject ? directoryHasRows() : Promise.resolve(false),
  ]);
  // The phrase list reads the request's words. The model reader comes later behind the same
  // interface (readCues' primary); until then there is none, which isn't a fallback.
  const cues = await readCues(r.text, null);
  // Step 5: the number on file (D41, not on file, shared with another row). A failed count
  // throws, so the queue retries (D44).
  const now = Date.now();
  // Audit C12: outside the demo, a row the demo loader wrote counts as set today.
  const demo = await isDemoIssue(r.issueId);
  const times = effectiveTimes(entry?.source ?? null, rowTimes, demo, now);
  const phone = await phoneFactsFor(entry, times);
  // D78: with no directory, a help center account says nothing about who someone is. A failed read
  // throws, like the reads above (D44).
  const helpCenterAccount = subject && !hasRows ? await isHelpCenterAccount(subject) : false;
  // D64: a check created during a campaign lockdown starts with the campaign signal and the
  // Critical floor. An unreadable lockdown state counts as none.
  const lockdown = await lockdownOn(now);
  const result = scoreRequest({
    creatorId: demo ? (r.demoRaisedBy ?? r.creatorId) : r.creatorId,
    reporterId: subject,
    appAccountId,
    channel,
    createdAtMs: r.createdAtMs,
    subjectTimeZone,
    fallbackTimeZone: policy.fallbackTimeZone,
    privileged: entry ? entry.privileged : null,
    managerSetAtMs: entry && times ? times.managerSetAtMs : undefined,
    phone,
    directory: subject ? { hasRows, hasEntry: entry !== null, helpCenterAccount } : undefined,
    nowMs: now,
    cues,
    lockdown,
  });
  // Audit finding 6: the signals first, under the check's own deterministic id, then the check
  // row. A failure in between is completed by the retry, which writes the same id. The score is
  // taken from the stored signals, so the row agrees with them even if another worker's won.
  const id = checkIdFor(r.issueId);
  for (const s of result.signals) {
    await insertSignal(id, s, now);
  }
  const stored = await listSignals(id);
  const score = totalScore(stored);
  const created = await insertCheck({
    id,
    issueId: r.issueId,
    issueKey: r.issueKey,
    projectId: r.projectId,
    requestTypeId: r.requestTypeId,
    subjectAccountId: subject,
    subjectSource: r.subjectSource,
    category: r.category,
    channel,
    score,
    tier: lockdown ? 'critical' : tierFromScore(score),
    tierFloor: lockdown ? 'critical' : null,
    policyVersion: policy.version,
    status: 'open',
    ownerChecksSent: 0,
    createdAtMs: now,
    updatedAtMs: now,
    cantSignInAtMs: null,
    // D68: demo only for an issue step 12's setup created itself (its KVS list), never from a
    // label or field on the request, so a requester can't relax separation by marking it.
    demo,
  });
  // Re-read: if another worker won the insert, its check is the one we complete.
  const check = await getCheckByIssue(r.issueId);
  if (!check) throw new Error('Check insert did not persist');
  const data: JsonObject = {
    score: check.score,
    tier: check.tier,
    category: check.category,
    channel: check.channel,
    mode: policy.mode,
    policyVersion: check.policyVersion,
    subjectSource: check.subjectSource,
    signals: stored.filter((s) => s.points > 0).map((s) => ({ key: s.key, points: s.points })),
    ...(lockdown ? { lockdown: true } : {}),
  };
  await writeLedger({
    eventId: `check.created:${check.id}`,
    checkId: check.id,
    issueId: r.issueId,
    eventType: 'check.created',
    actorAccountId: null,
    data,
  });
  // D63: the phrase ids R3 counts (no request text), then one radar run.
  if (!(await isMigrationPending(PHASE3_MIGRATION))) {
    await insertCheckCues(check.id, phraseIds(r.text), now);
    await enqueueRadar('created', check.id);
  }
  console.log(
    `Check ${created ? 'created' : 'completed'} check=${check.id} score=${check.score} tier=${check.tier}`,
  );
}

/**
 * "Assess now" (finding 4): an agent asks for a request stuck in "still assessing" to be
 * classified and scored now. Idempotent, so a double click is harmless. The agent needs
 * permission to work on the request; resolvers may write SQL, the validator still never does.
 */
export async function assessNow(
  issue: { id: string; key: string },
  callerId: string | null,
): Promise<{
  ok: boolean;
  message: string;
  tone: 'success' | 'information' | 'warning' | 'error';
}> {
  if (!(await canTransitionIssue(issue.key))) {
    return {
      ok: false,
      tone: 'error',
      message: 'You need permission to work on this request to do that.',
    };
  }
  const policy = await getPolicy();
  if (Object.keys(policy.mappings).length === 0) {
    return { ok: false, tone: 'information', message: "Countersign isn't set up yet." };
  }
  const outcome = await assessRequest(policy, {
    issueId: issue.id,
    issueKey: issue.key,
    source: 'manual',
    reporterAtCreation: null,
    typeChanged: false,
    removedTypeIds: [],
  });
  const check = await getCheckByIssue(issue.id);
  if (outcome === 'scored' && check) {
    await writeLedger({
      eventId: `assess.requested:${issue.id}`,
      checkId: check.id,
      issueId: issue.id,
      eventType: 'assess.requested',
      actorAccountId: callerId,
      data: { outcome, subjectSource: check.subjectSource },
    });
  }
  console.log(`Assess now issue=${issue.id} outcome=${outcome}`);
  switch (outcome) {
    case 'scored':
    case 'checked':
      return { ok: true, tone: 'success', message: 'Assessed. The check is ready.' };
    case 'unmapped':
    case 'not_covered':
      return {
        ok: true,
        tone: 'information',
        message: "This request type isn't marked as sensitive, so no check is needed.",
      };
    case 'confirmation':
      return {
        ok: true,
        tone: 'information',
        message: 'This is a Countersign confirmation request; it is never assessed.',
      };
    case 'purged':
      return {
        ok: false,
        tone: 'information',
        message:
          "Countersign's record of this request was purged under the retention policy. Raise a new request.",
      };
  }
}
