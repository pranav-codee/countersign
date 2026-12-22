import { describe, expect, it } from 'vitest';
import {
  IMPORT_STALL_MS,
  importAcceptedText,
  importErrorLines,
  importPhase,
  importProgressText,
  importSummary,
  type ImportProgress,
} from '../../src/core/directoryText';

describe('importSummary', () => {
  it('gives every count, with "person" for one', () => {
    expect(
      importSummary({
        rows: 1,
        added: 1,
        updated: 0,
        unchanged: 0,
        withPhone: 1,
        withManager: 0,
        privileged: 0,
      }),
    ).toBe(
      'Imported 1 person: 1 added, 0 updated, 0 unchanged. 1 with a number on file, 0 with a manager, 0 privileged.',
    );
  });

  it('says "people" for more than one', () => {
    expect(
      importSummary({
        rows: 3,
        added: 2,
        updated: 1,
        unchanged: 0,
        withPhone: 3,
        withManager: 2,
        privileged: 1,
      }),
    ).toMatch(/^Imported 3 people: 2 added, 1 updated/);
  });
});

describe('importErrorLines', () => {
  it('names the line, and leaves file-level errors without one', () => {
    expect(
      importErrorLines([
        { line: 0, message: 'The file is empty.' },
        { line: 4, message: 'Privileged must be yes or no.' },
      ]),
    ).toEqual(['The file is empty.', 'Line 4: Privileged must be yes or no.']);
  });

  it('shows the first 20 and counts the rest', () => {
    const errors = Array.from({ length: 23 }, (_, i) => ({ line: i + 2, message: 'Bad.' }));
    const lines = importErrorLines(errors);
    expect(lines).toHaveLength(21);
    expect(lines[20]).toBe('And 3 more problems.');
  });
});

describe('importAcceptedText', () => {
  it('reads naturally for one row and for several', () => {
    expect(importAcceptedText(1)).toBe('The row is valid. Writing the changes now.');
    expect(importAcceptedText(3)).toBe('All 3 rows are valid. Writing the changes now.');
  });
});

describe('the import on a queue (D40)', () => {
  const progress = (over: Partial<ImportProgress> = {}): ImportProgress => ({
    importId: 'i1',
    state: 'running',
    total: 200,
    written: 40,
    startedAtMs: 0,
    updatedAtMs: 1_000_000,
    counts: {
      rows: 200,
      added: 12,
      updated: 3,
      unchanged: 185,
      withPhone: 0,
      withManager: 0,
      privileged: 0,
    },
    ...over,
  });

  it('is running until 10 minutes pass with no progress, then stalled', () => {
    expect(importPhase(null, 0)).toBe('none');
    expect(importPhase(progress(), 1_000_000 + IMPORT_STALL_MS)).toBe('running');
    expect(importPhase(progress(), 1_000_000 + IMPORT_STALL_MS + 1)).toBe('stalled');
    expect(importPhase(progress({ state: 'done' }), 9e12)).toBe('done');
  });

  it('says how far it got', () => {
    expect(importProgressText(progress(), 'running')).toBe(
      'Import running: 40 of 200 people written.',
    );
    expect(importProgressText(progress(), 'stalled')).toBe(
      'The import stopped at 40 of 200 people. Resume it.',
    );
    expect(importProgressText(progress({ state: 'done' }), 'done')).toMatch(
      /^Imported 200 people: 12 added, 3 updated, 185 unchanged/,
    );
  });
});
