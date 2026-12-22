// Ledger export (D74, D77). Pure: the export's bounds, the seal's data, and the JSON and CSV files
// the Ledger export page builds in the browser. No Node imports (the page bundles this); the server computes the
// digest with SHA-256 and scripts/verify-ledger.mjs checks a JSON export without the app.
//
// JSON is the verifiable format: each row carries exactly the fields the chain hashes plus its
// hash, so hash = SHA-256(prevHash + canonicalJson(row without hash)). CSV is for reading in a
// spreadsheet; its cells are escaped so a spreadsheet can't run them as formulas, which changes
// values, so CSV is not verified.
import { ISSUE_KEY_PATTERN, MAX_ISSUE_KEY_LENGTH } from './agentTools';
import { canonicalJson, type JsonObject, type JsonValue } from './canonicalJson';
import type { ChainHead, LedgerRow } from './ledger';

export const EXPORT_PAGE = 500;
export const EXPORT_MAX_ROWS = 5000;
export const EXPORT_FORMAT_NAME = 'countersign-ledger-export';
export const EXPORT_VERSION = 1;
export const EXPORT_EVENT = 'export.created';

export const HASHING_RULE =
  'hash = SHA-256 hex of (prevHash + canonical JSON of {seq, eventId, checkId, issueId, ' +
  'eventType, actorAccountId, data, createdAtMs, prevHash}). Canonical JSON sorts object keys, ' +
  'has no whitespace, writes strings as JSON.stringify does and allows integers only. The first ' +
  'row of the ledger (seq 1) has prevHash of 64 zeros. digest = SHA-256 hex of the exported ' +
  'rows\' hashes joined by "\\n", in seq order.';

export type ExportKind = 'request' | 'range';
export type ExportFormat = 'json' | 'csv';

export interface ExportSpec {
  kind: ExportKind;
  /** The request key for a request export; null for a range. */
  request: string | null;
  /** The request's issue id; empty for a range. */
  issueIds: string[];
  /** A range's first seq; 1 for a request (all of its entries up to toSeq). */
  fromSeq: number;
  /** Fixed when the export starts: rows appended later never enter it. */
  toSeq: number;
}

export function isExportFormat(value: unknown): value is ExportFormat {
  return value === 'json' || value === 'csv';
}

function wholeNumber(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value.trim()) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) ? n : null;
}

export type RangeResult =
  { ok: true; fromSeq: number; toSeq: number } | { ok: false; error: string };

/**
 * A range from the page's two fields. Both empty: the newest 5,000 entries. One empty: 5,000
 * from the other end. Never past the head, never more than 5,000 rows.
 */
export function resolveRange(rawFrom: unknown, rawTo: unknown, headSeq: number): RangeResult {
  const empty = (v: unknown) =>
    v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
  const from = empty(rawFrom) ? null : wholeNumber(rawFrom);
  const to = empty(rawTo) ? null : wholeNumber(rawTo);
  if ((!empty(rawFrom) && from === null) || (!empty(rawTo) && to === null)) {
    return { ok: false, error: 'Entry numbers must be whole numbers.' };
  }
  if ((from !== null && from < 1) || (to !== null && to < 1)) {
    return { ok: false, error: 'Entry numbers start at 1.' };
  }
  if (from !== null && from > headSeq) {
    return { ok: false, error: `The ledger has ${headSeq} entries; start at ${headSeq} or lower.` };
  }
  let toSeq = Math.min(to ?? headSeq, headSeq);
  let fromSeq = from ?? Math.max(1, toSeq - EXPORT_MAX_ROWS + 1);
  if (to === null && from !== null) toSeq = Math.min(headSeq, from + EXPORT_MAX_ROWS - 1);
  if (fromSeq > toSeq) return { ok: false, error: 'The first entry must come before the last.' };
  if (toSeq - fromSeq + 1 > EXPORT_MAX_ROWS) {
    return {
      ok: false,
      error: `Export at most ${EXPORT_MAX_ROWS.toLocaleString('en-US')} entries at a time.`,
    };
  }
  fromSeq = Math.max(1, fromSeq);
  return { ok: true, fromSeq, toSeq };
}

const ISSUE_ID = /^\d{1,20}$/;

/** The request key as the dashboard accepts it (the Ledger search's rule), else null. */
export function exportRequestKey(raw: unknown): string | null {
  const key = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return key.length <= MAX_ISSUE_KEY_LENGTH && ISSUE_KEY_PATTERN.test(key) ? key : null;
}

/**
 * A spec the browser sends back with each page and the seal: re-checked on the server, never
 * trusted. Null when it isn't one the server could have made.
 */
export function normaliseSpec(raw: unknown): ExportSpec | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const fromSeq = wholeNumber(r.fromSeq);
  const toSeq = wholeNumber(r.toSeq);
  if (fromSeq === null || toSeq === null || fromSeq < 1 || toSeq < fromSeq) return null;
  if (r.kind === 'range') {
    if (toSeq - fromSeq + 1 > EXPORT_MAX_ROWS) return null;
    return { kind: 'range', request: null, issueIds: [], fromSeq, toSeq };
  }
  if (r.kind === 'request') {
    const request = exportRequestKey(r.request);
    const ids: unknown[] = Array.isArray(r.issueIds) ? (r.issueIds as unknown[]) : [];
    if (!request || request !== r.request || ids.length !== 1) return null;
    if (!ids.every((id): id is string => typeof id === 'string' && ISSUE_ID.test(id))) return null;
    if (fromSeq !== 1) return null;
    return { kind: 'request', request, issueIds: ids, fromSeq, toSeq };
  }
  return null;
}

/** The row as the export carries it: exactly the hashed fields, plus the hash. */
export function exportRow(row: LedgerRow): JsonObject {
  return {
    seq: row.seq,
    eventId: row.eventId,
    checkId: row.checkId,
    issueId: row.issueId,
    eventType: row.eventType,
    actorAccountId: row.actorAccountId,
    data: row.data,
    createdAtMs: row.createdAtMs,
    prevHash: row.prevHash,
    hash: row.hash,
  };
}

/** What the server hashes for the digest: the rows' hashes, in seq order, one per line. */
export function digestInput(rows: readonly Pick<LedgerRow, 'hash'>[]): string {
  return rows.map((r) => r.hash).join('\n');
}

/** export.created's data. Counts, bounds and hashes only: refs stay opaque, no names. */
export function sealData(
  spec: ExportSpec,
  rows: number,
  format: ExportFormat,
  digest: string,
  head: ChainHead | null,
): JsonObject {
  return {
    kind: spec.kind,
    request: spec.request,
    issueIds: spec.issueIds,
    fromSeq: spec.fromSeq,
    toSeq: spec.toSeq,
    rows,
    format,
    digest,
    head: head ? { seq: head.seq, hash: head.hash } : null,
  };
}

export interface ExportFile {
  fileName: string;
  mimeType: string;
  text: string;
}

function yyyymmdd(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10).replace(/-/g, '');
}

export function exportFileName(spec: ExportSpec, format: ExportFormat, nowMs: number): string {
  const what =
    spec.kind === 'request' ? (spec.request ?? 'request') : `${spec.fromSeq}-${spec.toSeq}`;
  return `countersign-ledger-${what}-${yyyymmdd(nowMs)}.${format}`;
}

export function buildJsonExport(
  spec: ExportSpec,
  rows: readonly LedgerRow[],
  seal: LedgerRow,
  exportedAtMs: number,
): string {
  const file: { [k: string]: JsonValue } = {
    format: EXPORT_FORMAT_NAME,
    version: EXPORT_VERSION,
    kind: spec.kind,
    request: spec.request,
    issueIds: spec.issueIds,
    fromSeq: spec.fromSeq,
    toSeq: spec.toSeq,
    exportedAtMs,
    hashing: HASHING_RULE,
    rows: rows.map(exportRow),
    seal: exportRow(seal),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

export const CSV_COLUMNS = [
  'seq',
  'event_id',
  'check_id',
  'issue_id',
  'event_type',
  'actor_account_id',
  'data',
  'created_at_ms',
  'prev_hash',
  'hash',
] as const;

/** Characters a spreadsheet reads as the start of a formula (amendment 3, 15 Dec). */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One CSV cell: a leading formula character gets a single quote in front, so a spreadsheet shows
 * it as text instead of running it; then RFC 4180 quoting.
 */
export function csvCell(value: string | number | null): string {
  let text = value === null ? '' : String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvLine(row: LedgerRow): string {
  return [
    row.seq,
    row.eventId,
    row.checkId,
    row.issueId,
    row.eventType,
    row.actorAccountId,
    canonicalJson(row.data),
    row.createdAtMs,
    row.prevHash,
    row.hash,
  ]
    .map(csvCell)
    .join(',');
}

/** The rows, then the seal as the last row. CRLF line ends (RFC 4180). */
export function buildCsvExport(rows: readonly LedgerRow[], seal: LedgerRow): string {
  return `${[CSV_COLUMNS.join(','), ...rows.map(csvLine), csvLine(seal)].join('\r\n')}\r\n`;
}

export function buildExportFile(
  spec: ExportSpec,
  format: ExportFormat,
  rows: readonly LedgerRow[],
  seal: LedgerRow,
  nowMs: number,
): ExportFile {
  return format === 'json'
    ? {
        fileName: exportFileName(spec, 'json', nowMs),
        mimeType: 'application/json',
        text: buildJsonExport(spec, rows, seal, nowMs),
      }
    : {
        fileName: exportFileName(spec, 'csv', nowMs),
        mimeType: 'text/csv',
        text: buildCsvExport(rows, seal),
      };
}

/** "3f9a…c21b": enough of a hash to compare by eye with the Ledger tab. */
export function shortHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 4)}…${hash.slice(-4)}` : hash;
}
