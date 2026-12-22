// D58: the agent tools' caller check, as a chain (src/core/callerAccess.ts decides). Logs carry the
// tool, the issue id, the path, the HTTP status and timings; never the caller's account id.
import {
  decideAccess,
  needsAppPath,
  PERMISSION_FOR,
  readBulkPermission,
  readMyPermission,
  type AccessAttempt,
  type AccessDecision,
} from '../core/callerAccess';
import type { ToolKind } from '../core/agentTools';
import { bulkPermissionAsApp, myPermissionRaw } from './jira';

export interface TimedAttempt {
  attempt: AccessAttempt;
  status: number | null;
  ms: number;
}

/** Step 1: as the user. Any throw (no user context, consent, network) means "couldn't ask". */
export async function userAttempt(permission: string, issueKey: string): Promise<TimedAttempt> {
  const started = Date.now();
  try {
    const raw = await myPermissionRaw(permission, issueKey);
    const attempt: AccessAttempt =
      raw.status >= 200 && raw.status < 300
        ? readMyPermission(raw.body, permission)
        : { kind: 'unavailable', status: raw.status };
    return { attempt, status: raw.status, ms: Date.now() - started };
  } catch {
    return {
      attempt: { kind: 'unavailable', status: null },
      status: null,
      ms: Date.now() - started,
    };
  }
}

/** Step 2: as the app, for the account from context. A 403 here is "couldn't ask", not "no". */
export async function appAttempt(
  accountId: string,
  issueId: string,
  permission: string,
): Promise<TimedAttempt> {
  const started = Date.now();
  try {
    const raw = await bulkPermissionAsApp(accountId, issueId, permission);
    const attempt: AccessAttempt =
      raw.status >= 200 && raw.status < 300
        ? readBulkPermission(raw.body, permission, issueId)
        : { kind: 'unavailable', status: raw.status };
    return { attempt, status: raw.status, ms: Date.now() - started };
  } catch {
    return {
      attempt: { kind: 'unavailable', status: null },
      status: null,
      ms: Date.now() - started,
    };
  }
}

/** The chain: as the user, then as the app, then refuse. */
export async function checkCallerAccess(
  tool: string,
  kind: ToolKind,
  accountId: string,
  issue: { id: string; key: string },
): Promise<AccessDecision> {
  const permission = PERMISSION_FOR[kind];
  const user = await userAttempt(permission, issue.key);
  const app = needsAppPath(user.attempt) ? await appAttempt(accountId, issue.id, permission) : null;
  const decision = decideAccess(user.attempt, app?.attempt ?? null);
  console.log(
    `Agent tool caller check tool=${tool} issue=${issue.id} permission=${permission} path=${decision.path} allowed=${decision.allowed} userStatus=${user.status ?? '-'} userMs=${user.ms} appStatus=${app ? (app.status ?? '-') : 'skipped'} appMs=${app?.ms ?? 0}`,
  );
  if (decision.path === 'refused') {
    console.warn(
      `Agent tool refused: both permission paths failed tool=${tool} issue=${issue.id} userStatus=${user.status ?? '-'} appStatus=${app?.status ?? '-'}`,
    );
  }
  return decision;
}
