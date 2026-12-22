// The hourly sweep's parts and how the setup page reports them (D83; audit C8, C10). Pure.
export const SWEEP_PARTS = [
  'open_requests',
  'unchecked',
  'lockdown',
  'reconcile',
  'overrides',
  'lockdown_raise',
  'impersonation',
  'confirmation_reporters',
  'bypasses',
  'backfill',
  'directory',
  'metrics',
  'privacy',
  'retention',
] as const;

export type SweepPart = (typeof SWEEP_PARTS)[number];

export const SWEEP_PART_LABELS: Record<SweepPart, string> = {
  open_requests: 'New and changed requests',
  unchecked: 'Requests still waiting for a check',
  lockdown: 'Ending a lockdown',
  reconcile: 'Expired and half-finished checks',
  overrides: 'Overrides',
  lockdown_raise: 'Raising checks in a lockdown',
  impersonation: 'Unfinished impersonation responses',
  confirmation_reporters: 'Confirmation requests pointed at someone else',
  bypasses: 'Requests completed without passing Countersign',
  backfill: 'Classification of open requests',
  directory: 'Directory imports',
  metrics: 'Dashboard numbers',
  privacy: 'Personal data report',
  retention: 'Retention',
};

/** Parts that run only sometimes, so "never ran" is normal for them. */
const OCCASIONAL: readonly SweepPart[] = ['lockdown_raise'];

export interface SweepPartRun {
  atMs: number;
  failed: boolean;
}

export interface SweepPartView {
  part: SweepPart;
  run: SweepPartRun | null;
}

/** The sweep is hourly; after three missed ones something is wrong. */
export const SWEEP_LATE_MS = 3 * 60 * 60 * 1000;

export type SweepPartState = 'ok' | 'failed' | 'late' | 'never' | 'idle';

export function sweepPartState(view: SweepPartView, nowMs: number): SweepPartState {
  const occasional = OCCASIONAL.includes(view.part);
  if (!view.run) return occasional ? 'idle' : 'never';
  if (view.run.failed) return 'failed';
  return !occasional && nowMs - view.run.atMs > SWEEP_LATE_MS ? 'late' : 'ok';
}

const STATE_TEXT: Record<SweepPartState, string> = {
  ok: 'OK',
  failed: 'Failed',
  late: 'Late',
  never: 'Not run yet',
  idle: 'Not needed yet',
};

export function sweepPartStateText(state: SweepPartState): string {
  return STATE_TEXT[state];
}

/** The warning above the list, or null when every part is fine. */
export function sweepWarning(views: readonly SweepPartView[], nowMs: number): string | null {
  const bad = views.filter((v) => ['failed', 'late'].includes(sweepPartState(v, nowMs)));
  if (bad.length === 0) return null;
  const names = bad.map((v) => SWEEP_PART_LABELS[v.part].toLowerCase()).join('; ');
  return `Some hourly checks failed or are more than 3 hours late: ${names}. The other checks still run. A deleted project is a common cause: remove its request types below. Otherwise see forge logs.`;
}

/**
 * The line under the bypass list when it is empty. It never says "none" about a check that
 * hasn't run or that failed.
 */
export function noBypassesText(
  run: SweepPartRun | null,
  formatTime: (atMs: number) => string,
): string {
  const what = 'Sensitive requests completed without passing Countersign:';
  if (!run) return `${what} not checked yet. The first check runs within the hour.`;
  if (run.failed)
    return `${what} the last check, ${formatTime(run.atMs)}, failed, so this isn't known.`;
  return `${what} none found. Last checked ${formatTime(run.atMs)}.`;
}
