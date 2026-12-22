// Teamwork Graph (PHASE3-PLAN section 6; P11): ARIs, the two curated queries, and reading their
// answers. Pure; src/forge/graph.ts makes the calls, always as the user (the graph has no app
// identity). Answers are permission-filtered per viewer, so two agents can see different teams.

export const MAX_TEAMS = 5;
export const MAX_MEMBERS_PER_TEAM = 25;

const USER_ARI_PREFIX = 'ari:cloud:identity::user/';

export function userAri(accountId: string): string {
  return `${USER_ARI_PREFIX}${accountId}`;
}

/** The account id inside a user ARI, or null for anything else. */
export function accountIdFromAri(ari: unknown): string | null {
  if (typeof ari !== 'string' || !ari.startsWith(USER_ARI_PREFIX)) return null;
  const id = ari.slice(USER_ARI_PREFIX.length);
  return /^[A-Za-z0-9:_-]{1,128}$/.test(id) ? id : null;
}

export function isTeamAri(ari: unknown): ari is string {
  return typeof ari === 'string' && /^ari:cloud:identity::team\/[A-Za-z0-9:_-]{1,128}$/.test(ari);
}

export const TEAMS_QUERY = `query countersign_userTeams($userId: ID!, $first: Int) {
  atlassianUserInTeams(userId: $userId, first: $first) {
    edges { node { __typename ... on AtlassianTeam { id displayName } } }
  }
}`;

export const MEMBERS_QUERY = `query countersign_teamMembers($teamAri: ID!, $first: Int) {
  atlassianTeamMembers(teamAri: $teamAri, first: $first) {
    edges { node { __typename ... on AtlassianUser { id } } }
  }
}`;

export interface GraphTeam {
  ari: string;
  name: string;
}

function edgesOf(data: unknown, field: string): unknown[] | null {
  if (typeof data !== 'object' || data === null) return null;
  const conn = (data as Record<string, unknown>)[field];
  if (typeof conn !== 'object' || conn === null) return null;
  const edges = (conn as Record<string, unknown>).edges;
  return Array.isArray(edges) ? edges : null;
}

function nodeOf(edge: unknown): Record<string, unknown> | null {
  if (typeof edge !== 'object' || edge === null) return null;
  const node = (edge as Record<string, unknown>).node;
  return typeof node === 'object' && node !== null ? (node as Record<string, unknown>) : null;
}

/** At most MAX_TEAMS teams, in the graph's order (most recently updated first). */
export function readTeams(data: unknown): GraphTeam[] | null {
  const edges = edgesOf(data, 'atlassianUserInTeams');
  if (!edges) return null;
  const teams: GraphTeam[] = [];
  for (const edge of edges) {
    const node = nodeOf(edge);
    if (!node || !isTeamAri(node.id)) continue;
    if (teams.some((t) => t.ari === node.id)) continue;
    const name = typeof node.displayName === 'string' ? node.displayName.slice(0, 80) : '';
    teams.push({ ari: node.id, name: name || 'Unnamed team' });
    if (teams.length >= MAX_TEAMS) break;
  }
  return teams;
}

/** At most MAX_MEMBERS_PER_TEAM account ids. */
export function readMembers(data: unknown): string[] | null {
  const edges = edgesOf(data, 'atlassianTeamMembers');
  if (!edges) return null;
  const ids: string[] = [];
  for (const edge of edges) {
    const id = accountIdFromAri(nodeOf(edge)?.id);
    if (id && !ids.includes(id)) ids.push(id);
    if (ids.length >= MAX_MEMBERS_PER_TEAM) break;
  }
  return ids;
}

export type GraphErrorCode = 'no_scope' | 'forbidden' | 'unavailable' | 'bad_response';

/** An HTTP status and GraphQL error count, as a code the panel and logs can show. */
export function graphErrorCode(status: number, errors: number): GraphErrorCode | null {
  if (status === 401) return 'no_scope';
  if (status === 403) return 'forbidden';
  if (status < 200 || status >= 300) return 'unavailable';
  return errors > 0 ? 'unavailable' : null;
}

/** F4: the text the vouch shows when the graph can't be read on this site. */
export const GRAPH_UNAVAILABLE_TEXT =
  "The Teamwork Graph isn't available on this site, so the teammate shortlist can't be shown.";
