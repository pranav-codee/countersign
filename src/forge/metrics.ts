// The daily rollup (D61, D62) and the once-a-day slot (D67), both run by the hourly sweep: no
// new scheduled trigger (F7). Every sweep recomputes today and yesterday in the admin's fallback
// time zone; once a day a sweep also recomputes the six days before, so a late ledger entry (a
// repair, a slow consumer) still lands in its day. The day is marked done only after every one of
// those days is written, so a sweep its budget stopped early leaves the rest to the next sweep.
// Logs carry counts and timings only.
import { addDays, dayBounds, dayOf, rollupDay } from '../core/metrics';
import type { Policy } from '../core/policy';
import { getKey, setIfAbsent } from './kvs/store';
import { isMigrationPending } from './schema';
import { describeError } from './sql/db';
import { readDayFacts, writeDay } from './sql/metrics';
import { PHASE3_MIGRATION } from './sql/migrations';

/** D67: the KVS key that marks a day's once-a-day work done; it expires after 2 days. */
export const dailySlotKey = (day: string): string => `sweep:daily:${day}`;
export const DAILY_SLOT_TTL_DAYS = 2;
/** Days the daily slot recomputes, counting back from today. */
export const DAILY_RECOMPUTE_DAYS = 7;

/**
 * True until a sweep has finished the day's once-a-day work. Unreadable KVS: false, so a broken
 * read never makes every sweep do the week.
 */
export async function dailySlotOpen(day: string): Promise<boolean> {
  try {
    return (await getKey<number>(dailySlotKey(day))) === null;
  } catch (error) {
    console.warn(`Daily slot unreadable: ${describeError(error)}`);
    return false;
  }
}

/**
 * Marks the day's once-a-day work done, after every day was written. Two sweeps that both
 * finish write the same rows (REPLACE), so the second claim failing is harmless.
 */
export async function claimDailySlot(day: string, nowMs: number): Promise<boolean> {
  try {
    return await setIfAbsent(dailySlotKey(day), nowMs, DAILY_SLOT_TTL_DAYS);
  } catch (error) {
    console.warn(`Daily slot not marked: ${describeError(error)}`);
    return false;
  }
}

/** The days a sweep recomputes: today and yesterday, or the last week on the daily slot. */
export function rollupDays(today: string, daily: boolean): string[] {
  const back = daily ? DAILY_RECOMPUTE_DAYS : 1;
  return Array.from({ length: back + 1 }, (_, n) => addDays(today, -n));
}

export interface RollupResult {
  ran: boolean;
  /** This sweep ran the once-a-day week. */
  daily: boolean;
  /** It finished every day and marked the slot; false leaves the week to the next sweep. */
  dailyDone: boolean;
  days: number;
  rows: number;
}

/** The sweep's rollup step. Stops at the sweep's budget; the next sweep does the rest. */
export async function runRollup(
  policy: Policy,
  nowMs: number,
  overBudget: () => boolean,
): Promise<RollupResult> {
  if (await isMigrationPending(PHASE3_MIGRATION)) {
    return { ran: false, daily: false, dailyDone: false, days: 0, rows: 0 };
  }
  const zone = policy.fallbackTimeZone;
  const today = dayOf(nowMs, zone);
  const daily = await dailySlotOpen(today);
  const list = rollupDays(today, daily);
  let days = 0;
  let rows = 0;
  for (const day of list) {
    if (overBudget()) break;
    const { startMs, endMs } = dayBounds(day, zone);
    const out = rollupDay(day, await readDayFacts(startMs, endMs), 'live');
    await writeDay(day, 'live', out, zone, nowMs);
    days += 1;
    rows += out.length;
  }
  const dailyDone = daily && days === list.length && (await claimDailySlot(today, nowMs));
  return { ran: true, daily, dailyDone, days, rows };
}
