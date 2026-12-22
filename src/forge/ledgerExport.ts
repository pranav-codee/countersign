// Ledger export (D74): the dashboard's Ledger tab exports one request's entries or a range of at
// most 5,000, page by page, and the browser builds the file (FileCard). No web trigger, no egress,
// no new scope. When the pages are read, the export is sealed: export.created records the bounds,
// the row count and a SHA-256 digest of the exported rows' hashes, so a row removed from a
// request export fails scripts/verify-ledger.mjs as surely as a changed one. The caller checks
// that the viewer is a Jira admin.
import { createHash, randomUUID } from 'crypto';
import {
  digestInput,
  EXPORT_EVENT,
  EXPORT_MAX_ROWS,
  EXPORT_PAGE,
  exportRequestKey,
  isExportFormat,
  normaliseSpec,
  resolveRange,
  sealData,
  type ExportSpec,
} from '../core/ledgerExport';
import type { LedgerRow } from '../core/ledger';
import type {
  ExportPagePayload,
  ExportPageResponse,
  ExportSealPayload,
  ExportSealResponse,
  ExportStartPayload,
  ExportStartResponse,
} from './contracts';
import { getLedgerHead } from './kvs/store';
import { isSchemaError, num, query } from './sql/db';
import { countRequestEntries, readExportPage, readLedgerHead, writeLedger } from './sql/ledger';

export interface RequestRecord {
  issueId: string;
  /** Set when there is no check: D73 purged it under the retention policy. */
  purgedAtMs: number | null;
  check: { id: string; status: string; tier: string; demo: boolean } | null;
}

/**
 * A request Countersign has a record of, by key: its check, or (D73) the classification a purge
 * left behind. Before v010 there is no purge mark, so only checks are found.
 */
export async function findRequestByKey(issueKey: string): Promise<RequestRecord | null> {
  const checks = await query<{
    id: unknown;
    issue_id: unknown;
    status: unknown;
    tier: unknown;
    demo: unknown;
  }>('SELECT id, issue_id, status, tier, demo FROM checks WHERE issue_key = ? LIMIT 1', issueKey);
  const c = checks[0];
  if (c) {
    return {
      issueId: String(c.issue_id),
      purgedAtMs: null,
      check: {
        id: String(c.id),
        status: String(c.status),
        tier: String(c.tier),
        demo: c.demo === true || c.demo === 1 || c.demo === '1',
      },
    };
  }
  try {
    const rows = await query<{ issue_id: unknown; purged_at_ms: unknown }>(
      `SELECT issue_id, purged_at_ms FROM classifications
       WHERE issue_key = ? AND purged_at_ms IS NOT NULL LIMIT 1`,
      issueKey,
    );
    const r = rows[0];
    return r ? { issueId: String(r.issue_id), purgedAtMs: num(r.purged_at_ms), check: null } : null;
  } catch (error) {
    if (isSchemaError(error)) return null;
    throw error;
  }
}

const NO_SPEC = 'The export expired. Prepare it again.';

/**
 * The browser sends the spec back with each page and the seal: re-checked here, never trusted.
 * A request's issue id is looked up again from its key, and nothing may reach past the head.
 */
async function checkedSpec(raw: unknown): Promise<ExportSpec | null> {
  const spec = normaliseSpec(raw);
  if (!spec) return null;
  const head = await readLedgerHead();
  if (!head || spec.toSeq > head.seq) return null;
  if (spec.kind === 'request') {
    const record = spec.request ? await findRequestByKey(spec.request) : null;
    if (!record || record.issueId !== spec.issueIds[0]) return null;
  }
  return spec;
}

export async function startExport(
  payload: ExportStartPayload | undefined,
): Promise<ExportStartResponse> {
  if (!isExportFormat(payload?.format)) return { error: 'Choose JSON or CSV.' };
  const head = await readLedgerHead();
  if (!head) return { empty: true, message: 'The ledger has no entries yet.' };
  if (payload?.kind === 'request') {
    const key = exportRequestKey(payload.issueKey);
    if (!key) return { error: 'Enter a request key, such as ITH-42.' };
    const record = await findRequestByKey(key);
    if (!record) return { empty: true, message: `Countersign has no record of ${key}.` };
    const { count, seqAtMax } = await countRequestEntries(
      [record.issueId],
      head.seq,
      EXPORT_MAX_ROWS,
    );
    if (count === 0) return { empty: true, message: `The ledger has no entries for ${key}.` };
    return {
      empty: false,
      spec: {
        kind: 'request',
        request: key,
        issueIds: [record.issueId],
        fromSeq: 1,
        toSeq: seqAtMax ?? head.seq,
      },
      expectedRows: Math.min(count, EXPORT_MAX_ROWS),
      capped: seqAtMax !== null,
    };
  }
  if (payload?.kind === 'range') {
    const range = resolveRange(payload.fromSeq, payload.toSeq, head.seq);
    if (!range.ok) return { error: range.error };
    return {
      empty: false,
      spec: { kind: 'range', request: null, issueIds: [], ...range },
      expectedRows: range.toSeq - range.fromSeq + 1,
      capped: false,
    };
  }
  return { error: 'Choose one request or a range of entries.' };
}

function pageAfter(spec: ExportSpec, afterSeq: number): number {
  return Math.max(afterSeq, spec.fromSeq - 1);
}

export async function exportPage(
  payload: ExportPagePayload | undefined,
): Promise<ExportPageResponse> {
  const spec = await checkedSpec(payload?.spec);
  if (!spec) return { error: NO_SPEC };
  const after =
    typeof payload?.afterSeq === 'number' && Number.isSafeInteger(payload.afterSeq)
      ? Math.max(0, payload.afterSeq)
      : 0;
  const rows = await readExportPage(
    spec.kind === 'request' ? spec.issueIds : null,
    pageAfter(spec, after),
    spec.toSeq,
    EXPORT_PAGE,
  );
  const last = rows[rows.length - 1];
  return { rows, done: rows.length < EXPORT_PAGE || !last || last.seq >= spec.toSeq };
}

/** All of the export's rows again (at most 5,000: ten indexed reads), for the digest. */
async function readAll(spec: ExportSpec): Promise<LedgerRow[] | null> {
  const rows: LedgerRow[] = [];
  let after = spec.fromSeq - 1;
  for (let page = 0; page <= EXPORT_MAX_ROWS / EXPORT_PAGE; page += 1) {
    const got = await readExportPage(
      spec.kind === 'request' ? spec.issueIds : null,
      after,
      spec.toSeq,
      EXPORT_PAGE,
    );
    rows.push(...got);
    if (rows.length > EXPORT_MAX_ROWS) return null;
    const last = got[got.length - 1];
    if (got.length < EXPORT_PAGE || !last) return rows;
    after = last.seq;
  }
  return rows;
}

export function exportDigest(rows: readonly Pick<LedgerRow, 'hash'>[]): string {
  return createHash('sha256').update(digestInput(rows), 'utf8').digest('hex');
}

export async function sealExport(
  payload: ExportSealPayload | undefined,
  actorAccountId: string | null,
): Promise<ExportSealResponse> {
  if (!isExportFormat(payload?.format)) return { error: 'Choose JSON or CSV.' };
  const spec = await checkedSpec(payload?.spec);
  if (!spec) return { error: NO_SPEC };
  const rows = await readAll(spec);
  if (rows === null)
    return { error: 'The export is larger than 5,000 entries. Choose a smaller range.' };
  if (rows.length === 0) return { error: 'There is nothing to export.' };
  const digest = exportDigest(rows);
  const head = await getLedgerHead();
  const seal = await writeLedger({
    eventId: `${EXPORT_EVENT}:${randomUUID()}`,
    checkId: null,
    issueId: null,
    eventType: EXPORT_EVENT,
    actorAccountId,
    data: sealData(spec, rows.length, payload.format, digest, head),
  });
  if (!seal) return { error: 'The export could not be sealed. Try again.' };
  console.log(
    `Ledger export sealed kind=${spec.kind} from=${spec.fromSeq} to=${spec.toSeq} rows=${rows.length} seal=${seal.seq}`,
  );
  return { seal, rows: rows.length, digest };
}
