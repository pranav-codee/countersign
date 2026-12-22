import { describe, expect, it } from 'vitest';
import { backfillJobAction, backfillPageKey } from '../../src/core/backfill';

const state = { runId: 'r1', pages: 3, done: false };

describe('backfillJobAction (D30, finding 11)', () => {
  it('runs the job for the expected page of the current run', () => {
    expect(backfillJobAction(state, { runId: 'r1', page: 3 })).toBe('run');
  });

  it('drops a duplicate or stale delivery for another page', () => {
    expect(backfillJobAction(state, { runId: 'r1', page: 2 })).toBe('drop_stale_page');
    expect(backfillJobAction(state, { runId: 'r1', page: 4 })).toBe('drop_stale_page');
  });

  it('drops jobs for another run, a finished run or no run', () => {
    expect(backfillJobAction(state, { runId: 'old', page: 3 })).toBe('drop_other_run');
    expect(backfillJobAction({ ...state, done: true }, { runId: 'r1', page: 3 })).toBe(
      'drop_finished',
    );
    expect(backfillJobAction(null, { runId: 'r1', page: 0 })).toBe('drop_no_run');
  });

  it('runs a job queued before 1.1 (no page) at the current page', () => {
    expect(backfillJobAction(state, { runId: 'r1' })).toBe('run');
  });

  it('names one record key per run and page', () => {
    expect(backfillPageKey('r1', 3)).toBe('backfill:r1:page:3');
  });
});
