// What happens when a sensitive request's reporter or request type changes after Countersign
// classified it (D82; audit C2, C32). The gate reads only storage (D80), so each change leaves a
// mark on the check, and the mark blocks a verified check until the change is undone.
//
// Jobs can run late, twice or out of order. So the request is always read again here, after the
// marks, and a mark is cleared only if it is still the one that was read: a newer change that set
// it again is never cleared by an older job.
import type { JsonObject } from '../core/ledger';
import type { Policy } from '../core/policy';
import { ACTIVE_FACTOR_STATUSES } from '../core/types';
import { getRequestInfo } from './jira';
import { voidOverrides } from './overrideEnd';
import { reconcileQuietly } from './reconcile';
import { storedActor, writeLedger } from './sql/ledger';
import {
  clearRequestChanged,
  finishFactor,
  getCheckByIssue,
  getClassification,
  listFactors,
  markRequestChanged,
  readChangeMarks,
  retypeCheck,
  setClassificationType,
  type Classification,
} from './sql/records';

export interface RequestChange {
  issueId: string;
  issueKey: string;
  /** The changelog that made the change; null when the sweep found it. */
  changelogId: string | null;
  actorAccountId: string | null;
}

/** A retried job writes the same id. The sweep has no changelog, so its entries get the time. */
function changeId(change: RequestChange): string {
  return change.changelogId ?? `found-${Date.now()}`;
}

/**
 * C2: records a reporter change on a sensitive request and blocks it while the reporter isn't the
 * verified person. False when there is no check to mark: the caller asks again after the
 * assessment, then falls back to recordWithoutCheck.
 *
 * From the queue the mark is written first, so the block never waits for the ledger; a failure
 * after it is retried. The sweep only acts on a mismatch, which the mark removes, so there the
 * entry is written first.
 */
export async function onRequestReporterChanged(
  change: RequestChange & { reporterTo: string | null },
): Promise<boolean> {
  const check = await getCheckByIssue(change.issueId);
  if (!check) return false;
  const fromSweep = change.changelogId === null;
  // D88: the change itself ends a live override for good, before anything that can fail.
  if (!fromSweep) await voidOverrides(check, 'reporter_changed', change.actorAccountId);
  const before = await readChangeMarks(check.id);
  const { reporterId } = await getRequestInfo(change.issueKey);
  const isVerifiedPerson = reporterId !== null && reporterId === check.subjectAccountId;
  if (fromSweep && isVerifiedPerson === (before.reporterAtMs === null)) return true;
  if (fromSweep) await voidOverrides(check, 'reporter_changed', null);

  const mark = async () => {
    if (!isVerifiedPerson) await markRequestChanged(check.id, 'reporter', Date.now());
    else if (before.reporterAtMs !== null) {
      await clearRequestChanged(check.id, 'reporter', before.reporterAtMs);
    }
  };
  const record = () => recordReporterChange(change, change.reporterTo ?? reporterId, check);
  if (fromSweep) {
    await record();
    await mark();
  } else {
    await mark();
    await record();
  }
  console.log(`Request reporter changed check=${check.id} blocked=${!isVerifiedPerson}`);
  return true;
}

/** A sensitive request with no check (purged, or not scored yet): the entry on its own. */
export async function recordWithoutCheck(
  change: RequestChange & { reporterTo: string | null },
): Promise<void> {
  const classification = await getClassification(change.issueId);
  if (classification?.mapped) await recordReporterChange(change, change.reporterTo, null);
}

async function recordReporterChange(
  change: RequestChange,
  person: string | null,
  check: { id: string; status: string; subjectAccountId: string | null } | null,
): Promise<void> {
  await writeLedger({
    eventId: `request.reporter_changed:${change.issueId}:${changeId(change)}`,
    checkId: check?.id ?? null,
    issueId: change.issueId,
    eventType: 'request.reporter_changed',
    actorAccountId: change.actorAccountId,
    data: {
      person: await storedActor(person),
      restored: person !== null && person === check?.subjectAccountId,
      checkStatus: check?.status ?? null,
    },
  });
}

/**
 * C32: the request is on another sensitive type than the one it was classified by. If someone has
 * answered, what they agreed to was the old type, so the check is blocked until the type is
 * changed back. If nobody has, the check moves to the new type, and any question still waiting is
 * voided when its wording (the category) changed. Blocked first, unblocked last.
 */
export async function onRequestTypeChanged(
  policy: Policy,
  change: RequestChange,
  existing: Pick<Classification, 'requestTypeId' | 'category'>,
): Promise<void> {
  const check = await getCheckByIssue(change.issueId);
  const before = check ? await readChangeMarks(check.id) : null;
  const { requestTypeId: to } = await getRequestInfo(change.issueKey);
  const mapping = to ? policy.mappings[to] : undefined;
  // It moved on to a type that isn't sensitive: that change has its own job (D14).
  if (!to || !mapping) return;

  const madeFor = check?.requestTypeId ?? existing.requestTypeId;
  const sameAsCheck = madeFor === to;
  const marked = before !== null && before.typeAtMs !== null;
  if (sameAsCheck && existing.requestTypeId === to && !marked) return;
  // D88: the job has ended a live override already; the sweep, which has no job, does it here.
  if (check) await voidOverrides(check, 'type_changed', change.actorAccountId);

  const now = Date.now();
  const factors = check ? await listFactors(check.id) : [];
  const answered = factors.some((f) => f.status === 'passed');
  if (check && !sameAsCheck) await markRequestChanged(check.id, 'type', now);

  const data: JsonObject = {
    from: existing.requestTypeId,
    to,
    fromCategory: check?.category ?? existing.category,
    toCategory: mapping.category,
    alreadyAnswered: answered,
    restored: sameAsCheck && marked,
  };
  await writeLedger({
    eventId: `request_type.changed:${change.issueId}:${changeId(change)}`,
    checkId: check?.id ?? null,
    issueId: change.issueId,
    eventType: 'request_type.changed',
    actorAccountId: change.actorAccountId,
    data,
  });

  if (check && sameAsCheck && before?.typeAtMs != null) {
    await clearRequestChanged(check.id, 'type', before.typeAtMs);
  }
  if (check && !sameAsCheck && check.status === 'open' && !answered) {
    if (mapping.category !== check.category) {
      for (const f of factors) {
        if (!(await finishFactor(f.id, ACTIVE_FACTOR_STATUSES, 'void', now))) continue;
        await writeLedger({
          eventId: `factor.voided:${f.id}`,
          checkId: check.id,
          issueId: check.issueId,
          eventType: 'factor.voided',
          actorAccountId: change.actorAccountId,
          data: { factorId: f.id, type: f.type, reason: 'The request type changed.' },
        });
      }
    }
    // One statement: it moves the check and clears the mark only if still nobody has answered.
    const moved = await retypeCheck(check.id, to, mapping.category, now);
    await reconcileQuietly(check.id, { closeConfirmations: true, policy });
    console.log(`Request type changed check=${check.id} moved=${moved}`);
  }
  await setClassificationType(change.issueId, to, mapping.category, now);
}
