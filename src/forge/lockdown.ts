// The campaign lockdown's state in KVS (D64). Reads never throw: an unreadable state counts as
// no lockdown (risk is not raised on a guess), and the next sweep or radar run tries again.
import { isLockdownActive, readLockdown, type LockdownState } from '../core/radar';
import type { LockdownView } from './contracts';
import { getLockdownState } from './kvs/store';
import { describeError } from './sql/db';

export async function currentLockdown(): Promise<LockdownState | null> {
  try {
    return readLockdown(await getLockdownState());
  } catch (error) {
    console.warn(`Lockdown state unreadable: ${describeError(error)}`);
    return null;
  }
}

/** What the panel and the dashboard show while a lockdown runs; null otherwise. */
export function lockdownView(state: LockdownState | null, nowMs: number): LockdownView | null {
  if (!state || !isLockdownActive(state, nowMs)) return null;
  return { campaignId: state.campaignId, rule: state.rule, untilMs: state.untilMs };
}

/** True while a lockdown runs. */
export async function lockdownOn(nowMs: number): Promise<boolean> {
  return isLockdownActive(await currentLockdown(), nowMs);
}
