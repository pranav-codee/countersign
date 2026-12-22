// Who a check is about (D3, D27). The subject is the reporter when the request was created.
// The issue-created event carries that reporter; every other path (the backfill, an update that
// makes a request sensitive, "Assess now") reads it from the issue's changelog instead of
// trusting the current reporter (review finding 8).

export type SubjectSource = 'created_event' | 'changelog' | 'unchanged' | 'current';

export const SUBJECT_SOURCE_LABELS: Record<SubjectSource, string> = {
  created_event: 'reporter when the request was created',
  changelog: 'original reporter, from the change history',
  unchanged: 'reporter (never changed)',
  current: 'current reporter (change history unavailable)',
};

export interface ChangelogItem {
  field?: unknown;
  fieldId?: unknown;
  from?: unknown;
}

export interface ChangelogEntry {
  created?: unknown;
  items?: unknown;
}

function isReporterItem(item: ChangelogItem): boolean {
  return item.fieldId === 'reporter' || item.field === 'reporter';
}

/**
 * The reporter at creation, from the change history (oldest first, as Jira returns it). The
 * first reporter change's "from" is the original reporter. With no reporter change in a
 * complete history, the current reporter is the original one. With an incomplete or unreadable
 * history, the current reporter is used and the source says so.
 */
export function originalReporter(
  histories: readonly ChangelogEntry[] | null,
  currentReporter: string | null,
  complete: boolean,
): { accountId: string | null; source: SubjectSource } {
  if (!histories) return { accountId: currentReporter, source: 'current' };
  const ordered = [...histories].sort((a, b) => {
    const ta = typeof a.created === 'string' ? Date.parse(a.created) : Number.NaN;
    const tb = typeof b.created === 'string' ? Date.parse(b.created) : Number.NaN;
    return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0);
  });
  for (const history of ordered) {
    const items = Array.isArray(history.items) ? (history.items as ChangelogItem[]) : [];
    const change = items.find(isReporterItem);
    if (change) {
      const from = typeof change.from === 'string' && change.from.length > 0 ? change.from : null;
      return { accountId: from, source: 'changelog' };
    }
  }
  return complete
    ? { accountId: currentReporter, source: 'unchanged' }
    : { accountId: currentReporter, source: 'current' };
}
