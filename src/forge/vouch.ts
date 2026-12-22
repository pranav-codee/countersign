// The teammate vouch on the server (PHASE3-PLAN section 6, D60). The shortlist is read from the
// Teamwork Graph as the viewing agent (the graph has no app identity), so it runs only from the
// agent panel's resolver. The send builds the shortlist again, refuses a pick that isn't on it,
// then runs step 4's delivery (approval.ts) with type teammate_vouch. Logs carry ids, counts and
// timings only; the ledger keeps the teammate as a people ref (D39), never a name.
import { SETUP_PAGE_NAME } from '../core/adminPages';
import { canSendVouch, otherApproverIds } from '../core/approval';
import { GRAPH_UNAVAILABLE_TEXT } from '../core/graph';
import { buildShortlist, type ShortlistTeam, type ShortlistView } from '../core/vouch';
import { VOUCH_TYPE } from '../core/types';
import { fail, guardVerifier, PANEL_ORIGIN, withReconcile, type ActionOrigin } from './actions';
import { deliverApproval, ledgerRefusal, requestCreator } from './approval';
import { callbackAgentIds } from './callbacks';
import type { ActionResponse } from './contracts';
import { membersOfTeam, teamsOfUser } from './graph';
import { getAppAccountId } from './jira';
import { getPolicy } from './kvs/store';
import { isMigrationPending } from './schema';
import { describeError, isDuplicateKey } from './sql/db';
import { getDirectoryEntry } from './sql/directory';
import { FACTOR_STATUS_WIDTH_MIGRATION } from './sql/migrations';
import { getCheckByIssue, listFactors, type Check, type Factor } from './sql/records';
import { UPGRADE_PENDING_ACTION_TEXT } from '../core/panelView';

async function appAccountIdOrNull(): Promise<string | null> {
  try {
    return await getAppAccountId();
  } catch (error) {
    console.warn(`Vouch: app account unreadable: ${describeError(error)}`);
    return null;
  }
}

/** The requester's teams with their members, as this agent can see them; or an error code. */
async function readTeams(
  subject: string,
): Promise<{ ok: true; teams: ShortlistTeam[] } | { ok: false; code: string }> {
  const teams = await teamsOfUser(subject);
  if (!teams.ok) return { ok: false, code: teams.code };
  const out: ShortlistTeam[] = [];
  for (const team of teams.value) {
    const members = await membersOfTeam(team.ari);
    if (!members.ok) return { ok: false, code: members.code };
    out.push({ ari: team.ari, name: team.name, members: members.value });
  }
  return { ok: true, teams: out };
}

interface ShortlistInputs {
  check: Check;
  viewerId: string | null;
  factors: readonly Factor[];
  creatorId: string | null;
}

/** The shortlist for this check and viewer. Fails closed: an unreadable graph is "unavailable". */
export async function shortlistFor(i: ShortlistInputs): Promise<ShortlistView> {
  const subject = i.check.subjectAccountId;
  if (!subject) return { state: 'no_teams' };
  const started = Date.now();
  const read = await readTeams(subject);
  if (!read.ok) {
    console.warn(`Vouch shortlist unavailable check=${i.check.id} code=${read.code}`);
    return { state: 'unavailable', code: read.code };
  }
  if (read.teams.length === 0) return { state: 'no_teams' };
  const entry = await getDirectoryEntry(subject);
  const candidates = buildShortlist(read.teams, {
    subjectAccountId: subject,
    viewerAccountId: i.viewerId,
    managerOnFile: entry?.managerAccountId ?? null,
    managerApproverIds: i.factors
      .filter((f) => f.type === 'manager_approval' && f.approverAccountId)
      .map((f) => f.approverAccountId as string),
    callbackAgentIds: await callbackAgentIds(i.check.id),
    requestCreatorId: i.creatorId,
    appAccountId: await appAccountIdOrNull(),
  });
  console.log(
    `Vouch shortlist check=${i.check.id} teams=${read.teams.length} candidates=${candidates.length} ms=${Date.now() - started}`,
  );
  return candidates.length === 0
    ? { state: 'empty', teams: read.teams.length }
    : { state: 'ready', candidates, teams: read.teams.length };
}

/** The agent panel's shortlist read. */
export async function getVouchShortlist(
  issue: { id: string; key: string },
  viewerId: string | null,
): Promise<ShortlistView | { error: string }> {
  const check = await getCheckByIssue(issue.id);
  if (!check) return { error: 'There is no check on this request.' };
  const factors = await listFactors(check.id);
  let creatorId: string | null;
  try {
    creatorId = await requestCreator(issue.key);
  } catch (error) {
    console.warn(`Vouch shortlist: creator unreadable check=${check.id}: ${describeError(error)}`);
    return { error: "Countersign couldn't read who raised this request. Try again." };
  }
  return shortlistFor({ check, viewerId, factors, creatorId });
}

/**
 * Sends a vouch request to the chosen teammate. The pick is checked against the shortlist the
 * server builds now, as this agent; then step 4's rules plus D60's; then step 4's delivery.
 */
export async function sendTeammateVouch(
  issue: { id: string; key: string },
  callerId: string | null,
  pick: unknown,
  origin: ActionOrigin = PANEL_ORIGIN,
): Promise<ActionResponse> {
  if (await isMigrationPending(FACTOR_STATUS_WIDTH_MIGRATION)) {
    return { error: UPGRADE_PENDING_ACTION_TEXT };
  }
  const check = await getCheckByIssue(issue.id);
  if (!check) return fail('Countersign has not assessed this request yet. Refresh in a moment.');
  const refused = await guardVerifier(check, callerId, issue.key, 'send_teammate_vouch', origin);
  if (refused) return refused;
  return withReconcile(check, callerId, () => send(check, issue, callerId, pick, origin));
}

async function send(
  check: Check,
  issue: { id: string; key: string },
  callerId: string | null,
  pick: unknown,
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
  const factors = await listFactors(check.id);
  let creatorId: string | null;
  try {
    creatorId = await requestCreator(issue.key);
  } catch (error) {
    console.warn(`Vouch: creator unreadable check=${check.id}: ${describeError(error)}`);
    return fail(
      "Countersign couldn't read who raised this request, so it can't check who may vouch. Try again.",
    );
  }
  const view = await shortlistFor({ check, viewerId: callerId, factors, creatorId });
  if (view.state === 'unavailable') return fail(GRAPH_UNAVAILABLE_TEXT);
  const shortlist = view.state === 'ready' ? view.candidates : [];
  const pickId = typeof pick === 'string' && pick.length <= 128 ? pick : null;
  const entry = subject ? await getDirectoryEntry(subject) : null;
  const verdict = canSendVouch({
    agentAccountId: callerId,
    subjectAccountId: subject,
    pickAccountId: pickId,
    shortlist: shortlist.map((c) => c.accountId),
    managerOnFile: entry?.managerAccountId ?? null,
    requestCreatorId: creatorId,
    callbackAgentIds: await callbackAgentIds(check.id),
    otherApproverIds: otherApproverIds(VOUCH_TYPE, factors),
    checkStatus: check.status,
    factors,
  });
  if (!verdict.ok) {
    if (verdict.reason !== 'no_pick') {
      await ledgerRefusal(check, callerId, 'send', verdict.reason, VOUCH_TYPE, origin);
    }
    return fail(verdict.message);
  }
  if (!subject) return fail('This check has no recorded requester.');
  const chosen = shortlist.find((c) => c.accountId === verdict.approverAccountId);
  try {
    return await deliverApproval({
      check,
      issue,
      callerId,
      origin,
      policy,
      confirmation: policy.confirmation,
      started,
      type: VOUCH_TYPE,
      subject,
      approverAccountId: verdict.approverAccountId,
      slot: verdict.slot,
      callbackOffered: !!entry?.phoneHash,
      sentData: {
        sharedTeams: chosen?.sharedTeams ?? 0,
        shortlistSize: shortlist.length,
      },
    });
  } catch (error) {
    if (isDuplicateKey(error))
      return fail('Someone else just sent a vouch request. Refresh the panel.');
    throw error;
  }
}
