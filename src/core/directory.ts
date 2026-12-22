// The directory CSV import (D38). Pure: parsing, row checks, matching an email to one account,
// and working out what an import changes. Emails are used only to find accounts and are never
// stored; error messages name the line and the column, never the value.
import { normalisePhone } from './phone';

const BYTE_ORDER_MARK = 0xfeff;

/** Where a directory row came from (directory.source). */
export const DIRECTORY_SOURCES = ['csv', 'demo'] as const;
export type DirectorySource = (typeof DIRECTORY_SOURCES)[number];

export const MAX_IMPORT_ROWS = 200;
export const MAX_IMPORT_BYTES = 64 * 1024;

export const CSV_TEMPLATE = [
  'person,manager,phone,privileged',
  'olivia@example.com,max@example.com,+1 202 555 0143,no',
  'max@example.com,,+1 202 555 0178,yes',
].join('\n');

const COLUMN_ALIASES: Record<string, Column> = {
  person: 'person',
  email: 'person',
  account: 'person',
  manager: 'manager',
  phone: 'phone',
  privileged: 'privileged',
};

type Column = 'person' | 'manager' | 'phone' | 'privileged';

const REQUIRED_COLUMNS: readonly Column[] = ['person', 'manager', 'phone', 'privileged'];

/** D45: why a header without every column is refused, and what to do instead. */
export function missingColumnsMessage(missing: readonly string[]): string {
  const list = missing.join(', ');
  return (
    `The header has no ${list} column${missing.length === 1 ? '' : 's'}. Include all four ` +
    '(person, manager, phone, privileged): each row replaces the whole entry, so a missing ' +
    'column would clear that value for everyone in the file. Leave a value empty to clear it ' +
    'for one person.'
  );
}

export interface ImportError {
  /** 1-based line in the pasted text; 0 for the whole file. */
  line: number;
  message: string;
}

/** A person or manager as written: an email to look up, or an account id to check. */
export type PersonKey = { kind: 'email'; email: string } | { kind: 'account'; accountId: string };

export interface ParsedRow {
  line: number;
  person: PersonKey;
  manager: PersonKey | null;
  /** E.164, or null when the row has no number. */
  phone: string | null;
  privileged: boolean;
}

export interface ParseResult {
  rows: ParsedRow[];
  errors: ImportError[];
}

/** RFC 4180 fields: commas, double quotes, "" inside quotes, CRLF or LF. Returns [line, fields]. */
export function parseCsv(text: string): { line: number; fields: string[] }[] {
  const records: { line: number; fields: string[] }[] = [];
  let fields: string[] = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let recordLine = 1;
  const endRecord = () => {
    fields.push(field);
    records.push({ line: recordLine, fields });
    fields = [];
    field = '';
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        if (ch === '\n') line += 1;
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field.length === 0) quoted = true;
    else if (ch === ',') {
      fields.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      endRecord();
      line += 1;
      recordLine = line;
    } else field += ch;
  }
  if (field.length > 0 || fields.length > 0) endRecord();
  // Blank lines carry no data.
  return records.filter((r) => r.fields.some((f) => f.trim().length > 0));
}

const EMAIL_PATTERN = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9:-]{10,128}$/;

export function personKey(value: string): PersonKey | null {
  const v = value.trim();
  if (v.includes('@')) {
    return EMAIL_PATTERN.test(v) ? { kind: 'email', email: v.toLowerCase() } : null;
  }
  if (ACCOUNT_ID_PATTERN.test(v) && v !== 'unknown') return { kind: 'account', accountId: v };
  return null;
}

/** The text a PersonKey stands for, used to spot duplicates before accounts are known. */
export function personKeyText(key: PersonKey): string {
  return key.kind === 'email' ? `email:${key.email}` : `account:${key.accountId}`;
}

const YES = new Set(['yes', 'y', 'true', '1']);
const NO = new Set(['no', 'n', 'false', '0', '']);

export function parseDirectoryCsv(text: string): ParseResult {
  const errors: ImportError[] = [];
  if (Buffer.byteLength(text, 'utf8') > MAX_IMPORT_BYTES) {
    return {
      rows: [],
      errors: [{ line: 0, message: `The file is larger than ${MAX_IMPORT_BYTES / 1024} KB.` }],
    };
  }
  // A spreadsheet may save the file with a byte-order mark.
  const records = parseCsv(text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text);
  const header = records[0];
  if (!header) return { rows: [], errors: [{ line: 0, message: 'The file is empty.' }] };

  const columns: (Column | null)[] = [];
  const seen = new Set<Column>();
  header.fields.forEach((raw, i) => {
    const name = raw.trim().toLowerCase();
    const column = COLUMN_ALIASES[name];
    if (!column) {
      errors.push({
        line: header.line,
        message: `Column ${i + 1} ("${raw.trim().slice(0, 32)}") isn't known. Use person, manager, phone and privileged.`,
      });
      columns.push(null);
    } else if (seen.has(column)) {
      errors.push({ line: header.line, message: `The ${column} column appears twice.` });
      columns.push(null);
    } else {
      seen.add(column);
      columns.push(column);
    }
  });
  if (!seen.has('person')) {
    errors.push({
      line: header.line,
      message: 'The first line must be a header with a person column.',
    });
  } else {
    // D45 (audit finding 13): every row replaces the person's whole entry, so a column left out
    // would clear that value for everyone in the file. All four must be named; an empty value
    // in a row is how one value is cleared on purpose.
    const missing = REQUIRED_COLUMNS.filter((c) => !seen.has(c));
    if (missing.length > 0) {
      errors.push({ line: header.line, message: missingColumnsMessage(missing) });
    }
  }
  if (errors.length > 0) return { rows: [], errors };

  const body = records.slice(1);
  if (body.length === 0) {
    return { rows: [], errors: [{ line: 0, message: 'The file has a header but no people.' }] };
  }
  if (body.length > MAX_IMPORT_ROWS) {
    return {
      rows: [],
      errors: [
        {
          line: 0,
          message: `The file has ${body.length} people; import at most ${MAX_IMPORT_ROWS} at a time.`,
        },
      ],
    };
  }

  const rows: ParsedRow[] = [];
  const firstLineFor = new Map<string, number>();
  for (const record of body) {
    const value = (column: Column): string => {
      const i = columns.indexOf(column);
      return i >= 0 ? (record.fields[i] ?? '').trim() : '';
    };
    const fail = (message: string) => errors.push({ line: record.line, message });
    if (record.fields.length > columns.length) {
      fail(`It has ${record.fields.length} values but the header has ${columns.length} columns.`);
      continue;
    }
    const person = personKey(value('person'));
    if (!person) {
      fail(
        value('person')
          ? "The person isn't an email address or an account id."
          : 'The person is missing.',
      );
      continue;
    }
    const managerText = value('manager');
    const manager = managerText ? personKey(managerText) : null;
    if (managerText && !manager) {
      fail("The manager isn't an email address or an account id.");
      continue;
    }
    if (manager && personKeyText(manager) === personKeyText(person)) {
      fail('A person cannot be their own manager.');
      continue;
    }
    let phone: string | null = null;
    if (value('phone')) {
      const p = normalisePhone(value('phone'));
      if (!p.ok) {
        fail(p.reason);
        continue;
      }
      phone = p.e164;
    }
    const privilegedText = value('privileged').toLowerCase();
    if (!YES.has(privilegedText) && !NO.has(privilegedText)) {
      fail('Privileged must be yes or no.');
      continue;
    }
    const key = personKeyText(person);
    const earlier = firstLineFor.get(key);
    if (earlier !== undefined) {
      fail(`This person is already on line ${earlier}.`);
      continue;
    }
    firstLineFor.set(key, record.line);
    rows.push({
      line: record.line,
      person,
      manager,
      phone,
      privileged: YES.has(privilegedText),
    });
  }
  return { rows, errors };
}

export interface FoundUser {
  accountId: string;
  accountType: string | null;
  active: boolean;
  /** Null when the person's privacy settings hide it. */
  emailAddress: string | null;
}

export type Match = { ok: true; accountId: string } | { ok: false; message: string };

/**
 * The account for an email, from Jira's user search (which matches name and email prefixes).
 * Only an exact, visible email match counts: a prefix match or a hidden email is never trusted,
 * because the directory decides who may approve for whom.
 */
export function matchEmail(email: string, users: readonly FoundUser[]): Match {
  const people = users.filter((u) => u.accountType !== 'app' && u.active);
  const exact = people.filter((u) => u.emailAddress?.toLowerCase() === email.toLowerCase());
  if (exact.length === 1 && exact[0]) return { ok: true, accountId: exact[0].accountId };
  if (exact.length > 1) {
    return { ok: false, message: 'More than one account has this email. Use the account id.' };
  }
  if (people.some((u) => u.emailAddress === null)) {
    return {
      ok: false,
      message:
        "No account shows this email (some accounts hide their email). Use the account id from the person's profile.",
    };
  }
  return { ok: false, message: 'No active account has this email.' };
}

export interface ResolvedRow {
  line: number;
  accountId: string;
  managerAccountId: string | null;
  phone: string | null;
  privileged: boolean;
}

export interface ExistingEntry {
  accountId: string;
  managerAccountId: string | null;
  phoneHash: string | null;
  privileged: boolean;
  /** "•••• 43": D40 records the old mask when the number changes. */
  phoneMasked?: string | null;
  /** D42 and D41: when the manager and the number were last set; null since the initial import. */
  managerSetAtMs?: number | null;
  phoneSetAtMs?: number | null;
}

export type RowAction = 'add' | 'update' | 'unchanged';

export interface ImportPlan {
  actions: { row: ResolvedRow; action: RowAction; phoneHash: string | null }[];
  errors: ImportError[];
  counts: {
    rows: number;
    added: number;
    updated: number;
    unchanged: number;
    withPhone: number;
    withManager: number;
    privileged: number;
  };
}

/**
 * What an import does once every row has an account. Rows not in the file are left as they are.
 * Two lines that turn out to be the same account, or a person who is their own manager, are
 * errors; with any error the import writes nothing.
 */
export function planImport(
  rows: readonly ResolvedRow[],
  existing: ReadonlyMap<string, ExistingEntry>,
  hash: (e164: string) => string,
): ImportPlan {
  const errors: ImportError[] = [];
  const firstLineFor = new Map<string, number>();
  const actions: ImportPlan['actions'] = [];
  for (const row of rows) {
    const earlier = firstLineFor.get(row.accountId);
    if (earlier !== undefined) {
      errors.push({ line: row.line, message: `This is the same account as line ${earlier}.` });
      continue;
    }
    firstLineFor.set(row.accountId, row.line);
    if (row.managerAccountId === row.accountId) {
      errors.push({ line: row.line, message: 'A person cannot be their own manager.' });
      continue;
    }
    const phoneHash = row.phone ? hash(row.phone) : null;
    const before = existing.get(row.accountId);
    const action: RowAction = !before
      ? 'add'
      : before.managerAccountId === row.managerAccountId &&
          before.phoneHash === phoneHash &&
          before.privileged === row.privileged
        ? 'unchanged'
        : 'update';
    actions.push({ row, action, phoneHash });
  }
  const count = (a: RowAction) => actions.filter((x) => x.action === a).length;
  return {
    actions: errors.length > 0 ? [] : actions,
    errors,
    counts: {
      rows: rows.length,
      added: count('add'),
      updated: count('update'),
      unchanged: count('unchanged'),
      withPhone: actions.filter((x) => x.row.phone).length,
      withManager: actions.filter((x) => x.row.managerAccountId).length,
      privileged: actions.filter((x) => x.row.privileged).length,
    },
  };
}

// ---------- audit C12: rows the demo loader wrote ----------

export interface SetTimes {
  managerSetAtMs: number | null;
  phoneSetAtMs: number | null;
}

/**
 * When a row's manager and number count as set (D41, D42, D48). Nobody real ever set the values in
 * a row the demo loader wrote, so on any request that isn't a demo one they count as set now.
 */
export function effectiveTimes(
  source: string | null,
  times: SetTimes | null,
  demoRequest: boolean,
  nowMs: number,
): SetTimes | null {
  if (source === 'demo' && !demoRequest) return { managerSetAtMs: nowMs, phoneSetAtMs: nowMs };
  return times;
}

// ---------- D40: what each import changes, person by person ----------

export interface DirectoryValues {
  managerAccountId: string | null;
  phoneHash: string | null;
  phoneMasked: string | null;
  privileged: boolean;
}

/** One per-person change. People are account ids here; the ledger stores refs (D39). */
export type DirectoryChange =
  | { type: 'directory.manager_changed'; oldManager: string | null; newManager: string | null }
  /** `old` is null for a person who had no row. */
  | { type: 'directory.privileged_changed'; old: boolean | null; new: boolean }
  | {
      type: 'directory.phone_changed';
      oldMasked: string | null;
      newMasked: string | null;
      /** The number changed but its last digits didn't, so the masks alone would hide it. */
      sameLastDigits: boolean;
    };

/**
 * What changed for one person (D40). A new row records each value it sets; a new row without a
 * manager, privilege or number records nothing (the import's summary counts it). The number is
 * compared by its keyed hash and recorded only as masks.
 */
export function directoryChanges(
  before: (DirectoryValues & { phoneMasked?: string | null }) | null,
  after: DirectoryValues,
): DirectoryChange[] {
  const out: DirectoryChange[] = [];
  const oldManager = before?.managerAccountId ?? null;
  if (oldManager !== after.managerAccountId) {
    out.push({ type: 'directory.manager_changed', oldManager, newManager: after.managerAccountId });
  }
  if (before ? before.privileged !== after.privileged : after.privileged) {
    out.push({
      type: 'directory.privileged_changed',
      old: before ? before.privileged : null,
      new: after.privileged,
    });
  }
  const oldHash = before?.phoneHash ?? null;
  if (oldHash !== after.phoneHash) {
    const oldMasked = before?.phoneMasked ?? null;
    out.push({
      type: 'directory.phone_changed',
      oldMasked,
      newMasked: after.phoneMasked,
      sameLastDigits:
        oldMasked !== null && after.phoneMasked !== null && oldMasked === after.phoneMasked,
    });
  }
  return out;
}

/** Deterministic (D40), so a retried import writes each person's entry once. */
export function directoryEventId(type: string, importId: string, personRef: string): string {
  return `${type}:${importId}:${personRef}`;
}

/**
 * D41 and D42: the time stored with a manager or number. A value that changed gets the import's
 * time, except in the initial import, which is exempt (null). A value that didn't change keeps
 * the time it had.
 */
export function setAtAfterImport(input: {
  changed: boolean;
  initial: boolean;
  importAtMs: number;
  previous: number | null | undefined;
}): number | null {
  if (!input.changed) return input.previous ?? null;
  return input.initial ? null : input.importAtMs;
}
