// The directory import and removal (D38, D40), called from the admin page, and the directory
// queue's consumer (the import's writes and the one-off baseline).
//
// The import resolver does everything that needs the admin's own session: parse, find each
// person as the admin, plan, and refuse on any error, so nothing is written unless every row is
// good. It also encrypts the numbers and works out each person's changes, takes the import lock,
// stores the job encrypted in KVS and queues it. The consumer then writes each row, followed by
// its per-person ledger entries (D40), and finishes with the counts-only summary.
//
// People appear in the ledger only as opaque refs (D39); numbers only as masks. Never logged.
import { randomBytes, randomUUID } from 'crypto';
import type { AsyncEvent } from '@forge/events';
import {
  directoryChanges,
  directoryEventId,
  matchEmail,
  parseDirectoryCsv,
  personKeyText,
  planImport,
  setAtAfterImport,
  type DirectoryChange,
  type DirectorySource,
  type ImportError,
  type ImportPlan,
  type Match,
  type PersonKey,
  type ResolvedRow,
} from '../core/directory';
import {
  BASELINE_PENDING_MESSAGE,
  IMPORT_RUNNING_MESSAGE,
  importPhase,
  type ImportProgress,
} from '../core/directoryText';
import type { JsonObject } from '../core/ledger';
import { actorFromRef } from '../core/peopleRef';
import { encryptPhone, hashPhone, maskPhone } from '../core/phone';
import { getUser, searchUsers } from './jira';
import {
  deleteJob,
  getBaseline,
  getBaselineProgress,
  getImportLock,
  clearPendingRemoval,
  getImportProgress,
  getJobMeta,
  getPendingRemoval,
  getJobPiece,
  hasInitialImport,
  JOB_PIECE_ROWS,
  markInitialImport,
  putBaseline,
  putBaselineProgress,
  putImportProgress,
  putJob,
  putPendingRemoval,
  releaseImportLock,
  takeImportLock,
  type JobMeta,
  type JobRow,
  type PendingRemoval,
} from './kvs/directory';
import { directoryQueue, type DirectoryJob } from './queues';
import { getPhoneKeys, isCodeKeyPresent } from './secrets';
import { describeError } from './sql/db';
import {
  existingEntries,
  getDirectoryEntry,
  listDirectoryAfter,
  removeDirectoryEntry,
  upsertDirectoryEntry,
} from './sql/directory';
import { storedActor, writeLedger } from './sql/ledger';
import { refForAccount } from './sql/people';

export type ImportOutcome =
  | { ok: true; counts: ImportPlan['counts']; running: true; importId: string }
  | { ok: false; errors: ImportError[] };

const LOOKUP_CONCURRENCY = 4;

/**
 * One person, by email or account id: an exact visible email, or an active account that isn't an
 * app. Every person and manager in a directory import is found this way.
 */
export async function lookUp(key: PersonKey): Promise<Match> {
  try {
    if (key.kind === 'email') return matchEmail(key.email, await searchUsers(key.email));
    const user = await getUser(key.accountId);
    if (!user) return { ok: false, message: 'No account has this id.' };
    if (user.accountType === 'app')
      return { ok: false, message: 'This id is an app, not a person.' };
    if (!user.active) return { ok: false, message: 'This account is deactivated.' };
    return { ok: true, accountId: user.accountId };
  } catch (error) {
    console.warn(`Directory lookup failed: ${describeError(error)}`);
    return { ok: false, message: "Jira couldn't be asked about this person. Try again." };
  }
}

/** Looks each distinct person up once, a few at a time. */
async function lookUpAll(keys: readonly PersonKey[]): Promise<Map<string, Match>> {
  const distinct = new Map<string, PersonKey>();
  for (const k of keys) distinct.set(personKeyText(k), k);
  const entries = [...distinct.entries()];
  const out = new Map<string, Match>();
  for (let i = 0; i < entries.length; i += LOOKUP_CONCURRENCY) {
    const batch = entries.slice(i, i + LOOKUP_CONCURRENCY);
    const results = await Promise.all(batch.map(([, k]) => lookUp(k)));
    batch.forEach(([text], j) => {
      const r = results[j];
      if (r) out.set(text, r);
    });
  }
  return out;
}

const refusal = (message: string): ImportOutcome => ({ ok: false, errors: [{ line: 0, message }] });

export async function importDirectory(
  csv: string,
  actorAccountId: string | null,
): Promise<ImportOutcome> {
  // D40: the baseline records the directory as it was before per-person entries began.
  if (!(await getBaseline())) return refusal(BASELINE_PENDING_MESSAGE);
  if (await getImportLock()) return refusal(IMPORT_RUNNING_MESSAGE);

  const parsed = parseDirectoryCsv(csv);
  if (parsed.errors.length > 0) return { ok: false, errors: parsed.errors };
  const needsKey = parsed.rows.some((r) => r.phone !== null);
  if (needsKey && !isCodeKeyPresent()) {
    return refusal(
      "Phone numbers can't be stored until the app's encrypted COUNTERSIGN_CODE_KEY variable is set. Remove the phone column or set the key first.",
    );
  }

  const found = await lookUpAll(
    parsed.rows.flatMap((r) => (r.manager ? [r.person, r.manager] : [r.person])),
  );
  const errors: ImportError[] = [];
  const resolved: ResolvedRow[] = [];
  for (const row of parsed.rows) {
    const person = found.get(personKeyText(row.person));
    const manager = row.manager ? found.get(personKeyText(row.manager)) : null;
    if (!person?.ok) {
      errors.push({ line: row.line, message: `Person: ${person?.message ?? 'not found.'}` });
      continue;
    }
    if (manager && !manager.ok) {
      errors.push({ line: row.line, message: `Manager: ${manager.message}` });
      continue;
    }
    resolved.push({
      line: row.line,
      accountId: person.accountId,
      managerAccountId: manager?.ok ? manager.accountId : null,
      phone: row.phone,
      privileged: row.privileged,
    });
  }
  if (errors.length > 0) return { ok: false, errors };

  // Audit finding 7: the lock is taken before anything the plan depends on is read. The entries
  // compared, the "first import" flag and the times kept all belong to one moment that no other
  // import or removal can change, because they need the same lock.
  const importId = randomUUID();
  const now = Date.now();
  if (!(await takeImportLock(importId, now))) return refusal(IMPORT_RUNNING_MESSAGE);
  let queued = false;
  try {
    const outcome = await planAndQueue(importId, now, actorAccountId, resolved, needsKey);
    queued = outcome.ok;
    return outcome;
  } finally {
    // Nothing was written to the directory unless the job was queued: give the lock back so the
    // admin can correct the file and retry.
    if (!queued) await releaseImportLock(importId).catch(() => undefined);
  }
}

async function planAndQueue(
  importId: string,
  now: number,
  actorAccountId: string | null,
  resolved: ResolvedRow[],
  needsKey: boolean,
): Promise<ImportOutcome> {
  // Audit finding 10: a stopped removal is recorded before an import can add the row back.
  await finishPendingRemoval();
  const keys = needsKey ? getPhoneKeys() : null;
  const existing = await existingEntries(resolved.map((r) => r.accountId));
  const plan = planImport(resolved, existing, (e164) => {
    if (!keys) throw new Error('Phone keys are not available');
    return hashPhone(keys.hash, e164);
  });
  if (plan.errors.length > 0) return { ok: false, errors: plan.errors };

  const initial = !(await hasInitialImport());
  const rows: JobRow[] = plan.actions
    .filter((a) => a.action !== 'unchanged')
    .map(({ row, phoneHash }) => {
      const before = existing.get(row.accountId) ?? null;
      const phoneMasked = row.phone ? maskPhone(row.phone) : null;
      const changes = directoryChanges(
        before ? { ...before, phoneMasked: before.phoneMasked ?? null } : null,
        {
          managerAccountId: row.managerAccountId,
          phoneHash,
          phoneMasked,
          privileged: row.privileged,
        },
      );
      const changed = (type: DirectoryChange['type']) => changes.some((c) => c.type === type);
      return {
        accountId: row.accountId,
        managerAccountId: row.managerAccountId,
        // The clear number never enters a queue or storage: it is encrypted here.
        phoneEnc:
          row.phone && keys
            ? encryptPhone(keys.encrypt, row.accountId, row.phone, randomBytes)
            : null,
        phoneMasked,
        phoneHash,
        privileged: row.privileged,
        managerSetAtMs: setAtAfterImport({
          changed: changed('directory.manager_changed'),
          initial,
          importAtMs: now,
          previous: before?.managerSetAtMs,
        }),
        phoneSetAtMs: setAtAfterImport({
          changed: changed('directory.phone_changed'),
          initial,
          importAtMs: now,
          previous: before?.phoneSetAtMs,
        }),
        changes,
      };
    });

  const meta: JobMeta = {
    importId,
    actorAccountId,
    createdAtMs: now,
    initial,
    pieces: Math.ceil(rows.length / JOB_PIECE_ROWS),
    total: rows.length,
    counts: plan.counts,
  };
  await putJob(meta, rows);
  await putImportProgress({
    importId,
    state: 'running',
    total: rows.length,
    written: 0,
    startedAtMs: now,
    updatedAtMs: now,
    counts: plan.counts,
  });
  await directoryQueue.push({ body: { kind: 'import', importId } });
  console.log(
    `Directory import queued import=${importId} rows=${plan.counts.rows} toWrite=${rows.length} initial=${initial}`,
  );
  return { ok: true, running: true, importId, counts: plan.counts };
}

// ---------- the directory queue's consumer ----------

/** Leaves time for the summary and the continuation within the 900 s function timeout. */
const BUDGET_MS = 600_000;
const PROGRESS_EVERY = 10;
const BASELINE_PAGE = 100;

export async function runDirectoryJob(event: AsyncEvent<DirectoryJob>): Promise<void> {
  const job = event.body;
  if (job.kind === 'baseline') {
    await runBaseline();
    return;
  }
  if (job.kind === 'import' && typeof job.importId === 'string') {
    await runImport(job.importId);
    return;
  }
  console.warn(`Directory job dropped: unknown kind job=${event.jobId}`);
}

/** The ledger data for one change: people as refs, numbers as masks (D39, D40). */
async function changeData(change: DirectoryChange, person: string): Promise<JsonObject> {
  switch (change.type) {
    case 'directory.manager_changed':
      return {
        person,
        oldManager: await storedActor(change.oldManager),
        newManager: await storedActor(change.newManager),
      };
    case 'directory.privileged_changed':
      return { person, old: change.old, new: change.new };
    case 'directory.phone_changed':
      return {
        person,
        oldMasked: change.oldMasked,
        newMasked: change.newMasked,
        ...(change.sameLastDigits ? { sameLastDigits: true } : {}),
      };
  }
}

/** Writes the row first, then its entries: the ledger never claims a change that wasn't made. */
async function writeRow(meta: JobMeta, row: JobRow): Promise<void> {
  await writeLedgeredRow(row, 'csv', meta.importId, meta.actorAccountId);
}

/**
 * One row and its per-person entries (D40), for an import and for step 12's demo rows (D68),
 * which use source 'demo' and their own run id. People appear only as refs, numbers as masks.
 */
export async function writeLedgeredRow(
  row: JobRow,
  source: DirectorySource,
  runId: string,
  actorAccountId: string | null,
): Promise<void> {
  await upsertDirectoryEntry(
    {
      accountId: row.accountId,
      managerAccountId: row.managerAccountId,
      phoneEnc: row.phoneEnc,
      phoneMasked: row.phoneMasked,
      phoneHash: row.phoneHash,
      privileged: row.privileged,
      source,
      managerSetAtMs: row.managerSetAtMs,
      phoneSetAtMs: row.phoneSetAtMs,
    },
    Date.now(),
  );
  if (row.changes.length === 0) return;
  const ref = await refForAccount(row.accountId);
  const person = actorFromRef(ref);
  for (const change of row.changes) {
    await writeLedger({
      eventId: directoryEventId(change.type, runId, ref),
      checkId: null,
      issueId: null,
      eventType: change.type,
      actorAccountId,
      data: await changeData(change, person),
    });
  }
}

async function finishImport(meta: JobMeta, progress: ImportProgress): Promise<void> {
  await writeLedger({
    eventId: `directory.imported:${meta.importId}`,
    checkId: null,
    issueId: null,
    eventType: 'directory.imported',
    actorAccountId: meta.actorAccountId,
    data: { importId: meta.importId, ...meta.counts },
  });
  if (meta.initial) await markInitialImport(`import:${meta.importId}`, Date.now());
  await deleteJob(meta.importId, meta.pieces);
  await putImportProgress({
    ...progress,
    state: 'done',
    written: meta.total,
    updatedAtMs: Date.now(),
  });
  await releaseImportLock(meta.importId);
  const c = meta.counts;
  console.log(
    `Directory imported import=${meta.importId} rows=${c.rows} added=${c.added} updated=${c.updated} unchanged=${c.unchanged}`,
  );
}

export async function runImport(importId: string): Promise<void> {
  const started = Date.now();
  const progress = await getImportProgress();
  if (!progress || progress.importId !== importId || progress.state !== 'running') {
    console.log(`Directory import job dropped import=${importId}: not the running import`);
    return;
  }
  const meta = await getJobMeta(importId);
  if (!meta) {
    // The job is deleted only after the summary is written: the import had finished.
    await putImportProgress({ ...progress, state: 'done', updatedAtMs: Date.now() });
    await releaseImportLock(importId);
    console.warn(`Directory import job already finished import=${importId}; marked done`);
    return;
  }
  const pieces = new Map<number, JobRow[]>();
  let written = progress.written;
  while (written < meta.total) {
    if (Date.now() - started > BUDGET_MS) {
      await putImportProgress({ ...progress, written, updatedAtMs: Date.now() });
      await directoryQueue.push({ body: { kind: 'import', importId } });
      console.log(`Directory import continues import=${importId} written=${written}/${meta.total}`);
      return;
    }
    const n = Math.floor(written / JOB_PIECE_ROWS);
    let piece = pieces.get(n);
    if (!piece) {
      piece = (await getJobPiece(importId, n)) ?? undefined;
      if (!piece) throw new Error(`Directory import job piece ${n} is missing`);
      pieces.set(n, piece);
    }
    const row = piece[written % JOB_PIECE_ROWS];
    if (!row) throw new Error(`Directory import job row ${written} is missing`);
    await writeRow(meta, row);
    written += 1;
    if (written % PROGRESS_EVERY === 0 && written < meta.total) {
      await putImportProgress({ ...progress, written, updatedAtMs: Date.now() });
    }
  }
  await finishImport(meta, progress);
}

/**
 * D40's baseline: one `directory.baseline` entry per row that existed before per-person entries
 * began, so the trail has no gap. Runs once, paged, with continuations. If it found rows (a site
 * that already had a directory), it is also the initial import that D41 and D42 exempt.
 */
export async function runBaseline(): Promise<void> {
  const started = Date.now();
  if (await getBaseline()) return;
  let progress = (await getBaselineProgress()) ?? { afterAccountId: '', rows: 0 };
  for (;;) {
    if (Date.now() - started > BUDGET_MS) {
      await putBaselineProgress(progress);
      await directoryQueue.push({ body: { kind: 'baseline' } });
      console.log(`Directory baseline continues rows=${progress.rows}`);
      return;
    }
    const page = await listDirectoryAfter(progress.afterAccountId, BASELINE_PAGE);
    for (const e of page) {
      const ref = await refForAccount(e.accountId);
      await writeLedger({
        eventId: `directory.baseline:${ref}`,
        checkId: null,
        issueId: null,
        eventType: 'directory.baseline',
        actorAccountId: null,
        data: {
          person: actorFromRef(ref),
          manager: await storedActor(e.managerAccountId),
          privileged: e.privileged,
          phoneMasked: e.phoneMasked,
        },
      });
    }
    const last = page.at(-1);
    if (last) {
      progress = { afterAccountId: last.accountId, rows: progress.rows + page.length };
      await putBaselineProgress(progress);
    }
    if (page.length < BASELINE_PAGE) break;
  }
  if (progress.rows > 0) await markInitialImport('baseline', Date.now());
  await putBaseline({ doneAtMs: Date.now(), rows: progress.rows });
  await putBaselineProgress(null);
  console.log(`Directory baseline done rows=${progress.rows} ms=${Date.now() - started}`);
}

/** After migrations: queue the baseline until it has run once (D40). */
export async function queueBaselineIfNeeded(): Promise<void> {
  if (await getBaseline()) return;
  await directoryQueue.push({ body: { kind: 'baseline' } });
  console.log('Directory baseline queued');
}

/** The hourly sweep and the admin's Resume: restart an import whose events stopped. */
export async function resumeStalledImport(): Promise<boolean> {
  const progress = await getImportProgress();
  if (importPhase(progress, Date.now()) !== 'stalled' || !progress) return false;
  await putImportProgress({ ...progress, updatedAtMs: Date.now() });
  await directoryQueue.push({ body: { kind: 'import', importId: progress.importId } });
  console.log(`Directory import resumed import=${progress.importId} written=${progress.written}`);
  return true;
}

export interface ImportStatus {
  baselineDone: boolean;
  progress: ImportProgress | null;
}

export async function getImportStatus(): Promise<ImportStatus> {
  const [baseline, progress] = await Promise.all([getBaseline(), getImportProgress()]);
  return { baselineDone: baseline !== null, progress };
}

// ---------- removing a person ----------

export type RemoveOutcome = 'removed' | 'absent' | 'import_running';

/**
 * Removes one person's row. It takes the import lock for the moment it needs, so it never runs
 * while an import is writing. The ledger names people only by ref (D39) and keeps the old values
 * (D40): the manager, the privileged flag and the masked number.
 *
 * Audit finding 10: the removal is recorded in KVS before the row is deleted, and its ledger
 * entry has an id from that record. If the ledger write fails after the delete, the next removal,
 * the next import or the hourly sweep writes the same entry, once.
 */
export async function removeFromDirectory(
  accountId: string,
  actorAccountId: string | null,
): Promise<RemoveOutcome> {
  const owner = `remove:${randomUUID()}`;
  if (!(await takeImportLock(owner, Date.now()))) return 'import_running';
  try {
    return await removeWhileLocked(accountId, actorAccountId);
  } finally {
    await releaseImportLock(owner);
  }
}

/** The removal itself. The caller holds the import lock. */
export async function removeWhileLocked(
  accountId: string,
  actorAccountId: string | null,
): Promise<Exclude<RemoveOutcome, 'import_running'>> {
  await finishPendingRemoval();
  const before = await getDirectoryEntry(accountId);
  if (!before) return 'absent';
  const intent: PendingRemoval = {
    intentId: randomUUID(),
    accountId,
    actorAccountId,
    data: {
      person: await storedActor(accountId),
      removed: 1,
      oldManager: await storedActor(before.managerAccountId ?? null),
      wasPrivileged: before.privileged,
      oldPhoneMasked: before.phoneMasked ?? null,
    },
    atMs: Date.now(),
  };
  await putPendingRemoval(intent);
  if (!(await removeDirectoryEntry(accountId))) {
    await clearPendingRemoval(intent.intentId);
    return 'absent';
  }
  await ledgerRemoval(intent);
  await clearPendingRemoval(intent.intentId);
  console.log('Directory row removed');
  return 'removed';
}

async function ledgerRemoval(intent: PendingRemoval): Promise<void> {
  await writeLedger({
    eventId: `directory.removed:${intent.intentId}`,
    checkId: null,
    issueId: null,
    eventType: 'directory.removed',
    actorAccountId: intent.actorAccountId,
    data: intent.data,
  });
}

/**
 * Completes a removal that stopped part-way. Call it holding the import lock. The row gone means
 * the delete happened, so the entry is written (a no-op if it already was); the row still there
 * means it never happened, so there is nothing to record.
 */
async function finishPendingRemoval(): Promise<'none' | 'recorded' | 'dropped'> {
  const pending = await getPendingRemoval();
  if (!pending) return 'none';
  const row = await getDirectoryEntry(pending.accountId);
  if (!row) await ledgerRemoval(pending);
  await clearPendingRemoval(pending.intentId);
  console.log(`Pending directory removal ${row ? 'dropped' : 'recorded'}`);
  return row ? 'dropped' : 'recorded';
}

/** The hourly sweep's part: completes a stopped removal when no import or removal is running. */
export async function completePendingRemoval(): Promise<'none' | 'recorded' | 'dropped' | 'busy'> {
  if (!(await getPendingRemoval())) return 'none';
  const owner = `remove-complete:${randomUUID()}`;
  if (!(await takeImportLock(owner, Date.now()))) return 'busy';
  try {
    return await finishPendingRemoval();
  } finally {
    await releaseImportLock(owner);
  }
}
