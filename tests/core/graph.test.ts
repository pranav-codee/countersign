// The Teamwork Graph helpers: ARIs, the caps (5 teams, 25 members) and error codes.
import { describe, expect, it } from 'vitest';
import {
  accountIdFromAri,
  graphErrorCode,
  isTeamAri,
  MAX_MEMBERS_PER_TEAM,
  MAX_TEAMS,
  readMembers,
  readTeams,
  userAri,
} from '../../src/core/graph';

const team = (n: number, name: unknown = `Team ${n}`) => ({
  node: { __typename: 'AtlassianTeam', id: `ari:cloud:identity::team/t${n}`, displayName: name },
});
const user = (id: string) => ({
  node: { __typename: 'AtlassianUser', id: `ari:cloud:identity::user/${id}` },
});

describe('ARIs', () => {
  it('round-trips a user ARI', () => {
    expect(accountIdFromAri(userAri('712020:abc-def'))).toBe('712020:abc-def');
  });

  it('rejects other ARIs and junk', () => {
    expect(accountIdFromAri('ari:cloud:identity::team/t1')).toBeNull();
    expect(accountIdFromAri('ari:cloud:identity::user/a b')).toBeNull();
    expect(accountIdFromAri(42)).toBeNull();
    expect(isTeamAri('ari:cloud:identity::team/t1')).toBe(true);
    expect(isTeamAri('ari:cloud:identity::user/u1')).toBe(false);
  });
});

describe('readTeams', () => {
  it(`keeps at most ${MAX_TEAMS} teams, deduplicated, in order`, () => {
    const edges = [team(1), team(1), ...Array.from({ length: 8 }, (_, i) => team(i + 2))];
    const teams = readTeams({ atlassianUserInTeams: { edges } });
    expect(teams).toHaveLength(MAX_TEAMS);
    expect(teams?.[0]).toEqual({ ari: 'ari:cloud:identity::team/t1', name: 'Team 1' });
    expect(new Set(teams?.map((t) => t.ari)).size).toBe(MAX_TEAMS);
  });

  it('names an unnamed team and skips nodes that are not teams', () => {
    const teams = readTeams({ atlassianUserInTeams: { edges: [team(1, null), user('u1'), {}] } });
    expect(teams).toEqual([{ ari: 'ari:cloud:identity::team/t1', name: 'Unnamed team' }]);
  });

  it('returns null for an unexpected shape', () => {
    expect(readTeams(null)).toBeNull();
    expect(readTeams({ atlassianUserInTeams: {} })).toBeNull();
  });
});

describe('readMembers', () => {
  it(`keeps at most ${MAX_MEMBERS_PER_TEAM} account ids`, () => {
    const edges = Array.from({ length: 40 }, (_, i) => user(`u${i}`));
    expect(readMembers({ atlassianTeamMembers: { edges } })).toHaveLength(MAX_MEMBERS_PER_TEAM);
  });

  it('drops duplicates and non-users', () => {
    expect(
      readMembers({ atlassianTeamMembers: { edges: [user('u1'), user('u1'), team(1)] } }),
    ).toEqual(['u1']);
  });
});

describe('graphErrorCode', () => {
  it('maps statuses and GraphQL errors', () => {
    expect(graphErrorCode(200, 0)).toBeNull();
    expect(graphErrorCode(200, 1)).toBe('unavailable');
    expect(graphErrorCode(401, 0)).toBe('no_scope');
    expect(graphErrorCode(403, 0)).toBe('forbidden');
    expect(graphErrorCode(500, 0)).toBe('unavailable');
  });
});
