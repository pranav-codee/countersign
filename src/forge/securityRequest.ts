// Step 6's security request, made exactly once (D56), shared with the campaign radar (D63).
import { paragraphsToAdf } from '../core/adf';
import type { SecurityDestination } from '../core/policy';
import { createIssue, findOwnIssueByLabel } from './jira';
import { getSecurityKey, putSecurityKey } from './kvs/impersonation';

/**
 * Step 6's way to make a security request exactly once, shared with the campaign radar (D63):
 * the stored key first, then a search by label for a request this app made in the security project
 * (audit C5), and only then a new request. The key is stored
 * before the caller records anything, so a retry finds it. `onCreated` runs as soon as Jira has
 * made the request.
 */
export async function ensureSecurityRequest(input: {
  ref: string;
  label: string;
  destination: SecurityDestination;
  summary: string;
  description: readonly string[];
  onCreated?: () => void;
}): Promise<{ key: string; created: boolean }> {
  const stored = await getSecurityKey(input.ref);
  if (stored) return { key: stored, created: false };
  const found = await findOwnIssueByLabel(input.label, input.destination.projectId);
  if (found) {
    await putSecurityKey(input.ref, found);
    return { key: found, created: false };
  }
  const created = await createIssue({
    projectId: input.destination.projectId,
    issueTypeId: input.destination.issueTypeId,
    summary: input.summary,
    description: paragraphsToAdf(input.description),
    labels: [input.label],
  });
  input.onCreated?.();
  await putSecurityKey(input.ref, created.key);
  return { key: created.key, created: true };
}
