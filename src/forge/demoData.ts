// Step 12's live demo (PLAN.md "Load demo data" and judge mode; D68), run from the admin page
// as the admin who clicks, one step per call so each stays well inside a resolver's time:
// people, then directory rows, then each scenario, lockout first. One call removes it all.
// Fictional data only. Logs carry ids and counts, never names, emails or numbers.
import { randomBytes, randomUUID } from 'crypto';
import {
  allowedDemoAccounts,
  DEMO_PEOPLE,
  DEMO_SCENARIOS,
  DEMO_TEXT,
  demoDirectoryRows,
  demoRaiseRefusedText,
  pickRequestType,
  type DemoDirectoryRow,
  type ScenarioKey,
} from '../core/demoData';
import { directoryChanges, type DirectorySource } from '../core/directory';
import { encryptPhone, hashPhone, maskPhone, normalisePhone } from '../core/phone';
import type { Policy } from '../core/policy';
import { assessRequest } from './assess';
import { isFailure, type ActionResponse } from './contracts';
import { removeWhileLocked, writeLedgeredRow } from './directory';
import {
  createCustomerAsUser,
  deleteIssueAsUser,
  postAddCustomer,
  raiseDemoRequest,
  setDescriptionAsUser,
} from './jira';
import {
  addDemoIssue,
  clearSnapshots,
  getDemoIssues,
  getDemoPeople,
  getDemoSeat,
  getSnapshots,
  keepDemoIssues,
  type DemoIssue,
  putDemoPeople,
  putDemoSeat,
  putSnapshots,
} from './kvs/demo';
import { releaseImportLock, takeImportLock } from './kvs/directory';
import { startDemoOwnerCheck } from './ownerCheck';
import { getPhoneKeys, isCodeKeyPresent, MISSING_KEY_MESSAGE } from './secrets';
import { describeError } from './sql/db';
import { deleteDemoChecks, listDemoChecks, markCheckDemo, type DemoCheckRefs } from './sql/demo';
import { getStoredDirectoryRow, type StoredDirectoryRow } from './sql/directory';
import { writeLedger } from './sql/ledger';

type Tone = 'success' | 'information' | 'warning' | 'error';

const ok = (message: string, tone: Tone = 'success'): ActionResponse => ({
  ok: true,
  tone,
  message,
});
const refuse = (message: string): ActionResponse => ({ ok: false, tone: 'error', message });

function mappedTypes(policy: Policy) {
  return Object.values(policy.mappings);
}

/** Step 1: the eight fictional customers, created as the admin, reused on a second run. */
export async function setupDemoPeople(
  policy: Policy,
  adminId: string | null,
): Promise<ActionResponse> {
  const mapped = mappedTypes(policy);
  if (mapped.length === 0) return refuse(DEMO_TEXT.noMapping);
  const people = await getDemoPeople();
  let created = 0;
  let reused = 0;
  const skipped: string[] = [];
  for (const p of DEMO_PEOPLE) {
    if (people[p.key]) {
      reused += 1;
      continue;
    }
    const r = await createCustomerAsUser(p.email, p.displayName);
    if (r.kind === 'created') {
      people[p.key] = r.accountId;
      created += 1;
    } else {
      // The address has an account Countersign didn't record: it isn't used (never guessed).
      skipped.push(p.displayName);
    }
  }
  await putDemoPeople(people);
  // Each person must be a customer of the desks the scenarios use.
  const desks = [...new Set(mapped.map((m) => m.serviceDeskId))];
  for (const id of Object.values(people)) {
    for (const desk of desks) {
      const added = await postAddCustomer(desk, id);
      if (added.status >= 300)
        console.warn(`Demo customer not added to desk status=${added.status}`);
    }
  }
  await writeLedger({
    eventId: `demo.people_ready:${randomUUID()}`,
    checkId: null,
    issueId: null,
    eventType: 'demo.people_ready',
    actorAccountId: adminId,
    data: { created, reused, skipped: skipped.length },
  });
  console.log(`Demo people created=${created} reused=${reused} skipped=${skipped.length}`);
  return ok(
    `Demo people ready: ${created} created, ${reused} already there${skipped.length > 0 ? `; skipped (an account with that address already exists and wasn't made here): ${skipped.join(', ')}` : ''}.`,
    skipped.length > 0 ? 'warning' : 'success',
  );
}

function peopleMap(people: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(people));
}

/**
 * Step 2: the directory rows. Each overwritten row is snapshotted first, as stored (encrypted
 * values only); an account with no row is recorded as none, so the removal deletes it. A row that
 * is already the demo's keeps its first snapshot, and one that isn't is snapshotted again, so an
 * import made since the last load is what the removal restores (audit C13). Only the people, the
 * judge and a picked seat are ever written (M).
 */
export async function setupDemoDirectory(
  adminId: string,
  seatId: string | null,
  nowMs: number,
): Promise<ActionResponse> {
  if (!isCodeKeyPresent()) return refuse(MISSING_KEY_MESSAGE);
  const people = peopleMap(await getDemoPeople());
  const rows = demoDirectoryRows({ peopleIds: people, judgeId: adminId, seatId, nowMs });
  const allowed = allowedDemoAccounts({ peopleIds: people, judgeId: adminId, seatId });
  if (rows.some((r) => !allowed.has(r.accountId))) {
    return refuse('The demo setup refused to write a row for an account it does not own.');
  }
  const owner = `demo:${randomUUID()}`;
  if (!(await takeImportLock(owner, nowMs))) return refuse(DEMO_TEXT.importRunning);
  try {
    const snapshots = await getSnapshots();
    for (const r of rows) {
      const row = await getStoredDirectoryRow(r.accountId);
      if (row?.source !== 'demo') snapshots[r.accountId] = row;
      else if (!(r.accountId in snapshots)) snapshots[r.accountId] = null;
    }
    await putSnapshots(snapshots);
    await putDemoSeat(seatId && seatId !== adminId ? seatId : null);
    const keys = getPhoneKeys();
    const runId = `demo-${nowMs}`;
    for (const r of rows) await writeDemoRow(r, keys, runId, adminId);
  } finally {
    await releaseImportLock(owner);
  }
  console.log(`Demo directory rows=${rows.length}`);
  return ok(`Directory rows written for ${rows.length} people, including you.`);
}

async function writeDemoRow(
  r: DemoDirectoryRow,
  keys: ReturnType<typeof getPhoneKeys>,
  runId: string,
  adminId: string,
): Promise<void> {
  const phone = normalisePhone(r.phone);
  if (!phone.ok) throw new Error('Demo number is not valid');
  const before = await getStoredDirectoryRow(r.accountId);
  const phoneHash = hashPhone(keys.hash, phone.e164);
  const after = {
    managerAccountId: r.managerAccountId,
    phoneHash,
    phoneMasked: maskPhone(phone.e164),
    privileged: r.privileged,
  };
  await writeLedgeredRow(
    {
      accountId: r.accountId,
      managerAccountId: r.managerAccountId,
      phoneEnc: encryptPhone(keys.encrypt, r.accountId, phone.e164, randomBytes),
      phoneMasked: maskPhone(phone.e164),
      phoneHash,
      privileged: r.privileged,
      managerSetAtMs: null,
      phoneSetAtMs: r.phoneSetAtMs,
      changes: directoryChanges(before, after),
    },
    'demo',
    runId,
    adminId,
  );
}

/**
 * Step 3: one scenario: the request raised as the app, the check at once, marked demo. The created
 * event is Countersign's own, so the trigger ignores it: the assess call below makes the check.
 * It is scored as raised by the admin who clicked, which is who asked for it.
 */
export async function setupDemoScenario(
  policy: Policy,
  adminId: string,
  key: ScenarioKey,
): Promise<ActionResponse> {
  const scenario = DEMO_SCENARIOS.find((s) => s.key === key);
  if (!scenario) return refuse('No such demo scenario.');
  const type = pickRequestType(mappedTypes(policy), scenario.categories);
  if (!type) return refuse(DEMO_TEXT.noMapping);
  if (scenario.sendOwnerCheck && !policy.confirmation) return refuse(DEMO_TEXT.noConfirmation);
  const people = await getDemoPeople();
  const subject =
    scenario.subject === 'seat' ? ((await getDemoSeat()) ?? adminId) : people[scenario.subject];
  if (!subject) return refuse('Create the demo people first.');
  const created = await raiseDemoRequest({
    serviceDeskId: type.serviceDeskId,
    requestTypeId: type.requestTypeId,
    onBehalfOf: subject,
    summary: scenario.summary,
    description: scenario.description,
    field: DEMO_TEXT.requiredField,
  });
  if ('refused' in created) return refuse(demoRaiseRefusedText(scenario.title, created.refused));
  const issue = { id: created.issueId, key: created.issueKey };
  // The list first: assess, here or from the trigger, marks the check demo from it.
  await addDemoIssue({ issueId: issue.id, issueKey: issue.key, scenario: key });
  // D76: a type without a description field gets the scenario text by an edit, before assess
  // reads it for the cue signals. A failed edit leaves the scenario without them, and says so.
  const text = created.descriptionSent
    ? 'raised'
    : await addScenarioText(issue.key, scenario.description);
  await assessRequest(policy, {
    issueId: issue.id,
    issueKey: issue.key,
    source: 'manual',
    reporterAtCreation: subject,
    demoRaisedBy: adminId,
    typeChanged: false,
    removedTypeIds: [],
  });
  await markCheckDemo(issue.id);
  await writeLedger({
    eventId: `demo.scenario_created:${issue.id}`,
    checkId: null,
    issueId: issue.id,
    eventType: 'demo.scenario_created',
    actorAccountId: adminId,
    data: { scenario: key, issueKey: issue.key },
  });
  let note = '';
  if (scenario.sendOwnerCheck) {
    const ids = (await getDemoIssues()).map((i) => i.issueId);
    const sent = await startDemoOwnerCheck(issue, ids);
    note =
      !isFailure(sent) && sent.ok
        ? ' The owner check is in your help center: open it and press "This wasn\'t me".'
        : ` The owner check was not sent: ${isFailure(sent) ? sent.error : sent.message}`;
  }
  console.log(`Demo scenario created scenario=${key} issue=${issue.id} text=${text}`);
  const missing = text === 'missing' ? ` ${DEMO_TEXT.textMissing}` : '';
  return ok(`${scenario.title}: ${issue.key}.${note}${missing}`, missing ? 'warning' : 'success');
}

/** Sets the scenario text as the description (D76). Logs Jira's status only, never the text. */
async function addScenarioText(
  issueKey: string,
  description: string,
): Promise<'edited' | 'missing'> {
  let status: number | string;
  try {
    status = await setDescriptionAsUser(issueKey, [description]);
    if (status === 204 || status === 200) return 'edited';
  } catch {
    status = 'error';
  }
  console.warn(`Demo description not set status=${status}`);
  return 'missing';
}

/**
 * The demo checks removal may delete: those whose request was deleted, or that belong to no
 * listed request. A check whose request could not be deleted stays, and stays demo (M).
 */
export function removableChecks(
  refs: DemoCheckRefs,
  keptIssueIds: ReadonlySet<string>,
): DemoCheckRefs {
  const keep = refs.checkIds.map((_, i) => keptIssueIds.has(refs.issueIds[i] ?? ''));
  const checkIds = refs.checkIds.filter((_, i) => !keep[i]);
  const byCheck = refs.confirmationsByCheck ?? {};
  return {
    checkIds,
    issueIds: refs.issueIds.filter((_, i) => !keep[i]),
    confirmationKeys: checkIds.flatMap((id) => byCheck[id] ?? []),
    confirmationsByCheck: Object.fromEntries(checkIds.map((id) => [id, byCheck[id] ?? []])),
  };
}

async function deleteOrList(key: string, left: string[]): Promise<boolean> {
  try {
    if (await deleteIssueAsUser(key)) return true;
  } catch (error) {
    console.warn(`Demo issue not deleted: ${describeError(error)}`);
  }
  left.push(key);
  return false;
}

interface DemoRowsRemoved {
  restored: number;
  removed: number;
  /** Rows an import has written since: no longer the demo's, so left alone. */
  leftAsImported: number;
}

/**
 * The directory rows, under the import lock, so no import can write a real row between the check
 * and the change. Only a row the demo still owns is restored or deleted (audit C13, M). Null when
 * an import holds the lock.
 */
async function removeDemoRows(adminId: string | null): Promise<DemoRowsRemoved | null> {
  const owner = `demo-remove:${randomUUID()}`;
  if (!(await takeImportLock(owner, Date.now()))) return null;
  try {
    const out: DemoRowsRemoved = { restored: 0, removed: 0, leftAsImported: 0 };
    for (const [accountId, snapshot] of Object.entries(await getSnapshots())) {
      const current = await getStoredDirectoryRow(accountId);
      if (!current) continue;
      if (current.source !== 'demo') {
        out.leftAsImported += 1;
      } else if (snapshot) {
        await restoreRow(snapshot, adminId);
        out.restored += 1;
      } else if ((await removeWhileLocked(accountId, adminId)) === 'removed') {
        out.removed += 1;
      }
    }
    await clearSnapshots();
    return out;
  } finally {
    await releaseImportLock(owner);
  }
}

/**
 * One button removes it all: the directory rows (restored from their snapshots, or removed), the
 * scenario requests and their confirmation requests, the demo checks' rows, and the KVS lists.
 * The rows go first, so a running import refuses the whole removal before anything has changed,
 * and the lock isn't held during the slow Jira deletes. The ledger keeps its entries. The demo
 * accounts stay on the site.
 */
export async function removeDemoData(adminId: string | null): Promise<ActionResponse> {
  const rows = await removeDemoRows(adminId);
  if (!rows) return refuse(DEMO_TEXT.importRunning);
  const { restored, removed, leftAsImported } = rows;
  const issues = await getDemoIssues();
  const left: string[] = [];
  const kept: DemoIssue[] = [];
  let deleted = 0;
  // The scenario requests first: one that can't be deleted stays listed, so a later event on it
  // is still assessed as demo, and its check and confirmation stay with it.
  for (const issue of issues) {
    if (await deleteOrList(issue.issueKey, left)) deleted += 1;
    else kept.push(issue);
  }
  const refs = removableChecks(await listDemoChecks(), new Set(kept.map((i) => i.issueId)));
  for (const key of new Set(refs.confirmationKeys)) {
    if (await deleteOrList(key, left)) deleted += 1;
  }
  const checks = await deleteDemoChecks(refs);
  await keepDemoIssues(kept);
  if (kept.length === 0) await putDemoSeat(null);
  await writeLedger({
    eventId: `demo.removed:${randomUUID()}`,
    checkId: null,
    issueId: null,
    eventType: 'demo.removed',
    actorAccountId: adminId,
    data: {
      issuesDeleted: deleted,
      issuesLeft: left.length,
      scenariosKept: kept.length,
      checks,
      rowsRestored: restored,
      rowsRemoved: removed,
      rowsLeftAsImported: leftAsImported,
    },
  });
  console.log(
    `Demo removed issues=${deleted} left=${left.length} kept=${kept.length} checks=${checks} restored=${restored} removed=${removed} leftAsImported=${leftAsImported}`,
  );
  return ok(
    `Demo data removed: ${deleted} requests, ${checks} checks; ${restored} directory rows restored and ${removed} removed.${leftAsImported > 0 ? ` ${leftAsImported} ${leftAsImported === 1 ? 'row' : 'rows'} imported since then left as imported.` : ''}${left.length > 0 ? ` Not deleted: ${left.join(', ')}. ${DEMO_TEXT.keptDemo}` : ''} ${DEMO_TEXT.accountsStay}`,
    left.length > 0 ? 'warning' : 'success',
  );
}

async function restoreRow(s: StoredDirectoryRow, adminId: string | null): Promise<void> {
  const current = await getStoredDirectoryRow(s.accountId);
  await writeLedgeredRow(
    {
      accountId: s.accountId,
      managerAccountId: s.managerAccountId,
      phoneEnc: s.phoneEnc,
      phoneMasked: s.phoneMasked,
      phoneHash: s.phoneHash,
      privileged: s.privileged,
      managerSetAtMs: s.managerSetAtMs,
      phoneSetAtMs: s.phoneSetAtMs,
      changes: directoryChanges(current, s),
    },
    (s.source === 'demo' ? 'demo' : 'csv') as DirectorySource,
    `demo-restore-${Date.now()}`,
    adminId,
  );
}

export interface DemoStatus {
  people: number;
  scenarios: { scenario: string; issueKey: string }[];
  seatIsJudge: boolean;
}

export async function demoStatus(): Promise<DemoStatus> {
  const [people, issues, seat] = await Promise.all([
    getDemoPeople(),
    getDemoIssues(),
    getDemoSeat(),
  ]);
  return {
    people: Object.keys(people).length,
    scenarios: issues.map((i) => ({ scenario: i.scenario, issueKey: i.issueKey })),
    seatIsJudge: seat === null,
  };
}
