// Load and remove the demo history (D65), from the admin page. Writes only metrics_daily rows
// under source 'demo' and campaigns marked demo; never the ledger's checks, the directory or a
// live row. Each load and removal writes one ledger entry with counts only.
import { DEMO_HISTORY_TEXT, demoCampaigns, demoMetricRows } from '../core/demoHistory';
import { dayOf } from '../core/metrics';
import type { Policy } from '../core/policy';
import type { ActionResponse } from './contracts';
import { isMigrationPending } from './schema';
import { deleteDemoCampaigns, insertDemoCampaign } from './sql/campaigns';
import { writeLedger } from './sql/ledger';
import { deleteSource, writeDay } from './sql/metrics';
import { PHASE3_MIGRATION } from './sql/migrations';

async function removeAll(): Promise<{ rows: number; campaigns: number }> {
  const [rows, campaigns] = [await deleteSource('demo'), await deleteDemoCampaigns()];
  return { rows, campaigns };
}

export async function loadDemoHistory(
  policy: Policy,
  actorId: string | null,
  nowMs: number,
): Promise<ActionResponse> {
  if (await isMigrationPending(PHASE3_MIGRATION)) {
    return { ok: false, tone: 'information', message: DEMO_HISTORY_TEXT.pending };
  }
  // Idempotent: a second load replaces the first.
  await removeAll();
  const zone = policy.fallbackTimeZone;
  const rows = demoMetricRows(dayOf(nowMs, zone));
  const byDay = new Map<string, typeof rows>();
  for (const r of rows) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  for (const [day, dayRows] of byDay) await writeDay(day, 'demo', dayRows, zone, nowMs);
  const campaigns = demoCampaigns(nowMs);
  for (const c of campaigns) {
    await insertDemoCampaign({
      ...c,
      evidence: JSON.stringify({ rule: c.rule, count: c.count, checkIds: [], demo: true }),
    });
  }
  await writeLedger({
    eventId: `demo.history_loaded:${nowMs}`,
    checkId: null,
    issueId: null,
    eventType: 'demo.history_loaded',
    actorAccountId: actorId,
    data: { days: byDay.size, rows: rows.length, campaigns: campaigns.length },
  });
  console.log(
    `Demo history loaded days=${byDay.size} rows=${rows.length} campaigns=${campaigns.length}`,
  );
  return {
    ok: true,
    tone: 'success',
    message: DEMO_HISTORY_TEXT.loaded(rows.length, campaigns.length),
  };
}

export async function removeDemoHistory(
  actorId: string | null,
  nowMs: number,
): Promise<ActionResponse> {
  if (await isMigrationPending(PHASE3_MIGRATION)) {
    return { ok: false, tone: 'information', message: DEMO_HISTORY_TEXT.pending };
  }
  const removed = await removeAll();
  await writeLedger({
    eventId: `demo.history_removed:${nowMs}`,
    checkId: null,
    issueId: null,
    eventType: 'demo.history_removed',
    actorAccountId: actorId,
    data: { rows: removed.rows, campaigns: removed.campaigns },
  });
  console.log(`Demo history removed rows=${removed.rows} campaigns=${removed.campaigns}`);
  return {
    ok: true,
    tone: 'success',
    message: DEMO_HISTORY_TEXT.removed(removed.rows, removed.campaigns),
  };
}
