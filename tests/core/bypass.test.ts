import { describe, expect, it } from 'vitest';
import {
  BYPASS_SETTLE_MS,
  bypassEventId,
  bypassVerdict,
  enteredStatusAtMs,
  finishedPassedEventId,
  MONITOR_MATCH_SLACK_MS,
  monitoredEventId,
  monitoredTargets,
  tooRecentToJudge,
  transitionTarget,
} from '../../src/core/bypass';
import type { CheckStatus } from '../../src/core/types';

const input = (over: Partial<Parameters<typeof bypassVerdict>[0]> = {}) => ({
  checkStatus: 'open' as CheckStatus,
  requestDone: true,
  requestStatusId: '5',
  monitoredTargetIds: [] as string[],
  finishedCutoverAtMs: 1_000 as number | null,
  enteredStatusAtMs: 2_000 as number | null,
  ...over,
});

describe('bypassVerdict (D43, audit finding 3)', () => {
  it('an open or locked check whose request is Done was bypassed', () => {
    expect(bypassVerdict(input())).toBe('bypassed');
    expect(bypassVerdict(input({ checkStatus: 'locked' }))).toBe('bypassed');
  });

  it('a verified check is never a bypass', () => {
    expect(bypassVerdict(input({ checkStatus: 'verified' }))).toBe('not_applicable');
  });

  // Audit B, F1: withdrawing first used to hide the bypass, and a denied request ("This wasn't
  // me") could be completed outside Cancel with no record.
  it('a denied or withdrawn check whose request is Done without a Cancel pass was bypassed', () => {
    for (const checkStatus of ['denied', 'withdrawn'] as CheckStatus[]) {
      expect(bypassVerdict(input({ checkStatus }))).toBe('bypassed');
      expect(bypassVerdict(input({ checkStatus, finishedPassed: false }))).toBe('bypassed');
    }
  });

  // Open item 17: before the cutover, a proper Cancel left no finished-pass entry.
  it('a denied or withdrawn check whose request reached Done before the cutover is not a bypass', () => {
    for (const checkStatus of ['denied', 'withdrawn'] as CheckStatus[]) {
      const at = (enteredStatusAtMs: number | null) =>
        bypassVerdict(input({ checkStatus, finishedPassed: false, enteredStatusAtMs }));
      expect(at(999)).toBe('not_applicable');
      expect(at(1_000)).toBe('bypassed');
      expect(at(5_000)).toBe('bypassed');
      // A history that doesn't show when it reached Done is judged (fail closed).
      expect(at(null)).toBe('bypassed');
    }
  });

  it('an unknown cutover leaves denied and withdrawn checks for a later sweep, never open ones', () => {
    const v = (checkStatus: CheckStatus) =>
      bypassVerdict(input({ checkStatus, finishedPassed: false, finishedCutoverAtMs: null }));
    expect(v('denied')).toBe('not_applicable');
    expect(v('withdrawn')).toBe('not_applicable');
    expect(v('open')).toBe('bypassed');
    expect(v('locked')).toBe('bypassed');
  });

  it('the cutover never excuses an open or locked check', () => {
    expect(bypassVerdict(input({ enteredStatusAtMs: 1 }))).toBe('bypassed');
    expect(bypassVerdict(input({ checkStatus: 'locked', enteredStatusAtMs: 1 }))).toBe('bypassed');
  });

  it('a denied or withdrawn check closed through Cancel is not a bypass', () => {
    for (const checkStatus of ['denied', 'withdrawn'] as CheckStatus[]) {
      expect(bypassVerdict(input({ checkStatus, finishedPassed: true }))).toBe('not_applicable');
    }
  });

  it('a Cancel pass excuses only a finished check, never an open or locked one', () => {
    expect(bypassVerdict(input({ finishedPassed: true }))).toBe('bypassed');
    expect(bypassVerdict(input({ checkStatus: 'locked', finishedPassed: true }))).toBe('bypassed');
  });

  it('a request that is not Done is not a bypass', () => {
    expect(bypassVerdict(input({ requestDone: false }))).toBe('not_applicable');
  });

  it('monitor mode letting a gated transition into this status through is not a bypass', () => {
    expect(bypassVerdict(input({ monitoredTargetIds: ['5'] }))).toBe('monitored');
  });

  it('a monitored transition into another status does not excuse this one', () => {
    expect(bypassVerdict(input({ monitoredTargetIds: ['3'] }))).toBe('bypassed');
    expect(bypassVerdict(input({ requestStatusId: null, monitoredTargetIds: ['5'] }))).toBe(
      'bypassed',
    );
  });

  it('reads the target of a stored transition', () => {
    expect(transitionTarget('10004->5')).toBe('5');
    expect(transitionTarget('create->1')).toBe('1');
    expect(transitionTarget('5')).toBeNull();
    expect(transitionTarget(null)).toBeNull();
  });

  it('one entry per check, of each kind', () => {
    expect(bypassEventId('c1')).toBe('gate.bypassed:c1');
    expect(finishedPassedEventId('c1')).toBe('gate.finished_passed:c1');
    expect(monitoredEventId('c1')).toBe('gate.monitored:c1');
  });
});

describe('a would-block entry counts only near when the request entered its status (F15)', () => {
  const entered = Date.parse('2026-12-08T10:00:00Z');
  const entry = (transition: string, atMs: number) => ({ transition, createdAtMs: atMs });

  it('an entry written around the transition counts', () => {
    expect(monitoredTargets([entry('1->5', entered + 2_000)], entered)).toEqual(['5']);
    expect(monitoredTargets([entry('1->5', entered - MONITOR_MATCH_SLACK_MS)], entered)).toEqual([
      '5',
    ]);
  });

  it('an older entry, from an earlier monitor period or before a reopen, excuses nothing', () => {
    expect(
      monitoredTargets([entry('1->5', entered - MONITOR_MATCH_SLACK_MS - 1)], entered),
    ).toEqual([]);
    expect(monitoredTargets([entry('1->5', entered - 7 * 86_400_000)], entered)).toEqual([]);
  });

  it('without the time the status was entered, every entry counts (as before)', () => {
    expect(monitoredTargets([entry('1->5', 0)], null)).toEqual(['5']);
  });

  it('reads when the request last entered its status from the history', () => {
    const histories = [
      {
        created: '2026-12-01T09:00:00.000+0000',
        items: [{ field: 'status', fieldId: 'status', from: '1', to: '5' }],
      },
      {
        created: '2026-12-02T09:00:00.000+0000',
        items: [{ field: 'status', fieldId: 'status', from: '5', to: '3' }],
      },
      {
        created: '2026-12-08T10:00:00.000+0000',
        items: [{ field: 'status', fieldId: 'status', from: '3', to: '5' }],
      },
      {
        created: '2026-12-08T11:00:00.000+0000',
        items: [{ field: 'summary', from: null, to: null }],
      },
    ];
    expect(enteredStatusAtMs(histories, '5')).toBe(entered);
    expect(enteredStatusAtMs(histories, '3')).toBe(Date.parse('2026-12-02T09:00:00Z'));
    expect(enteredStatusAtMs(histories, '9')).toBeNull();
    expect(enteredStatusAtMs(histories, null)).toBeNull();
  });

  it('a request Done less than the settle time ago is left for the next sweep', () => {
    expect(tooRecentToJudge(entered, entered + BYPASS_SETTLE_MS - 1)).toBe(true);
    expect(tooRecentToJudge(entered, entered + BYPASS_SETTLE_MS)).toBe(false);
    expect(tooRecentToJudge(null, entered)).toBe(false);
  });
});
