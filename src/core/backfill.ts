// Backfill job delivery (D30, review finding 11). Async events arrive at least once, so each
// job names the page it expects. A job for another run or another page is dropped, and only
// the copy that records the page's result first may push the next page.

export interface BackfillPosition {
  runId: string;
  pages: number;
  done: boolean;
}

export interface BackfillJobRef {
  runId: string;
  /** The page this job processes: 0 for the first. Jobs from before 1.1 have none. */
  page?: number;
}

export type BackfillJobAction =
  'run' | 'drop_no_run' | 'drop_finished' | 'drop_other_run' | 'drop_stale_page';

export function backfillJobAction(
  state: BackfillPosition | null,
  job: BackfillJobRef,
): BackfillJobAction {
  if (!state) return 'drop_no_run';
  if (state.runId !== job.runId) return 'drop_other_run';
  if (state.done) return 'drop_finished';
  const page = typeof job.page === 'number' ? job.page : state.pages;
  return page === state.pages ? 'run' : 'drop_stale_page';
}

/** The KVS key that records one page's result. Written once, with FAIL_IF_EXISTS. */
export function backfillPageKey(runId: string, page: number): string {
  return `backfill:${runId}:page:${page}`;
}
