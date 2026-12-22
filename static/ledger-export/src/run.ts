// Preparing an export (D74, D77): exportStart, then exportPage until done, then exportSeal, and the
// file is built here in the browser by the same core builders the verifier was tested against.
// The resolvers check the viewer is a Jira admin on every call. `call` is passed in because
// @forge/bridge can't load outside a Forge page, so tests use a fake.
import {
  buildExportFile,
  EXPORT_MAX_ROWS,
  shortHash,
  type ExportFile,
  type ExportFormat,
  type ExportKind,
} from '../../../src/core/ledgerExport';
import type { LedgerRow } from '../../../src/core/ledger';
import {
  isFailure,
  type ExportPageResponse,
  type ExportSealResponse,
  type ExportStartResponse,
} from '../../../src/forge/contracts';
import { errorText } from '../../../src/ui/shared/errors';

export interface ExportInput {
  kind: ExportKind;
  format: ExportFormat;
  issueKey: string;
  fromSeq: string;
  toSeq: string;
}

export type ExportReady = {
  state: 'ready';
  file: ExportFile;
  seal: LedgerRow;
  rows: number;
  capped: boolean;
};

export type ExportState =
  | { state: 'idle' }
  | { state: 'running'; done: number; total: number }
  | { state: 'empty'; message: string }
  | { state: 'error'; message: string }
  | ExportReady;

export type Call = <T>(functionKey: string, payload?: object) => Promise<T>;

export const LEDGER_CHANGED = 'The ledger changed while it was read. Prepare the export again.';

const max = EXPORT_MAX_ROWS.toLocaleString('en-US');
export const KIND_LABELS: Record<ExportKind, string> = {
  request: 'One request',
  range: `A range of entries (at most ${max})`,
};
export const FORMAT_LABELS: Record<ExportFormat, string> = {
  json: 'JSON (can be verified)',
  csv: 'CSV (for a spreadsheet)',
};

/** Runs the whole export; `progress` gets each running state, the result is the final one. */
export async function runExport(
  input: ExportInput,
  call: Call,
  progress: (state: ExportState) => void,
  nowMs: () => number = Date.now,
): Promise<ExportState> {
  const { kind, format, issueKey, fromSeq, toSeq } = input;
  progress({ state: 'running', done: 0, total: 0 });
  try {
    const start = await call<ExportStartResponse>('exportStart', {
      kind,
      format,
      issueKey,
      fromSeq,
      toSeq,
    });
    if (isFailure(start)) return { state: 'error', message: start.error };
    if (start.empty) return { state: 'empty', message: start.message };
    const rows: LedgerRow[] = [];
    let afterSeq = 0;
    for (;;) {
      progress({ state: 'running', done: rows.length, total: start.expectedRows });
      const page = await call<ExportPageResponse>('exportPage', { spec: start.spec, afterSeq });
      if (isFailure(page)) return { state: 'error', message: page.error };
      rows.push(...page.rows);
      const last = page.rows[page.rows.length - 1];
      if (page.done || !last) break;
      afterSeq = last.seq;
    }
    const sealed = await call<ExportSealResponse>('exportSeal', { spec: start.spec, format });
    if (isFailure(sealed)) return { state: 'error', message: sealed.error };
    if (sealed.rows !== rows.length) return { state: 'error', message: LEDGER_CHANGED };
    return {
      state: 'ready',
      file: buildExportFile(start.spec, format, rows, sealed.seal, nowMs()),
      seal: sealed.seal,
      rows: rows.length,
      capped: start.capped,
    };
  } catch (e) {
    return { state: 'error', message: errorText(e) };
  }
}

/** "N entries. Sealed as entry #S (hash 3f9a…c21b)." */
export function summaryLine(ready: Pick<ExportReady, 'rows' | 'seal'>): string {
  return `${ready.rows} entries. Sealed as entry #${ready.seal.seq} (hash ${shortHash(ready.seal.hash)}).`;
}

export const CAPPED_NOTE = `This request has more than ${max} entries; the export holds the oldest ${max}.`;

export const CSV_NOTE =
  'CSV is for reading. Cells that would start a spreadsheet formula begin with a single quote. ' +
  'Export JSON to verify the chain.';

/** JSON: how to verify the file without the app. CSV: why it isn't verified. */
export function fileHint(file: ExportFile): string {
  return file.mimeType === 'application/json'
    ? `Verify it without the app: node verify-ledger.mjs ${file.fileName}`
    : CSV_NOTE;
}
