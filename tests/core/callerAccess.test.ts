// D58: the caller check's decision. Mutation-checked: a chain that let "couldn't ask" through,
// tried the app after a clear "no", or asked read tools for TRANSITION_ISSUES fails here.
import { describe, expect, it } from 'vitest';
import {
  decideAccess,
  needsAppPath,
  PERMISSION_FOR,
  readBulkPermission,
  readMyPermission,
} from '../../src/core/callerAccess';

const yes = { kind: 'answer', allowed: true } as const;
const no = { kind: 'answer', allowed: false } as const;
const down = { kind: 'unavailable', status: 403 } as const;

describe('PERMISSION_FOR (amendment 2)', () => {
  it('asks read tools only whether the caller can see the request', () => {
    expect(PERMISSION_FOR.read).toBe('BROWSE_PROJECTS');
  });
  it('asks write tools what the panel asks', () => {
    expect(PERMISSION_FOR.write).toBe('TRANSITION_ISSUES');
  });
});

describe('decideAccess', () => {
  it('takes the user path when it answers', () => {
    expect(decideAccess(yes, null)).toEqual({ path: 'as_user', allowed: true });
    expect(decideAccess(no, yes)).toEqual({ path: 'as_user', allowed: false });
  });

  it('falls back to the app path only when the user path could not answer', () => {
    expect(needsAppPath(down)).toBe(true);
    expect(needsAppPath(no)).toBe(false);
    expect(decideAccess(down, yes)).toEqual({ path: 'as_app', allowed: true });
    expect(decideAccess(down, no)).toEqual({ path: 'as_app', allowed: false });
  });

  it('refuses when neither path answers', () => {
    expect(decideAccess(down, down)).toEqual({ path: 'refused', allowed: false });
    expect(decideAccess(down, null)).toEqual({ path: 'refused', allowed: false });
  });
});

describe('readMyPermission', () => {
  it('reads havePermission', () => {
    const body = { permissions: { BROWSE_PROJECTS: { havePermission: true } } };
    expect(readMyPermission(body, 'BROWSE_PROJECTS')).toEqual(yes);
    expect(
      readMyPermission(
        { permissions: { BROWSE_PROJECTS: { havePermission: false } } },
        'BROWSE_PROJECTS',
      ),
    ).toEqual(no);
  });

  it('treats anything malformed as unable to answer, never yes', () => {
    expect(readMyPermission(null, 'X').kind).toBe('unavailable');
    expect(readMyPermission({ permissions: {} }, 'X').kind).toBe('unavailable');
    expect(readMyPermission({ permissions: { X: { havePermission: 'true' } } }, 'X').kind).toBe(
      'unavailable',
    );
  });
});

describe('readBulkPermission', () => {
  const body = (issues: unknown[]) => ({
    globalPermissions: [],
    projectPermissions: [{ permission: 'TRANSITION_ISSUES', issues, projects: [] }],
  });

  it('allows only when the issue id is listed', () => {
    expect(readBulkPermission(body([10010, 10052]), 'TRANSITION_ISSUES', '10052')).toEqual(yes);
    expect(readBulkPermission(body([10010]), 'TRANSITION_ISSUES', '10052')).toEqual(no);
  });

  it('reads a missing permission as no', () => {
    expect(readBulkPermission(body([10052]), 'BROWSE_PROJECTS', '10052')).toEqual(no);
  });

  it('treats a malformed answer or id as unable to answer', () => {
    expect(readBulkPermission({}, 'TRANSITION_ISSUES', '1').kind).toBe('unavailable');
    expect(readBulkPermission(body([1]), 'TRANSITION_ISSUES', 'abc').kind).toBe('unavailable');
    expect(readBulkPermission('x', 'TRANSITION_ISSUES', '1').kind).toBe('unavailable');
  });
});
