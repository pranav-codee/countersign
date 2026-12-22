// Teamwork Graph calls (PHASE3-PLAN section 6, P11). Always as the user: Forge apps can't call the
// graph as the app (requestTeamworkGraph page), so these run only from the agent panel's
// resolver. Logs carry counts, timings and error codes, never names or ids.
import { asUser } from '@forge/api';
import {
  graphErrorCode,
  MAX_MEMBERS_PER_TEAM,
  MAX_TEAMS,
  MEMBERS_QUERY,
  readMembers,
  readTeams,
  TEAMS_QUERY,
  userAri,
  type GraphErrorCode,
  type GraphTeam,
} from '../core/graph';
import { rethrowIfConsentNeeded } from './context';

export type GraphResult<T> =
  | { ok: true; value: T; ms: number }
  | { ok: false; code: GraphErrorCode; status: number | null; ms: number };

async function run<T>(
  what: string,
  query: string,
  variables: Record<string, unknown>,
  read: (data: unknown) => T | null,
): Promise<GraphResult<T>> {
  const started = Date.now();
  try {
    const response = await asUser().requestTeamworkGraph(query, variables);
    const text = await response.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
    const record =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const errors = Array.isArray(record.errors) ? record.errors.length : 0;
    const code = graphErrorCode(response.status, errors);
    const ms = Date.now() - started;
    if (code) {
      console.warn(
        `Teamwork Graph ${what} failed status=${response.status} errors=${errors} code=${code} ms=${ms}`,
      );
      return { ok: false, code, status: response.status, ms };
    }
    const value = read(record.data);
    if (value === null) {
      console.warn(`Teamwork Graph ${what} answered in an unexpected shape ms=${ms}`);
      return { ok: false, code: 'bad_response', status: response.status, ms };
    }
    return { ok: true, value, ms };
  } catch (error) {
    rethrowIfConsentNeeded(error);
    const ms = Date.now() - started;
    console.warn(`Teamwork Graph ${what} threw ms=${ms}`);
    return { ok: false, code: 'unavailable', status: null, ms };
  }
}

/** The subject's teams, most recently updated first, at most MAX_TEAMS. */
export function teamsOfUser(accountId: string): Promise<GraphResult<GraphTeam[]>> {
  return run('teams', TEAMS_QUERY, { userId: userAri(accountId), first: MAX_TEAMS }, readTeams);
}

/** A team's members as account ids, at most MAX_MEMBERS_PER_TEAM. */
export function membersOfTeam(teamAri: string): Promise<GraphResult<string[]>> {
  return run('members', MEMBERS_QUERY, { teamAri, first: MAX_MEMBERS_PER_TEAM }, readMembers);
}
