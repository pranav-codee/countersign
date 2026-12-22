// The teammate vouch's shortlist (PHASE3-PLAN 6.1, D60). Pure: src/forge/vouch.ts reads the
// Teamwork Graph as the viewing agent and passes the teams in. The shortlist is everyone in the
// requester's teams (at most 5 teams of 25), minus anyone who may not vouch: the requester, the
// viewer, the manager on file, anyone sent a manager approval, any agent who recorded a callback,
// whoever raised the request, and Countersign's own account. The server builds it again on every send and refuses a pick
// that isn't on it, so the client's list is never trusted.
import { MAX_MEMBERS_PER_TEAM, MAX_TEAMS } from './graph';

export interface ShortlistTeam {
  ari: string;
  name: string;
  members: readonly string[];
}

export interface ShortlistExclusions {
  subjectAccountId: string;
  viewerAccountId: string | null;
  managerOnFile: string | null;
  /** Everyone a manager approval on this check was sent to, whatever its state. */
  managerApproverIds: readonly string[];
  callbackAgentIds: readonly string[];
  requestCreatorId: string | null;
  /** Countersign's own account (D2): it raises requests, and never vouches. */
  appAccountId?: string | null;
}

export interface Candidate {
  accountId: string;
  /** The first shared team's name, in the graph's order (most recently updated first). */
  teamName: string;
  /** How many of the requester's teams (up to 5) this person is in. */
  sharedTeams: number;
}

export function excludedIds(x: ShortlistExclusions): Set<string> {
  const ids = [
    x.subjectAccountId,
    x.viewerAccountId,
    x.managerOnFile,
    x.requestCreatorId,
    x.appAccountId,
    ...x.managerApproverIds,
    ...x.callbackAgentIds,
  ];
  return new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0));
}

/** The shortlist: deduplicated, most shared teams first, then the graph's order. */
export function buildShortlist(
  teams: readonly ShortlistTeam[],
  exclusions: ShortlistExclusions,
): Candidate[] {
  const excluded = excludedIds(exclusions);
  const byId = new Map<string, Candidate & { order: number }>();
  let order = 0;
  for (const team of teams.slice(0, MAX_TEAMS)) {
    for (const id of new Set(team.members.slice(0, MAX_MEMBERS_PER_TEAM))) {
      if (excluded.has(id)) continue;
      const seen = byId.get(id);
      if (seen) seen.sharedTeams += 1;
      else byId.set(id, { accountId: id, teamName: team.name, sharedTeams: 1, order: order++ });
    }
  }
  return [...byId.values()]
    .sort((a, b) => b.sharedTeams - a.sharedTeams || a.order - b.order)
    .map(({ accountId, teamName, sharedTeams }) => ({ accountId, teamName, sharedTeams }));
}

export type ShortlistView =
  | { state: 'ready'; candidates: Candidate[]; teams: number }
  | { state: 'no_teams' }
  | { state: 'empty'; teams: number }
  | { state: 'unavailable'; code: string };

export const VOUCH_TEXT = {
  intro:
    'Ask someone who works with the requester to vouch for them. They answer in their help center, after speaking to the requester over a channel they already trust. It counts as a factor, but not a strong one.',
  noTeams:
    "The requester isn't in any team in Atlassian Teams that you can see, so there's no one to ask.",
  empty:
    "Everyone in the requester's teams is already involved in this request or can't vouch for it, so there's no one else to ask.",
  noSubject: 'This check has no recorded requester, so no vouch request can be sent.',
} as const;
