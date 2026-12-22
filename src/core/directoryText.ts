// Text the admin page shows for a directory import (D38). No Node or Forge imports, so the UI
// bundle can use it.

export interface ImportCounts {
  rows: number;
  added: number;
  updated: number;
  unchanged: number;
  withPhone: number;
  withManager: number;
  privileged: number;
}

function people(n: number): string {
  return `${n} ${n === 1 ? 'person' : 'people'}`;
}

export function importSummary(c: ImportCounts): string {
  return (
    `Imported ${people(c.rows)}: ${c.added} added, ${c.updated} updated, ${c.unchanged} unchanged. ` +
    `${c.withPhone} with a number on file, ${c.withManager} with a manager, ${c.privileged} privileged.`
  );
}

// ---------- the import on a queue (D40) ----------

/** Shown when an import is accepted and queued, until the running state ends. */
export function importAcceptedText(rows: number): string {
  const valid = rows === 1 ? 'The row is valid.' : `All ${rows} rows are valid.`;
  return `${valid} Writing the changes now.`;
}

/** An import with no progress for this long is shown as stopped, with Resume. */
export const IMPORT_STALL_MS = 10 * 60 * 1000;

export interface ImportProgress {
  importId: string;
  state: 'running' | 'done';
  total: number;
  written: number;
  startedAtMs: number;
  updatedAtMs: number;
  counts: ImportCounts;
}

export type ImportPhase = 'none' | 'running' | 'stalled' | 'done';

export function importPhase(p: ImportProgress | null, nowMs: number): ImportPhase {
  if (!p) return 'none';
  if (p.state === 'done') return 'done';
  return nowMs - p.updatedAtMs > IMPORT_STALL_MS ? 'stalled' : 'running';
}

/** The admin page's line for the current import. */
export function importProgressText(p: ImportProgress, phase: ImportPhase): string {
  switch (phase) {
    case 'running':
      return `Import running: ${p.written} of ${people(p.total)} written.`;
    case 'stalled':
      return `The import stopped at ${p.written} of ${people(p.total)}. Resume it.`;
    default:
      return importSummary(p.counts);
  }
}

export const BASELINE_PENDING_MESSAGE =
  'Countersign is recording the current directory first. Try again in a minute.';

export const IMPORT_RUNNING_MESSAGE = 'An import is running. Try again when it finishes.';

export const MAX_ERROR_LINES = 20;

/** "Line 4: ..." for each error, the first 20, then how many more there are. */
export function importErrorLines(
  errors: readonly { line: number; message: string }[],
  max = MAX_ERROR_LINES,
): string[] {
  const lines = errors
    .slice(0, max)
    .map((e) => (e.line > 0 ? `Line ${e.line}: ${e.message}` : e.message));
  if (errors.length > max) {
    const more = errors.length - max;
    lines.push(`And ${more} more ${more === 1 ? 'problem' : 'problems'}.`);
  }
  return lines;
}
