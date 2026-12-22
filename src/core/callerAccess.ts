// D58: may the person chatting use a tool on this request? Pure decision logic; the Forge layer
// makes the calls. Two ways to ask Jira, in order:
//   1. as the user (asUser mypermissions), which PHASE3-PLAN F2 doubts works inside an action;
//   2. as the app (POST /rest/api/3/permissions/check with the caller's accountId from context),
//      which may need Administer Jira.
// A clear "no" from either is final. If neither can answer, the tool refuses and points to the
// panel. Probe P9 tells which path a site uses; the log line names it.
import type { ToolKind } from './agentTools';

/** Read tools need "can see the request"; write tools need what the panel needs to act. */
export const PERMISSION_FOR: Record<ToolKind, 'BROWSE_PROJECTS' | 'TRANSITION_ISSUES'> = {
  read: 'BROWSE_PROJECTS',
  write: 'TRANSITION_ISSUES',
};

/** One way of asking: an answer, or "couldn't ask" (an error, or a refusal to answer). */
export type AccessAttempt =
  { kind: 'answer'; allowed: boolean } | { kind: 'unavailable'; status: number | null };

export type AccessPath = 'as_user' | 'as_app' | 'refused';

export interface AccessDecision {
  path: AccessPath;
  allowed: boolean;
}

/** The first attempt that answered decides; with none, refuse. */
export function decideAccess(user: AccessAttempt, app: AccessAttempt | null): AccessDecision {
  if (user.kind === 'answer') return { path: 'as_user', allowed: user.allowed };
  if (app?.kind === 'answer') return { path: 'as_app', allowed: app.allowed };
  return { path: 'refused', allowed: false };
}

/** Whether the second attempt is needed at all. */
export function needsAppPath(user: AccessAttempt): boolean {
  return user.kind === 'unavailable';
}

/**
 * Reads POST /rest/api/3/permissions/check's answer: the permission is granted on this issue when
 * its entry lists the issue id. Anything malformed is "couldn't ask", never a yes.
 */
export function readBulkPermission(
  body: unknown,
  permission: string,
  issueId: string,
): AccessAttempt {
  if (typeof body !== 'object' || body === null) return { kind: 'unavailable', status: null };
  const list = (body as Record<string, unknown>).projectPermissions;
  if (!Array.isArray(list)) return { kind: 'unavailable', status: null };
  const id = Number(issueId);
  if (!Number.isSafeInteger(id)) return { kind: 'unavailable', status: null };
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    if (e.permission !== permission) continue;
    const issues = Array.isArray(e.issues) ? e.issues : [];
    return { kind: 'answer', allowed: issues.some((i) => Number(i) === id) };
  }
  // Jira leaves out a permission nobody holds on these issues.
  return { kind: 'answer', allowed: false };
}

/** Reads mypermissions' answer for one permission. */
export function readMyPermission(body: unknown, permission: string): AccessAttempt {
  if (typeof body !== 'object' || body === null) return { kind: 'unavailable', status: null };
  const perms = (body as Record<string, unknown>).permissions;
  if (typeof perms !== 'object' || perms === null) return { kind: 'unavailable', status: null };
  const entry = (perms as Record<string, unknown>)[permission];
  if (typeof entry !== 'object' || entry === null) return { kind: 'unavailable', status: null };
  const have = (entry as Record<string, unknown>).havePermission;
  return typeof have === 'boolean'
    ? { kind: 'answer', allowed: have }
    : { kind: 'unavailable', status: null };
}
