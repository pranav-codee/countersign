// The Countersign dashboard's resolver (jira:globalPage, Phase 3 section 9; D61, D62, D66).
// Jira admins only, checked on the server for every call whatever the module's display
// conditions. Reads only: the rollup's site totals (at most 90 days of one source), the
// campaigns, one request's ledger entries, and Verify chain (moved here from the admin page).
// Phase 3.1 (D74): the ledger export, whose seal is the one write (an export.created entry).
import Resolver from '@forge/resolver';
import { ISSUE_KEY_PATTERN, MAX_ISSUE_KEY_LENGTH } from '../../core/agentTools';
import {
  addDays,
  buildOverview,
  dayOf,
  daysBetween,
  DEFAULT_RANGE_DAYS,
  MAX_RANGE_DAYS,
  METRIC_SOURCES,
  type MetricSource,
} from '../../core/metrics';
import type {
  CampaignsPayload,
  CampaignsResponse,
  ExportPagePayload,
  ExportPageResponse,
  ExportSealPayload,
  ExportSealResponse,
  ExportStartPayload,
  ExportStartResponse,
  LedgerSearchPayload,
  LedgerSearchResponse,
  OverviewPayload,
  OverviewResponse,
  SealPayload,
  SealResponse,
  VerifyResponse,
} from '../contracts';
import { viewerFromContext } from '../context';
import { getPolicy } from '../kvs/store';
import { exportPage, findRequestByKey, sealExport, startExport } from '../ledgerExport';
import { verifyLedgerChain } from '../ledgerVerify';
import { currentLockdown, lockdownView } from '../lockdown';
import { listCampaigns } from '../sql/campaigns';
import { exportSealedAt, listLedgerForIssue } from '../sql/ledger';
import { hasMetrics, readSiteMetrics } from '../sql/metrics';
import { listFactors } from '../sql/records';
import { asAdmin, NOT_ADMIN_DASHBOARD } from './adminGuard';
import { ledgerViews } from './agent';

const resolver = new Resolver();

const LEDGER_LIMIT = 100;

export function sourceOf(value: unknown): MetricSource | null {
  return (METRIC_SOURCES as readonly unknown[]).includes(value) ? (value as MetricSource) : null;
}

/** 1 to 90 days; anything else is the default 30. */
export function rangeDays(value: unknown): number {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_RANGE_DAYS
    ? value
    : DEFAULT_RANGE_DAYS;
}

resolver.define<OverviewPayload, OverviewResponse>('getOverview', ({ payload }) =>
  asAdmin<OverviewResponse>(
    'getOverview',
    async () => {
      const now = Date.now();
      const policy = await getPolicy();
      const zone = policy.fallbackTimeZone;
      const [hasLive, hasDemo] = await Promise.all([hasMetrics('live'), hasMetrics('demo')]);
      // Live unless asked; demo by default only when there is no live data at all (D65).
      const source = sourceOf(payload?.source) ?? (!hasLive && hasDemo ? 'demo' : 'live');
      const toDay = dayOf(now, zone);
      const fromDay = addDays(toDay, -(rangeDays(payload?.days) - 1));
      const days = daysBetween(fromDay, toDay);
      const rows = await readSiteMetrics(source, fromDay, toDay);
      const campaigns = await listCampaigns(source === 'demo', now - days.length * 86_400_000);
      const lockdown = source === 'live' ? lockdownView(await currentLockdown(), now) : null;
      console.log(
        `Dashboard overview source=${source} days=${days.length} rows=${rows.length} ms=${Date.now() - now}`,
      );
      return {
        source,
        zone,
        fromDay,
        toDay,
        overview: buildOverview(days, rows),
        hasLive,
        hasDemo,
        campaignAlerts: campaigns.length,
        lockdown,
        lockdownEnabled: policy.lockdown.enabled,
      };
    },
    NOT_ADMIN_DASHBOARD,
  ),
);

resolver.define<LedgerSearchPayload, LedgerSearchResponse>('searchLedger', ({ payload }) =>
  asAdmin<LedgerSearchResponse>(
    'searchLedger',
    async () => {
      const raw =
        typeof payload?.issueKey === 'string' ? payload.issueKey.trim().toUpperCase() : '';
      if (raw.length > MAX_ISSUE_KEY_LENGTH || !ISSUE_KEY_PATTERN.test(raw)) {
        return { error: 'Enter a request key, such as ITH-42.' };
      }
      // D73: a purged request has no check any more, but its classification and entries stay.
      const record = await findRequestByKey(raw);
      if (!record) {
        return {
          issueKey: raw,
          found: false,
          demo: false,
          status: null,
          tier: null,
          entries: [],
          capped: false,
          purgedAtMs: null,
        };
      }
      const [rows, factors] = await Promise.all([
        listLedgerForIssue([record.issueId], LEDGER_LIMIT),
        record.check ? listFactors(record.check.id) : Promise.resolve([]),
      ]);
      const entries = await ledgerViews(rows, new Map(factors.map((f) => [f.id, f.type] as const)));
      return {
        issueKey: raw,
        found: true,
        demo: record.check?.demo ?? false,
        status: record.check?.status ?? null,
        tier: record.check?.tier ?? null,
        entries,
        capped: rows.length >= LEDGER_LIMIT,
        purgedAtMs: record.purgedAtMs,
      };
    },
    NOT_ADMIN_DASHBOARD,
  ),
);

resolver.define<unknown, VerifyResponse>('verifyLedger', () =>
  asAdmin<VerifyResponse>('verifyLedger', verifyLedgerChain, NOT_ADMIN_DASHBOARD),
);

/**
 * D85 (audit C18): whether this site's ledger holds the seal an export claims. Read-only. It is
 * what makes an export more than consistent with itself.
 */
resolver.define<SealPayload, SealResponse>('checkSeal', ({ payload }) =>
  asAdmin<SealResponse>(
    'checkSeal',
    async () => {
      const seq = Number(payload?.seq);
      const hash = typeof payload?.hash === 'string' ? payload.hash.trim().toLowerCase() : '';
      if (!Number.isSafeInteger(seq) || seq < 1 || !/^[0-9a-f]{64}$/.test(hash)) {
        return { error: 'Enter the entry number and the 64-character hash the verifier printed.' };
      }
      return { recordedAtMs: await exportSealedAt(seq, hash) };
    },
    NOT_ADMIN_DASHBOARD,
  ),
);

// ---------- ledger export (Phase 3.1, D74) ----------

resolver.define<ExportStartPayload, ExportStartResponse>('exportStart', ({ payload }) =>
  asAdmin<ExportStartResponse>('exportStart', () => startExport(payload), NOT_ADMIN_DASHBOARD),
);

resolver.define<ExportPagePayload, ExportPageResponse>('exportPage', ({ payload }) =>
  asAdmin<ExportPageResponse>('exportPage', () => exportPage(payload), NOT_ADMIN_DASHBOARD),
);

resolver.define<ExportSealPayload, ExportSealResponse>('exportSeal', ({ payload, context }) =>
  asAdmin<ExportSealResponse>(
    'exportSeal',
    () => sealExport(payload, viewerFromContext(context)),
    NOT_ADMIN_DASHBOARD,
  ),
);

resolver.define<CampaignsPayload, CampaignsResponse>('listCampaigns', ({ payload }) =>
  asAdmin<CampaignsResponse>(
    'listCampaigns',
    async () => {
      const now = Date.now();
      const source = sourceOf(payload?.source) ?? 'live';
      const campaigns = await listCampaigns(source === 'demo', now - MAX_RANGE_DAYS * 86_400_000);
      const lockdown = source === 'live' ? lockdownView(await currentLockdown(), now) : null;
      return { source, campaigns, lockdown };
    },
    NOT_ADMIN_DASHBOARD,
  ),
);

export const dashboardHandler = resolver.getDefinitions();
