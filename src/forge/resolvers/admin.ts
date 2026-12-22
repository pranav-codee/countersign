// Setup page resolver (Countersign's Configure page, D77).
// Every function checks on the server that the caller is a Jira admin (global ADMINISTER).
import Resolver from '@forge/resolver';
import {
  diffMappings,
  normalisePolicy,
  normaliseLockdown,
  normaliseResponseMinutes,
  normaliseRetention,
  MAX_LOCKDOWN_HOURS,
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  validatePolicy,
  type MappedType,
  type Policy,
} from '../../core/policy';
import { MAX_PROOF_HOURS, MIN_PROOF_HOURS, normaliseProofHours } from '../../core/proofLife';
import { SWEEP_PARTS, type SweepPartView } from '../../core/sweepParts';
import { CSV_TEMPLATE } from '../../core/directory';
import { IMPORT_RUNNING_MESSAGE, importPhase, importProgressText } from '../../core/directoryText';
import type {
  ActionResponse,
  AdminDesk,
  BypassView,
  MissingType,
  DirectoryResponse,
  ImportPayload,
  ImportResponse,
  ImportStatusResponse,
  ImportStatusView,
  PolicyPayload,
  RemovePersonPayload,
  PreviewResponse,
  SaveResponse,
  SetupResponse,
  StatusData,
  StatusResponse,
  DemoDirectoryPayload,
  DemoScenarioPayload,
  DemoStatusResponse,
  PrivacyStatusResponse,
  PurgeOnePayload,
  RetentionPreviewPayload,
  RetentionPreviewResponse,
  RetentionStatusResponse,
} from '../contracts';
import { rethrowIfConsentNeeded, viewerFromContext } from '../context';
import {
  getImportStatus,
  importDirectory,
  removeFromDirectory,
  resumeStalledImport,
} from '../directory';
import { SCENARIO_KEYS } from '../../core/demoData';
import { asId } from '../../core/util';
import {
  demoStatus,
  removeDemoData,
  setupDemoDirectory,
  setupDemoPeople,
  setupDemoScenario,
} from '../demoData';
import { loadDemoHistory, removeDemoHistory } from '../demoHistory';
import { startBackfill } from '../events';
import {
  getRequestTypeFieldId,
  listProjectsWithIssueTypes,
  listRequestTypes,
  listServiceDesks,
  searchOpenRequests,
  type RequestTypeInfo,
} from '../jira';
import {
  ConflictError,
  getBackfillState,
  getGateSeen,
  getPolicy,
  getSweepPart,
  NotRecordedError,
  putPolicy,
} from '../kvs/store';
import { migrationsQueue } from '../queues';
import { isDevelopment, runPrivacyProbe } from '../privacyProbe';
import { isCodeKeyPresent } from '../secrets';
import { describeError, isMissingTable } from '../sql/db';
import { directoryHasRows, listDirectory } from '../sql/directory';
import { listLedgerByType, storedActor, writeLedger } from '../sql/ledger';
import { EXPECTED_MIGRATIONS, migrations, OVERRIDES_MIGRATION } from '../sql/migrations';
import {
  closedTestAccountState,
  CLOSED_TEST_ACCOUNT,
  removeClosedTestAccount,
  seedClosedTestAccount,
} from '../sql/privacy';
import { countPurgeable } from '../sql/retention';
import { cycleInProgress, nextCycleAtMs, privacyStateText } from '../../core/privacy';
import { retentionCutoff, retentionPreviewText } from '../../core/retention';
import { exportRequestKey } from '../../core/ledgerExport';
import { getPrivacyCycle, putPrivacyCycle } from '../kvs/privacy';
import { purgeOneForTest } from '../retention';
import { isMigrationPending } from '../schema';

import { asAdmin } from './adminGuard';

const resolver = new Resolver();

const BYPASS_LIST_LIMIT = 10;

/** D43: the newest bypasses the sweep recorded. Null when the ledger can't be read. */
async function recentBypasses(): Promise<BypassView[] | null> {
  try {
    const rows = await listLedgerByType('gate.bypassed', BYPASS_LIST_LIMIT);
    const text = (v: unknown) => (typeof v === 'string' ? v : null);
    return rows.map((r) => ({
      issueKey: text(r.data.issueKey),
      checkStatus: text(r.data.checkStatus),
      statusName: text(r.data.statusName),
      atMs: r.createdAtMs,
    }));
  } catch (error) {
    console.warn(`Bypass list unavailable: ${describeError(error)}`);
    return null;
  }
}

async function dbStatus(): Promise<{ upToDate: boolean; pending: string[]; error: string | null }> {
  try {
    const applied = new Set((await migrations.list()).map((m) => m.name));
    const pending = EXPECTED_MIGRATIONS.filter((name) => !applied.has(name));
    return { upToDate: pending.length === 0, pending, error: null };
  } catch (error) {
    return { upToDate: false, pending: EXPECTED_MIGRATIONS, error: describeError(error) };
  }
}

/** D78: whether the directory has no row at all. Null when it can't be read (or isn't there yet). */
async function directoryEmpty(): Promise<boolean | null> {
  try {
    return !(await directoryHasRows());
  } catch (error) {
    console.warn(`Directory unreadable for the status: ${describeError(error)}`);
    return null;
  }
}

/**
 * Audit C33: one desk's request types, or null when Jira doesn't answer for it, so one unreadable
 * desk can't stop the page or a save. A missing consent still reaches Forge's prompt.
 */
async function readRequestTypes(deskId: string): Promise<RequestTypeInfo[] | null> {
  try {
    return await listRequestTypes(deskId);
  } catch (error) {
    rethrowIfConsentNeeded(error);
    console.warn(`Request types unreadable desk=${deskId}: ${describeError(error)}`);
    return null;
  }
}

/** The mapped types Jira doesn't show this admin, and why (audit C33). */
function missingTypes(policy: Policy, desks: readonly AdminDesk[]): MissingType[] {
  const known = new Set(desks.flatMap((d) => d.requestTypes.map((t) => t.id)));
  const unreadable = new Set(desks.filter((d) => !d.readable).map((d) => d.id));
  return Object.values(policy.mappings)
    .filter((m) => !known.has(m.requestTypeId))
    .map((m) => ({ ...m, reason: unreadable.has(m.serviceDeskId) ? 'unreadable' : 'gone' }));
}

/** D83: when each part of the sweep last ran. Null when it can't be read. */
async function sweepParts(): Promise<SweepPartView[] | null> {
  try {
    return await Promise.all(
      SWEEP_PARTS.map(async (name) => ({ part: name, run: await getSweepPart(name) })),
    );
  } catch (error) {
    console.warn(`Sweep times unreadable: ${describeError(error)}`);
    return null;
  }
}

/** D83: when the verified gate last asked about each mapped type. Null when it can't be read. */
async function gateSeen(policy: Policy): Promise<Record<string, number | null> | null> {
  try {
    const ids = Object.keys(policy.mappings);
    const times = await Promise.all(ids.map((id) => getGateSeen(id)));
    return Object.fromEntries(ids.map((id, i) => [id, times[i] ?? null]));
  } catch (error) {
    console.warn(`Gate times unreadable: ${describeError(error)}`);
    return null;
  }
}

/**
 * The Status section: database, code key, the install backfill, the directory, the bypass list,
 * the hourly sweep's parts and when the gate was last seen.
 */
async function statusData(): Promise<StatusData> {
  const [db, backfill, bypasses, empty, sweep, seen] = await Promise.all([
    dbStatus(),
    getBackfillState(),
    recentBypasses(),
    directoryEmpty(),
    sweepParts(),
    getPolicy().then(gateSeen),
  ]);
  return {
    db,
    codeKeyPresent: isCodeKeyPresent(),
    backfill: backfill
      ? {
          done: backfill.done,
          pages: backfill.pages,
          classified: backfill.classified,
          scored: backfill.queued,
          lastError: backfill.lastError,
        }
      : null,
    bypasses,
    directoryEmpty: empty,
    sweep,
    gateSeen: seen,
  };
}

resolver.define<unknown, SetupResponse>('getSetup', () =>
  asAdmin('getSetup', async () => {
    const [desks, policy, status, securityProjects] = await Promise.all([
      listServiceDesks(),
      getPolicy(),
      statusData(),
      listProjectsWithIssueTypes().catch((error: unknown) => {
        // The rest of the page still loads; the picker then offers only None.
        console.warn(`Projects unreadable for the security destination: ${describeError(error)}`);
        return [];
      }),
    ]);
    const withTypes: AdminDesk[] = await Promise.all(
      desks.map(async (d) => {
        const types = await readRequestTypes(d.id);
        return { ...d, requestTypes: types ?? [], readable: types !== null };
      }),
    );
    const zones = Intl.supportedValuesOf('timeZone');
    return {
      ...status,
      desks: withTypes,
      missingTypes: missingTypes(policy, withTypes),
      securityProjects,
      policy,
      timeZones: zones.includes('UTC') ? zones : ['UTC', ...zones],
      isDevelopment: isDevelopment(),
    };
  }),
);

/** The Status section's Refresh: re-reads the whole section, without reloading the page. */
resolver.define<unknown, StatusResponse>('getStatus', () => asAdmin('getStatus', statusData));

const PREVIEW_PAGES = 10;

/**
 * How many open requests of these types exist (enforce-mode warning, D14). "capped" means there
 * may be more: too many pages, or a project that couldn't be searched.
 */
async function countOpen(
  policy: Policy,
  typeIds: readonly string[],
): Promise<{ count: number; capped: boolean }> {
  if (typeIds.length === 0) return { count: 0, capped: false };
  const projects = [
    ...new Set(typeIds.map((id) => policy.mappings[id]?.projectId).filter((p): p is string => !!p)),
  ];
  const typeFieldId = await getRequestTypeFieldId();
  if (!typeFieldId || projects.length === 0) return { count: 0, capped: false };
  const wanted = new Set(typeIds);
  let count = 0;
  let capped = false;
  let pages = 0;
  // One project at a time: a deleted one fails its own search, not the save (audit C8, C10).
  for (const projectId of projects) {
    let token: string | null = null;
    try {
      do {
        if (pages >= PREVIEW_PAGES) return { count, capped: true };
        pages += 1;
        const result = await searchOpenRequests([projectId], typeFieldId, token, 100);
        count += result.issues.filter((i) => i.requestTypeId && wanted.has(i.requestTypeId)).length;
        token = result.nextPageToken;
      } while (token);
    } catch (error) {
      console.warn(`Open requests not counted project=${projectId}: ${describeError(error)}`);
      capped = true;
    }
  }
  return { count, capped };
}

resolver.define<PolicyPayload, PreviewResponse>('previewMappingChange', ({ payload }) =>
  asAdmin('previewMappingChange', async () => {
    const current = await getPolicy();
    const draft = normalisePolicy(payload?.policy);
    const diff = diffMappings(current, draft);
    const enforce = draft.mode === 'enforce';
    // Audit C10: turning Enforce on affects every mapped type, not just the new ones.
    const switching = enforce && current.mode !== 'enforce';
    const mapped = Object.keys(draft.mappings);
    const { count, capped } = enforce
      ? await countOpen(draft, switching ? mapped : diff.added)
      : { count: 0, capped: false };
    const seen = switching ? await gateSeen(draft) : null;
    return {
      added: diff.added.length,
      removed: diff.removed.length,
      openRequests: count,
      capped,
      enforce,
      switching,
      unseenTypeIds: seen ? mapped.filter((id) => seen[id] === null) : [],
    };
  }),
);

/**
 * Finding 12: the browser sends ids, but only Jira decides them. Every mapping and the
 * confirmation type are rebuilt from Jira's own service desks and request types, unknown ones
 * are refused, and the confirmation type must be hidden from the portal (D1).
 *
 * Audit C33: what is already stored is never refused for having disappeared from Jira, or the first
 * deleted request type would block every later save. A stored mapping is kept exactly as it was
 * (its requests stay gated) until the admin removes it; an unchanged confirmation type or security
 * destination is kept too. Only a new choice must be found in Jira.
 */
async function rebuildFromJira(
  draft: Policy,
  current: Policy,
): Promise<{ ok: true; policy: Policy } | { ok: false; errors: string[] }> {
  const desks = new Map((await listServiceDesks()).map((d) => [d.id, d]));
  const typeCache = new Map<string, RequestTypeInfo[] | null>();
  const typesOf = async (deskId: string): Promise<RequestTypeInfo[]> => {
    const cached = typeCache.get(deskId);
    if (cached !== undefined) return cached ?? [];
    const types = await readRequestTypes(deskId);
    typeCache.set(deskId, types);
    return types ?? [];
  };
  const errors: string[] = [];
  const mappings: Record<string, MappedType> = {};
  for (const m of Object.values(draft.mappings)) {
    const desk = desks.get(m.serviceDeskId);
    const type = desk ? (await typesOf(desk.id)).find((t) => t.id === m.requestTypeId) : undefined;
    if (!desk || !type) {
      const stored = current.mappings[m.requestTypeId];
      if (stored) mappings[m.requestTypeId] = stored;
      else errors.push(`Request type ${m.requestTypeId} was not found in Jira. Reload the page.`);
      continue;
    }
    mappings[type.id] = {
      requestTypeId: type.id,
      serviceDeskId: desk.id,
      projectId: desk.projectId,
      category: m.category,
    };
  }
  let confirmation: Policy['confirmation'] = null;
  if (draft.confirmation) {
    const desk = desks.get(draft.confirmation.serviceDeskId);
    const type = desk
      ? (await typesOf(desk.id)).find((t) => t.id === draft.confirmation?.requestTypeId)
      : undefined;
    if (!desk || !type) {
      if (current.confirmation?.requestTypeId === draft.confirmation.requestTypeId) {
        confirmation = current.confirmation;
      } else {
        errors.push('The confirmation request type was not found in Jira. Reload the page.');
      }
    } else if (!type.hidden) {
      errors.push(
        `"${type.name}" is visible on the help center. The confirmation type must be hidden from the portal (no portal group).`,
      );
    } else {
      confirmation = {
        requestTypeId: type.id,
        serviceDeskId: desk.id,
        projectId: desk.projectId,
      };
    }
  }
  let securityDestination: Policy['securityDestination'] = null;
  if (draft.securityDestination) {
    const wanted = draft.securityDestination;
    const stored = current.securityDestination;
    const unchanged =
      stored?.projectId === wanted.projectId && stored.issueTypeId === wanted.issueTypeId;
    const project = unchanged
      ? undefined
      : (await listProjectsWithIssueTypes()).find((p) => p.id === wanted.projectId);
    const type = project?.issueTypes.find((t) => t.id === wanted.issueTypeId);
    if (unchanged) {
      securityDestination = stored;
    } else if (!project || !type) {
      errors.push('The security project or issue type was not found in Jira. Reload the page.');
    } else {
      securityDestination = { projectId: project.id, issueTypeId: type.id };
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, policy: { ...draft, mappings, confirmation, securityDestination } };
}

/** The ledger entry for a settings change, written before the change is live (audit C16). */
async function recordPolicyChange(
  current: Policy,
  next: Policy,
  actorAccountId: string | null,
): Promise<void> {
  const diff = diffMappings(current, next);
  await writeLedger({
    eventId: `policy.changed:${next.version}`,
    checkId: null,
    issueId: null,
    eventType: 'policy.changed',
    actorAccountId,
    data: {
      version: next.version,
      mode: next.mode,
      previousMode: current.mode,
      added: diff.added,
      removed: diff.removed,
      recategorised: diff.recategorised,
      mappedTypes: Object.keys(next.mappings).sort(),
      confirmationTypeId: next.confirmation?.requestTypeId ?? null,
      fallbackTimeZone: next.fallbackTimeZone,
      ownerResponseMinutes: next.ownerResponseMinutes,
      proofHours: next.proofHours,
      securityProjectId: next.securityDestination?.projectId ?? null,
      securityIssueTypeId: next.securityDestination?.issueTypeId ?? null,
      lockdownEnabled: next.lockdown.enabled,
      lockdownHours: next.lockdown.hours,
      retentionEnabled: next.retention.enabled,
      retentionDays: next.retention.days,
      overridesEnabled: next.overrides.enabled,
    },
  });
}

resolver.define<PolicyPayload, SaveResponse>('savePolicy', ({ payload, context }) =>
  asAdmin('savePolicy', async () => {
    const current = await getPolicy();
    const raw = (payload?.policy ?? {}) as unknown as Record<string, unknown>;
    if (
      raw.ownerResponseMinutes !== undefined &&
      normaliseResponseMinutes(raw.ownerResponseMinutes) !== Number(raw.ownerResponseMinutes)
    ) {
      return {
        error: 'The owner response window must be a whole number of minutes from 1 to 1440.',
      };
    }
    // D81: refused, never quietly replaced by the default.
    if (
      raw.proofHours !== undefined &&
      normaliseProofHours(raw.proofHours) !== Number(raw.proofHours ?? Number.NaN)
    ) {
      return {
        error: `A proof must last a whole number of hours from ${MIN_PROOF_HOURS} to ${MAX_PROOF_HOURS}.`,
      };
    }
    const rawLockdown = raw.lockdown as { hours?: unknown } | undefined;
    if (
      rawLockdown?.hours !== undefined &&
      normaliseLockdown(rawLockdown).hours !== Number(rawLockdown.hours)
    ) {
      return {
        error: `The lockdown must last a whole number of hours from 1 to ${MAX_LOCKDOWN_HOURS}.`,
      };
    }
    // D73: an invalid retention period is refused, never quietly replaced by the default.
    const rawRetention = raw.retention as { days?: unknown } | undefined;
    if (
      rawRetention?.days !== undefined &&
      normaliseRetention(rawRetention).days !== Number(rawRetention.days)
    ) {
      return {
        error: `Keep finished checks for a whole number of days from ${MIN_RETENTION_DAYS} to ${MAX_RETENTION_DAYS}.`,
      };
    }
    const normalised = normalisePolicy(payload?.policy);
    const errors = validatePolicy(normalised);
    if (errors.length > 0) return { error: errors.join(' ') };
    const rebuilt = await rebuildFromJira(normalised, current);
    if (!rebuilt.ok) return { error: rebuilt.errors.join(' ') };
    let next: Policy;
    try {
      next = await putPolicy({ ...rebuilt.policy, updatedAtMs: Date.now() }, current, (saved) =>
        recordPolicyChange(current, saved, viewerFromContext(context)),
      );
    } catch (error) {
      if (error instanceof ConflictError || error instanceof NotRecordedError) {
        return { error: error.message };
      }
      throw error;
    }
    const diff = diffMappings(current, next);
    let backfillNote = '';
    if (diff.added.length + diff.removed.length + diff.recategorised.length > 0) {
      const removedProjects = diff.removed
        .map((id) => current.mappings[id]?.projectId)
        .filter((p): p is string => !!p);
      const run = await startBackfill(next, 'mapping', diff.removed, removedProjects);
      backfillNote = run ? ' Open requests are being re-classified in the background.' : '';
    }
    return { ok: true, message: `Saved (version ${next.version}).${backfillNote}`, policy: next };
  }),
);

resolver.define<unknown, ActionResponse>('runMigrationsNow', () =>
  asAdmin<ActionResponse>('runMigrationsNow', async () => {
    const { jobId } = await migrationsQueue.push({ body: { reason: 'admin' } });
    console.log(`Migrations queued by an admin, job ${jobId}`);
    return {
      ok: true,
      tone: 'information',
      message: 'Upgrade queued. Refresh in a minute to see the status.',
    };
  }),
);

// Verify chain moved to the dashboard's Ledger tab (Phase 3, amendment 6): src/forge/ledgerVerify.ts.

// ---------- demo scenarios (D68) ----------

const NO_VIEWER = 'Countersign could not tell who you are. Reload the page and try again.';

resolver.define<unknown, DemoStatusResponse>('getDemoStatus', () =>
  asAdmin<DemoStatusResponse>('getDemoStatus', () => demoStatus()),
);

resolver.define<unknown, ActionResponse>('setupDemoPeople', ({ context }) =>
  asAdmin<ActionResponse>('setupDemoPeople', async () =>
    setupDemoPeople(await getPolicy(), viewerFromContext(context)),
  ),
);

resolver.define<DemoDirectoryPayload, ActionResponse>(
  'setupDemoDirectory',
  ({ payload, context }) =>
    asAdmin<ActionResponse>('setupDemoDirectory', async () => {
      const admin = viewerFromContext(context);
      if (!admin) return { error: NO_VIEWER };
      const seat = asId(payload?.seatAccountId ?? null);
      return setupDemoDirectory(admin, seat, Date.now());
    }),
);

resolver.define<DemoScenarioPayload, ActionResponse>('setupDemoScenario', ({ payload, context }) =>
  asAdmin<ActionResponse>('setupDemoScenario', async () => {
    const admin = viewerFromContext(context);
    if (!admin) return { error: NO_VIEWER };
    const key = SCENARIO_KEYS.find((k) => k === payload?.scenario);
    if (!key) return { error: 'No such demo scenario.' };
    return setupDemoScenario(await getPolicy(), admin, key);
  }),
);

resolver.define<unknown, ActionResponse>('removeDemoData', ({ context }) =>
  asAdmin<ActionResponse>('removeDemoData', () => removeDemoData(viewerFromContext(context))),
);

// ---------- demo history (D65) ----------

resolver.define<unknown, ActionResponse>('loadDemoHistory', ({ context }) =>
  asAdmin<ActionResponse>('loadDemoHistory', async () =>
    loadDemoHistory(await getPolicy(), viewerFromContext(context), Date.now()),
  ),
);

resolver.define<unknown, ActionResponse>('removeDemoHistory', ({ context }) =>
  asAdmin<ActionResponse>('removeDemoHistory', () =>
    removeDemoHistory(viewerFromContext(context), Date.now()),
  ),
);

// ---------- directory (D38, D40) ----------

async function importStatusView(): Promise<ImportStatusView> {
  const { baselineDone, progress } = await getImportStatus();
  const phase = importPhase(progress, Date.now());
  return {
    baselineDone,
    phase,
    written: progress?.written ?? 0,
    total: progress?.total ?? 0,
    text: progress ? importProgressText(progress, phase) : null,
  };
}

resolver.define<unknown, DirectoryResponse>('getDirectory', () =>
  asAdmin<DirectoryResponse>('getDirectory', async () => {
    try {
      const [{ entries, capped }, importStatus] = await Promise.all([
        listDirectory(),
        importStatusView(),
      ]);
      return {
        ready: true,
        capped,
        template: CSV_TEMPLATE,
        importStatus,
        entries: entries.map((e) => ({
          accountId: e.accountId,
          managerAccountId: e.managerAccountId,
          phoneMasked: e.phoneMasked,
          privileged: e.privileged,
          source: e.source,
          updatedAtMs: e.updatedAtMs,
        })),
      };
    } catch (error) {
      if (!isMissingTable(error)) throw error;
      return {
        ready: false,
        template: CSV_TEMPLATE,
        message: 'The directory needs the database upgrade. Run upgrade now, then refresh.',
      };
    }
  }),
);

const MAX_CSV_CHARS = 70_000;

resolver.define<ImportPayload, ImportResponse>('importDirectory', ({ payload, context }) =>
  asAdmin<ImportResponse>('importDirectory', async () => {
    const csv = typeof payload?.csv === 'string' ? payload.csv : '';
    if (csv.length > MAX_CSV_CHARS) {
      return { ok: false, errors: [{ line: 0, message: 'The file is too large.' }] };
    }
    return importDirectory(csv, viewerFromContext(context));
  }),
);

resolver.define<RemovePersonPayload, ActionResponse>('removePerson', ({ payload, context }) =>
  asAdmin<ActionResponse>('removePerson', async () => {
    const accountId = typeof payload?.accountId === 'string' ? payload.accountId : '';
    if (!accountId) return { ok: false, tone: 'error', message: 'No person was chosen.' };
    const removed = await removeFromDirectory(accountId, viewerFromContext(context));
    switch (removed) {
      case 'removed':
        return { ok: true, tone: 'success', message: 'Removed from the directory.' };
      case 'absent':
        return { ok: false, tone: 'information', message: 'That person was already removed.' };
      case 'import_running':
        return { ok: false, tone: 'warning', message: IMPORT_RUNNING_MESSAGE };
    }
  }),
);

resolver.define<unknown, ImportStatusResponse>('getImportStatus', () =>
  asAdmin<ImportStatusResponse>('getImportStatus', importStatusView),
);

resolver.define<unknown, ActionResponse>('resumeImport', () =>
  asAdmin<ActionResponse>('resumeImport', async () => {
    const resumed = await resumeStalledImport();
    return resumed
      ? { ok: true, tone: 'information', message: 'Import resumed.' }
      : {
          ok: false,
          tone: 'information',
          message: 'The import is still running or has finished. Refresh.',
        };
  }),
);

// ---------- personal data and retention (Phase 3.1, D71 to D73) ----------

const PREVIEW_CAP = 10_000;

resolver.define<unknown, PrivacyStatusResponse>('getPrivacyStatus', () =>
  asAdmin<PrivacyStatusResponse>('getPrivacyStatus', async () => {
    const now = Date.now();
    const [cycle, pending] = await Promise.all([
      getPrivacyCycle(),
      isMigrationPending(OVERRIDES_MIGRATION),
    ]);
    const testSeed = isDevelopment() && !pending ? await closedTestAccountState() : null;
    return {
      ready: !pending,
      cycle: cycle.cycle,
      state: cycle.state,
      stateText: privacyStateText(cycle, now),
      inProgress: cycleInProgress(cycle),
      lastRunAtMs: cycle.lastRunAtMs,
      finishedAtMs: cycle.finishedAtMs,
      nextAtMs: nextCycleAtMs(cycle),
      waitUntilMs: cycle.waitUntilMs !== null && cycle.waitUntilMs > now ? cycle.waitUntilMs : null,
      counts: cycle.counts,
      testSeed,
    };
  }),
);

resolver.define<RetentionPreviewPayload, RetentionPreviewResponse>(
  'previewRetention',
  ({ payload }) =>
    asAdmin<RetentionPreviewResponse>('previewRetention', async () => {
      const days = normaliseRetention({ days: payload?.days }).days;
      if (Number(payload?.days) !== days) {
        return {
          error: `Keep finished checks for a whole number of days from ${MIN_RETENTION_DAYS} to ${MAX_RETENTION_DAYS}.`,
        };
      }
      if (await isMigrationPending(OVERRIDES_MIGRATION)) {
        return { error: 'The database upgrade (v012) has not run yet. Run upgrade now first.' };
      }
      const count = await countPurgeable(retentionCutoff(Date.now(), days), PREVIEW_CAP);
      const capped = count >= PREVIEW_CAP;
      return { days, count, capped, text: retentionPreviewText(count, days, capped) };
    }),
);

resolver.define<unknown, RetentionStatusResponse>('getRetentionStatus', () =>
  asAdmin<RetentionStatusResponse>('getRetentionStatus', async () => {
    if (await isMigrationPending(OVERRIDES_MIGRATION)) return { ready: false, last: null };
    const [row] = await listLedgerByType('retention.purged', 1);
    const checks = row && typeof row.data.checks === 'number' ? row.data.checks : 0;
    return { ready: true, last: row ? { atMs: row.createdAtMs, checks } : null };
  }),
);

// ---------- probes (development only) ----------

resolver.define<unknown, ActionResponse>('runPrivacyProbe', () =>
  asAdmin<ActionResponse>('runPrivacyProbe', runPrivacyProbe),
);

const DEV_ONLY: ActionResponse = {
  ok: false,
  tone: 'error',
  message: 'Probes run only in the development environment.',
};

/** P13: Atlassian's closed test account, so a reporting cycle has a closed account to erase. */
resolver.define<unknown, ActionResponse>('seedClosedTestAccount', ({ context }) =>
  asAdmin<ActionResponse>('seedClosedTestAccount', async () => {
    if (!isDevelopment()) return DEV_ONLY;
    if (await isMigrationPending(OVERRIDES_MIGRATION)) {
      return { ok: false, tone: 'warning', message: 'Run upgrade now first (v012).' };
    }
    const now = Date.now();
    await seedClosedTestAccount(now);
    // The test account is the actor, so its people ref exists and the erasure can unlink it.
    await writeLedger({
      eventId: `privacy.test_seeded:${now}`,
      checkId: null,
      issueId: null,
      eventType: 'privacy.test_seeded',
      actorAccountId: CLOSED_TEST_ACCOUNT,
      data: { seededBy: await storedActor(viewerFromContext(context)) },
    });
    return {
      ok: true,
      tone: 'success',
      message:
        "Seeded Atlassian's closed test account. The next reporting cycle should report it closed and erase it. Use Start a cycle now, or wait for the next hourly sweep.",
    };
  }),
);

resolver.define<unknown, ActionResponse>('removeClosedTestAccount', ({ context }) =>
  asAdmin<ActionResponse>('removeClosedTestAccount', async () => {
    if (!isDevelopment()) return DEV_ONLY;
    const now = Date.now();
    await removeClosedTestAccount(now);
    await writeLedger({
      eventId: `privacy.test_removed:${now}`,
      checkId: null,
      issueId: null,
      eventType: 'privacy.test_removed',
      actorAccountId: viewerFromContext(context),
      data: {},
    });
    return { ok: true, tone: 'success', message: 'Removed the closed test account seed.' };
  }),
);

/**
 * P13: starts a reporting cycle now instead of waiting for the 7 days, by clearing the last
 * finish. Development only: production never reports an account more often than once a cycle.
 */
resolver.define<unknown, ActionResponse>('startPrivacyCycleNow', () =>
  asAdmin<ActionResponse>('startPrivacyCycleNow', async () => {
    if (!isDevelopment()) return DEV_ONLY;
    const cycle = await getPrivacyCycle();
    if (cycleInProgress(cycle)) {
      return { ok: false, tone: 'information', message: 'A cycle is already in progress.' };
    }
    await putPrivacyCycle({ ...cycle, finishedAtMs: null, startedAtMs: null, waitUntilMs: null });
    return {
      ok: true,
      tone: 'information',
      message: 'The next hourly sweep starts a reporting cycle.',
    };
  }),
);

/** P14: purges one finished check by key, whatever its age (TESTING RT-2). */
resolver.define<PurgeOnePayload, ActionResponse>('purgeOneForTest', ({ payload, context }) =>
  asAdmin<ActionResponse>('purgeOneForTest', async () => {
    const key = exportRequestKey(payload?.issueKey);
    if (!key) return { ok: false, tone: 'error', message: 'Enter a request key, such as ITH-42.' };
    return purgeOneForTest(key, viewerFromContext(context));
  }),
);

export const adminPageHandler = resolver.getDefinitions();
