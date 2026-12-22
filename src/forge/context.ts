// Narrowing helpers for the untyped resolver context.
// Identifiers always come from the server-side context, never from the payload.
import { NeedsAuthenticationError } from '@forge/api';
import { asId } from '../core/util';

/**
 * asUser calls throw NeedsAuthenticationError until the user has allowed access. That error
 * must reach the platform, which then shows the "Allow access" prompt, so never swallow it.
 */
export function rethrowIfConsentNeeded(error: unknown): void {
  if (error instanceof NeedsAuthenticationError) throw error;
}

type Context = Record<string, unknown>;

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

export interface IssueRef {
  id: string;
  key: string;
}

/** The issue the agent panel is rendered on. */
export function issueFromContext(context: Context): IssueRef {
  const issue = record(record(context.extension).issue);
  const id = asId(issue.id);
  const key = asId(issue.key);
  if (!id || !key) {
    throw new Error('No issue in the panel context');
  }
  return { id, key };
}

/** The key of the portal request the customer panel is rendered on. */
export function portalRequestKeyFromContext(context: Context): string {
  const key = asId(record(record(context.extension).request).key);
  if (!key) {
    throw new Error('No request in the portal panel context');
  }
  return key;
}

/**
 * The signed-in account. Never branch on accountType (D3): Olivia, a licensed Jira user, arrived
 * as unlicensed.
 */
export function viewerFromContext(context: Context): string | null {
  return asId(context.accountId);
}
