// campaigns (v009): what the radar found (D63), with its lockdown (D64). A campaign's id is
// `{rule}:{bucket}`, so INSERT IGNORE keeps one row per rule and bucket however many radar jobs
// see the same burst. Evidence holds counts and check ids only.
import { campaignView, evidenceCheckIds, type CampaignView, type RadarHit } from '../../core/radar';
import { bool, exec, num, numOrNull, query } from './db';

interface CampaignRow {
  id: unknown;
  rule: unknown;
  evidence: unknown;
  created_at_ms: unknown;
  window_start_ms: unknown;
  window_end_ms: unknown;
  lockdown_until_ms: unknown;
  ended_at_ms: unknown;
  demo: unknown;
}

const COLUMNS =
  'id, rule, evidence, created_at_ms, window_start_ms, window_end_ms, lockdown_until_ms, ended_at_ms, demo';

function toView(r: CampaignRow): CampaignView | null {
  return campaignView({
    id: String(r.id),
    rule: String(r.rule),
    evidence: typeof r.evidence === 'string' ? r.evidence : '{}',
    createdAtMs: num(r.created_at_ms),
    windowStartMs: num(r.window_start_ms),
    windowEndMs: num(r.window_end_ms),
    lockdownUntilMs: numOrNull(r.lockdown_until_ms),
    endedAtMs: numOrNull(r.ended_at_ms),
    demo: bool(r.demo),
  });
}

/** True when this call created the campaign; false when the bucket already had it. */
export async function insertCampaign(
  hit: RadarHit,
  evidence: string,
  nowMs: number,
  demo = false,
): Promise<boolean> {
  const affected = await exec(
    `INSERT IGNORE INTO campaigns (id, rule, window_start_ms, window_end_ms, evidence, created_at_ms, demo)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    hit.campaignId,
    hit.rule,
    hit.windowStartMs,
    hit.windowEndMs,
    evidence,
    nowMs,
    demo,
  );
  return affected > 0;
}

/** Records the lockdown a campaign started. Only once, only on a live campaign. */
export async function setCampaignLockdown(id: string, untilMs: number): Promise<boolean> {
  const affected = await exec(
    `UPDATE campaigns SET lockdown_until_ms = ?
     WHERE id = ? AND lockdown_until_ms IS NULL AND demo = FALSE`,
    untilMs,
    id,
  );
  return affected > 0;
}

/** Marks a campaign's lockdown ended. True for the one call that ended it. */
export async function endCampaignLockdown(id: string, nowMs: number): Promise<boolean> {
  const affected = await exec(
    `UPDATE campaigns SET ended_at_ms = ?
     WHERE id = ? AND lockdown_until_ms IS NOT NULL AND ended_at_ms IS NULL`,
    nowMs,
    id,
  );
  return affected > 0;
}

export const CAMPAIGN_LIST_LIMIT = 50;

/**
 * The evidence check ids of each live campaign of one rule created since `sinceMs` (the rule's
 * window), for the novelty test (D69). Indexed on created_at_ms.
 */
export async function recentCampaignCheckIds(rule: string, sinceMs: number): Promise<string[][]> {
  const rows = await query<{ evidence: unknown }>(
    `SELECT evidence FROM campaigns WHERE rule = ? AND demo = FALSE AND created_at_ms >= ?
     ORDER BY created_at_ms DESC LIMIT ${CAMPAIGN_LIST_LIMIT}`,
    rule,
    sinceMs,
  );
  return rows.map((r) => evidenceCheckIds(typeof r.evidence === 'string' ? r.evidence : '{}'));
}

/** The newest campaigns of one kind (live or demo), newest first. */
export async function listCampaigns(
  demo: boolean,
  sinceMs: number,
  limit = CAMPAIGN_LIST_LIMIT,
): Promise<CampaignView[]> {
  const rows = await query<CampaignRow>(
    `SELECT ${COLUMNS} FROM campaigns WHERE demo = ? AND created_at_ms >= ?
     ORDER BY created_at_ms DESC LIMIT ${Math.floor(limit)}`,
    demo,
    sinceMs,
  );
  return rows.map(toView).filter((v): v is CampaignView => v !== null);
}

export async function getCampaign(id: string): Promise<CampaignView | null> {
  const rows = await query<CampaignRow>(`SELECT ${COLUMNS} FROM campaigns WHERE id = ?`, id);
  return rows[0] ? toView(rows[0]) : null;
}

/** Removes the demo campaigns (demo history's Remove). */
export async function deleteDemoCampaigns(): Promise<number> {
  return exec('DELETE FROM campaigns WHERE demo = TRUE');
}

/** A demo campaign, written whole (D65). Never a live id: demo ids start with "demo-". */
export async function insertDemoCampaign(c: {
  id: string;
  rule: string;
  evidence: string;
  createdAtMs: number;
  windowStartMs: number;
  windowEndMs: number;
  lockdownUntilMs: number | null;
  endedAtMs: number | null;
}): Promise<boolean> {
  if (!c.id.startsWith('demo-')) throw new Error('A demo campaign id must start with demo-');
  const affected = await exec(
    `INSERT IGNORE INTO campaigns (id, rule, window_start_ms, window_end_ms, evidence, created_at_ms, lockdown_until_ms, ended_at_ms, demo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, TRUE)`,
    c.id,
    c.rule,
    c.windowStartMs,
    c.windowEndMs,
    c.evidence,
    c.createdAtMs,
    c.lockdownUntilMs,
    c.endedAtMs,
  );
  return affected > 0;
}
