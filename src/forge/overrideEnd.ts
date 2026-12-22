// Every way a live override ends without being used (D86, D88): its time is up, or the request or
// its check changed. Each end is one conditional UPDATE that shuts the gate, then one ledger entry.
// Only the caller whose UPDATE changed the row writes the entry; the sweep adds one a crash lost.
import {
  currentStatus,
  isLiveOverride,
  overrideData,
  overrideIds,
  type Override,
  type VoidReason,
} from '../core/override';
import type { JsonObject } from '../core/ledger';
import { deleteOverrideReason } from './kvs/override';
import { describeError, isMissingTable } from './sql/db';
import { writeLedger } from './sql/ledger';
import { endOverride, failAsk, listOverrides } from './sql/overrides';
import { getCheckByIssue, readChangeMarks, type Check } from './sql/records';

export async function writeOverrideEntry(
  o: Pick<Override, 'checkId'>,
  issueId: string | null,
  entry: {
    eventId: string;
    eventType: string;
    actorAccountId: string | null;
    data: JsonObject;
  },
): Promise<void> {
  await writeLedger({ ...entry, checkId: o.checkId, issueId });
}

/** The reason is only for the approver. Left behind, it goes after a day anyway. */
export async function forgetReason(overrideId: string): Promise<void> {
  try {
    await deleteOverrideReason(overrideId);
  } catch (error) {
    console.warn(`Override reason not deleted override=${overrideId}: ${describeError(error)}`);
  }
}

async function voidOne(
  o: Override,
  issueId: string,
  reason: VoidReason,
  actorAccountId: string | null,
  nowMs: number,
): Promise<boolean> {
  if (!(await endOverride(o.id, 'void', nowMs))) return false;
  await writeOverrideEntry(o, issueId, {
    eventId: overrideIds.voided(o.id),
    eventType: 'override.voided',
    actorAccountId,
    data: { ...overrideData(o), was: o.status, reason },
  });
  await forgetReason(o.id);
  console.log(`Override ended check=${o.checkId} override=${o.id} reason=${reason}`);
  return true;
}

/**
 * Ends every live override of a check for good, even if the change is undone later (question 5).
 * Before v012 has run there is no table, and so nothing to end.
 */
export async function voidOverrides(
  check: { id: string; issueId: string },
  reason: VoidReason,
  actorAccountId: string | null,
): Promise<number> {
  let rows: Override[];
  try {
    rows = await listOverrides(check.id);
  } catch (error) {
    if (isMissingTable(error)) return 0;
    throw error;
  }
  let ended = 0;
  for (const o of rows) {
    if (!isLiveOverride(o.status)) continue;
    if (await voidOne(o, check.issueId, reason, actorAccountId, Date.now())) ended += 1;
  }
  return ended;
}

/** The same, by the request, for a job that knows only its issue. */
export async function voidOverridesOfIssue(
  issueId: string,
  reason: VoidReason,
  actorAccountId: string | null,
): Promise<void> {
  const check = await getCheckByIssue(issueId);
  if (check) await voidOverrides(check, reason, actorAccountId);
}

/** What ended an override the events may have missed, from the rows as they are now. */
async function mismatch(check: Check, o: Override): Promise<VoidReason | null> {
  if (check.status !== 'open') return 'check_closed';
  if (check.requestTypeId !== o.requestTypeId) return 'type_changed';
  if (check.subjectAccountId !== o.subjectAccountId) return 'reporter_changed';
  const marks = await readChangeMarks(check.id);
  if (marks.typeAtMs !== null) return 'type_changed';
  return marks.reporterAtMs !== null ? 'reporter_changed' : null;
}

/**
 * Brings a check's overrides up to date: those past their time end as expired, an ask a crash cut
 * off fails, and one the request has moved away from is voided. It can only shut the gate. Returns
 * the rows as they are afterwards.
 */
export async function settleOverrides(check: Check, rows: Override[]): Promise<Override[]> {
  let changed = false;
  for (const o of rows) {
    if (!isLiveOverride(o.status)) continue;
    const now = Date.now();
    const status = currentStatus(o, now);
    if (status === 'failed') {
      if (await failAsk(o.id, now)) {
        changed = true;
        await writeOverrideEntry(o, check.issueId, {
          eventId: overrideIds.failed(o.id),
          eventType: 'override.failed',
          actorAccountId: null,
          data: { ...overrideData(o), step: 'interrupted' },
        });
        await forgetReason(o.id);
      }
      continue;
    }
    if (status === 'expired') {
      if (await endOverride(o.id, 'expired', now)) {
        changed = true;
        await writeOverrideEntry(o, check.issueId, {
          eventId: overrideIds.expired(o.id),
          eventType: 'override.expired',
          actorAccountId: null,
          data: { ...overrideData(o), was: o.status },
        });
        await forgetReason(o.id);
      }
      continue;
    }
    const reason = await mismatch(check, o);
    if (reason && (await voidOne(o, check.issueId, reason, null, now))) changed = true;
  }
  return changed ? listOverrides(check.id) : rows;
}
