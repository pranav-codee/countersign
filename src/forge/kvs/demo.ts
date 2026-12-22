// Step 12's demo state in KVS (D68): the people's account ids, the issues the setup created,
// the owner seat, and snapshots of directory rows the setup overwrote (encrypted values only).
import { kvs } from '@forge/kvs';
import type { StoredDirectoryRow } from '../sql/directory';

const PEOPLE_KEY = 'demo:people';
const ISSUES_KEY = 'demo:issues';
const SNAPSHOTS_KEY = 'demo:snapshots';
const SEAT_KEY = 'demo:seat';

export interface DemoIssue {
  issueId: string;
  issueKey: string;
  scenario: string;
}

/** accountId by demo person key. Kept after removal: the accounts stay on the site. */
export async function getDemoPeople(): Promise<Record<string, string>> {
  return (await kvs.get<Record<string, string>>(PEOPLE_KEY)) ?? {};
}

/**
 * D23-demo, narrowed by audit C12: one person may play the agent, the manager and the caller only
 * on a demo check whose requester is one of the invented people. A real account in the owner's
 * seat, the admin's own included, keeps the ordinary separation rules. Unreadable: not relaxed.
 */
export async function onePersonMayPlayAll(check: {
  demo: boolean;
  subjectAccountId: string | null;
}): Promise<boolean> {
  if (!check.demo || !check.subjectAccountId) return false;
  try {
    return Object.values(await getDemoPeople()).includes(check.subjectAccountId);
  } catch {
    return false;
  }
}

export async function putDemoPeople(people: Record<string, string>): Promise<void> {
  await kvs.set(PEOPLE_KEY, people);
}

export async function getDemoIssues(): Promise<DemoIssue[]> {
  const v = await kvs.get<unknown>(ISSUES_KEY);
  return Array.isArray(v) ? (v as DemoIssue[]) : [];
}

export async function addDemoIssue(issue: DemoIssue): Promise<void> {
  const issues = await getDemoIssues();
  if (!issues.some((i) => i.issueId === issue.issueId)) {
    await kvs.set(ISSUES_KEY, [...issues, issue]);
  }
}

export async function clearDemoIssues(): Promise<void> {
  await kvs.delete(ISSUES_KEY);
}

/** Keeps only these issues in the demo list (removal's leftovers); an empty list clears it. */
export async function keepDemoIssues(issues: readonly DemoIssue[]): Promise<void> {
  if (issues.length === 0) await kvs.delete(ISSUES_KEY);
  else await kvs.set(ISSUES_KEY, [...issues]);
}

/** D68: only an issue the setup itself created is ever demo. Unreadable: not demo. */
export async function isDemoIssue(issueId: string): Promise<boolean> {
  try {
    return (await getDemoIssues()).some((i) => i.issueId === issueId);
  } catch {
    return false;
  }
}

/** null for an account that had no row before the setup wrote one. */
export type Snapshots = Record<string, StoredDirectoryRow | null>;

export async function getSnapshots(): Promise<Snapshots> {
  return (await kvs.get<Snapshots>(SNAPSHOTS_KEY)) ?? {};
}

export async function putSnapshots(s: Snapshots): Promise<void> {
  await kvs.set(SNAPSHOTS_KEY, s);
}

export async function clearSnapshots(): Promise<void> {
  await kvs.delete(SNAPSHOTS_KEY);
}

export async function getDemoSeat(): Promise<string | null> {
  return (await kvs.get<string>(SEAT_KEY)) ?? null;
}

export async function putDemoSeat(accountId: string | null): Promise<void> {
  if (accountId) await kvs.set(SEAT_KEY, accountId);
  else await kvs.delete(SEAT_KEY);
}
