// D43 (audit finding 3; audit B, F1, F5, F15): a sensitive request that reached Done without
// passing the gate. The validator only guards the transitions it is attached to; a transition
// without it (a direct Close, a global transition, a workflow edited after setup) completes the
// request anyway. The hourly sweep looks for that afterwards and records it once, so it can't go
// unnoticed.
import type { CheckStatus } from './types';

/** A check in one of these states has not passed: its request should not be Done. */
export const UNFINISHED_CHECK_STATUSES: readonly CheckStatus[] = ['open', 'locked'];

/**
 * F1: the checks the sweep watches. A denied or withdrawn check may close only through Cancel,
 * whose finished-gate records `gate.finished_passed`; any other way to Done is a bypass.
 */
export const WATCHED_CHECK_STATUSES: readonly CheckStatus[] = [
  'open',
  'locked',
  'denied',
  'withdrawn',
];

export type BypassVerdict = 'bypassed' | 'monitored' | 'not_applicable';

/**
 * - not_applicable: the request isn't Done, the check passed, a denied or withdrawn check was
 *   closed through Cancel (its finished-gate pass is recorded), or a denied or withdrawn check's
 *   request reached Done before the cutover (or the cutover is unknown this sweep).
 * - monitored: monitor mode let a gated transition into this very status through and recorded
 *   it as "would have blocked". That is monitor mode working, not a bypass.
 * - bypassed: the request is Done and no gate saw it get there.
 */
export function bypassVerdict(input: {
  checkStatus: CheckStatus;
  requestDone: boolean;
  requestStatusId: string | null;
  /** The target status of every "would have blocked" entry that counts (monitoredTargets). */
  monitoredTargetIds: readonly string[];
  /** F1: a finished-gate pass was recorded for this check. */
  finishedPassed?: boolean;
  /**
   * D43 cutover: when the sweep first watched denied and withdrawn checks. Null when it can't
   * be read this sweep: such checks are then left for a later sweep.
   */
  finishedCutoverAtMs: number | null;
  /** When the request entered its current status; null when its history doesn't show it. */
  enteredStatusAtMs: number | null;
}): BypassVerdict {
  if (!input.requestDone || !WATCHED_CHECK_STATUSES.includes(input.checkStatus)) {
    return 'not_applicable';
  }
  const finishedCheck = input.checkStatus === 'denied' || input.checkStatus === 'withdrawn';
  if (finishedCheck && input.finishedPassed === true) return 'not_applicable';
  if (finishedCheck && !reachedDoneAfterCutover(input)) return 'not_applicable';
  if (input.requestStatusId && input.monitoredTargetIds.includes(input.requestStatusId)) {
    return 'monitored';
  }
  return 'bypassed';
}

/**
 * D43 cutover: before the finished-gate recorded its passes, a proper Cancel left no entry, so a
 * denied or withdrawn check whose request reached Done before the cutover can't be judged and is
 * never a bypass. A request whose history doesn't show when it reached Done is judged (fail
 * closed): an old request with a long history may then be recorded once.
 */
export function reachedDoneAfterCutover(input: {
  finishedCutoverAtMs: number | null;
  enteredStatusAtMs: number | null;
}): boolean {
  if (input.finishedCutoverAtMs === null) return false;
  return input.enteredStatusAtMs === null || input.enteredStatusAtMs >= input.finishedCutoverAtMs;
}

/** KVS key of the D43 cutover time, written once by the first sweep that reads it. */
export const BYPASS_CUTOVER_KEY = 'sweep:bypass-cutover';

/** The target status id of a gate entry's "from->to" transition, or null. */
export function transitionTarget(transition: unknown): string | null {
  if (typeof transition !== 'string') return null;
  const to = transition.split('->')[1];
  return to && /^\d+$/.test(to) ? to : null;
}

/**
 * F15: a "would have blocked" entry excuses the request's current status only if it was written
 * around the time the request entered that status. An older entry (from an earlier monitor
 * period, before a reopen) excuses nothing. The slack covers clock skew; the entry is written
 * by the gate-events consumer after the transition, so it is normally a little later.
 */
export const MONITOR_MATCH_SLACK_MS = 5 * 60 * 1000;

export function monitoredTargets(
  entries: readonly { transition: unknown; createdAtMs: number }[],
  enteredStatusAtMs: number | null,
): string[] {
  return entries
    .filter(
      (e) =>
        enteredStatusAtMs === null || e.createdAtMs >= enteredStatusAtMs - MONITOR_MATCH_SLACK_MS,
    )
    .map((e) => transitionTarget(e.transition))
    .filter((id): id is string => id !== null);
}

interface HistoryEntry {
  created?: unknown;
  items?: unknown;
}

/** Every status change in a request's history, oldest first. */
export function statusChanges(
  histories: readonly HistoryEntry[],
): { atMs: number; toStatusId: string }[] {
  const changes: { atMs: number; toStatusId: string }[] = [];
  for (const h of histories) {
    const atMs = typeof h.created === 'string' ? Date.parse(h.created) : Number.NaN;
    if (!Number.isFinite(atMs)) continue;
    const items = Array.isArray(h.items) ? (h.items as Record<string, unknown>[]) : [];
    for (const item of items) {
      if (typeof item !== 'object' || item === null) continue;
      if (item.fieldId !== 'status' && item.field !== 'status') continue;
      changes.push({ atMs, toStatusId: String(item.to ?? '') });
    }
  }
  return changes.sort((a, b) => a.atMs - b.atMs);
}

/**
 * When the request last entered this status, from its change history: the newest status change
 * whose `to` is the status. Null when the history doesn't show it (a request created in that
 * status, or a history longer than the pages read).
 */
export function enteredStatusAtMs(
  histories: readonly HistoryEntry[],
  statusId: string | null,
): number | null {
  if (!statusId) return null;
  const entries = statusChanges(histories).filter((c) => c.toStatusId === statusId);
  return entries.at(-1)?.atMs ?? null;
}

/**
 * A request that reached Done this recently is left for the next sweep, so the gate-events
 * consumer has time to write the entry its transition caused (a would-block, or F1's finished
 * pass). Without it, a queue backlog would read as a bypass.
 */
export const BYPASS_SETTLE_MS = 15 * 60 * 1000;

export function tooRecentToJudge(enteredAtMs: number | null, nowMs: number): boolean {
  return enteredAtMs !== null && nowMs - enteredAtMs < BYPASS_SETTLE_MS;
}

export const bypassEventId = (checkId: string): string => `gate.bypassed:${checkId}`;
/** F1: Cancel passed this denied or withdrawn check. */
export const finishedPassedEventId = (checkId: string): string => `gate.finished_passed:${checkId}`;
/** F5: monitor mode let this check's request reach Done; the sweep stops watching it. */
export const monitoredEventId = (checkId: string): string => `gate.monitored:${checkId}`;
