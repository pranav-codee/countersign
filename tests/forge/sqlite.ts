// An in-memory database that runs Countersign's own statement text, for the statements whose
// safety lives in the SQL (audit findings 4 and 8). SQLite stands in for TiDB: FIELD() and
// GREATEST() are added with MySQL's meaning, and the tables carry only the columns the tested
// statements use (MySQL's CONCAT is SQLite's concat() too; GROUP_CONCAT joins with a comma in
// both; MySQL's INSERT IGNORE is rewritten to SQLite's INSERT OR IGNORE). It proves what a statement does with the rows it finds, not TiDB's locking.
//
// D54: SQLite ignores VARCHAR lengths, and Forge SQL truncates an over-long value without an
// error. So every CHAR(n) or VARCHAR(n) width the migrations give a column that these tables also
// have is enforced here by triggers, and an over-long insert or update fails the test.
import { DatabaseSync } from 'node:sqlite';
import { columnWidths } from './schemaWidths';

type Value = string | number | boolean | null;

/** MySQL takes booleans as 1 and 0; node:sqlite won't bind them. */
const bind = (params: Value[]): (string | number | null)[] =>
  params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p));

export interface TestDb {
  exec(sql: string, ...params: Value[]): Promise<number>;
  query<T>(sql: string, ...params: Value[]): Promise<T[]>;
  run(sql: string, ...params: Value[]): void;
  row<T>(sql: string, ...params: Value[]): T;
}

const WIDTHS = columnWidths();

/** One BEFORE INSERT and one BEFORE UPDATE trigger per column that has a width (D54). */
function enforceWidths(db: DatabaseSync): void {
  for (const [table, columns] of WIDTHS) {
    const present = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
    );
    for (const [column, n] of columns) {
      if (!present.has(column)) continue;
      const raise = `SELECT RAISE(ABORT, 'Data too long for ${table}.${column} (${n})')`;
      db.exec(`
        CREATE TRIGGER width_${table}_${column}_insert BEFORE INSERT ON ${table}
          WHEN length(NEW.${column}) > ${n} BEGIN ${raise}; END;
        CREATE TRIGGER width_${table}_${column}_update BEFORE UPDATE OF ${column} ON ${table}
          WHEN length(NEW.${column}) > ${n} BEGIN ${raise}; END;
      `);
    }
  }
}

export function testDb(): TestDb {
  const db = new DatabaseSync(':memory:');
  // MySQL: FIELD(x, a, b, ...) is x's 1-based position in the list, 0 if absent or NULL.
  db.function('FIELD', { varargs: true, deterministic: true }, (value, ...list) =>
    value === null ? 0 : list.indexOf(value) + 1,
  );
  // MySQL: GREATEST is NULL if any argument is NULL.
  db.function('GREATEST', { varargs: true, deterministic: true }, (...xs) =>
    xs.some((x) => x === null) ? null : Math.max(...xs.map(Number)),
  );
  db.exec(`
    CREATE TABLE checks (
      id TEXT PRIMARY KEY, status TEXT NOT NULL, score INTEGER NOT NULL, tier TEXT NOT NULL,
      tier_floor TEXT, updated_at_ms INTEGER NOT NULL, issue_id TEXT, issue_key TEXT,
      created_at_ms INTEGER NOT NULL DEFAULT 0, owner_checks_sent INTEGER NOT NULL DEFAULT 0,
      project_id TEXT, subject_account_id TEXT, demo INTEGER NOT NULL DEFAULT 0,
      request_type_id TEXT, category TEXT, subject_source TEXT, channel TEXT,
      policy_version INTEGER NOT NULL DEFAULT 0, cant_sign_in_at_ms INTEGER,
      reporter_changed_at_ms INTEGER, type_changed_at_ms INTEGER
    );
    CREATE TABLE ledger (
      event_id TEXT PRIMARY KEY, issue_id TEXT, check_id TEXT, event_type TEXT, data TEXT,
      created_at_ms INTEGER NOT NULL DEFAULT 0, seq INTEGER, actor_account_id TEXT,
      prev_hash TEXT, hash TEXT
    );
    CREATE TABLE factors (
      id TEXT PRIMARY KEY, check_id TEXT, type TEXT NOT NULL, status TEXT NOT NULL,
      subject_account_id TEXT, approver_account_id TEXT, code_hash TEXT,
      code_expires_at_ms INTEGER, codes_issued INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0, expires_at_ms INTEGER,
      updated_at_ms INTEGER NOT NULL DEFAULT 0, finished_at_ms INTEGER,
      close_claimed_at_ms INTEGER, confirmation_issue_id TEXT, confirmation_issue_key TEXT,
      sent_by_account_id TEXT, created_at_ms INTEGER NOT NULL DEFAULT 0, slot INTEGER
    );
    CREATE TABLE signals (
      check_id TEXT NOT NULL, signal_key TEXT NOT NULL, points INTEGER NOT NULL,
      available INTEGER NOT NULL DEFAULT 1, reason TEXT NOT NULL DEFAULT '',
      created_at_ms INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (check_id, signal_key)
    );
    CREATE TABLE classifications (
      issue_id TEXT PRIMARY KEY, issue_key TEXT NOT NULL, mapped INTEGER NOT NULL,
      classified_at_ms INTEGER NOT NULL DEFAULT 0, project_id TEXT, request_type_id TEXT,
      category TEXT, source TEXT, updated_at_ms INTEGER, purged_at_ms INTEGER
    );
    CREATE TABLE directory (
      account_id TEXT PRIMARY KEY, manager_account_id TEXT, phone_enc TEXT, phone_hash TEXT,
      privileged INTEGER NOT NULL DEFAULT 0, phone_masked TEXT, source TEXT,
      created_at_ms INTEGER, updated_at_ms INTEGER
    );
    CREATE TABLE people_refs (
      ref TEXT PRIMARY KEY, account_id TEXT UNIQUE, created_at_ms INTEGER NOT NULL,
      erased_at_ms INTEGER
    );
    CREATE TABLE privacy_refreshed (
      account_id TEXT PRIMARY KEY, refreshed_at_ms INTEGER NOT NULL
    );
    CREATE TABLE caller_numbers (
      id TEXT PRIMARY KEY, check_id TEXT NOT NULL, number_hash TEXT NOT NULL,
      recorded_by_ref TEXT, created_at_ms INTEGER NOT NULL
    );
    CREATE TABLE metrics_daily (
      day TEXT NOT NULL, project_id TEXT NOT NULL, metric TEXT NOT NULL, source TEXT NOT NULL,
      value INTEGER NOT NULL, zone TEXT NOT NULL, computed_at_ms INTEGER NOT NULL,
      PRIMARY KEY (day, project_id, metric, source)
    );
    CREATE TABLE campaigns (
      id TEXT PRIMARY KEY, rule TEXT NOT NULL, window_start_ms INTEGER NOT NULL,
      window_end_ms INTEGER NOT NULL, evidence TEXT NOT NULL, created_at_ms INTEGER NOT NULL,
      lockdown_until_ms INTEGER, ended_at_ms INTEGER, demo INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE check_cues (
      check_id TEXT NOT NULL, phrase_id TEXT NOT NULL, created_at_ms INTEGER NOT NULL,
      PRIMARY KEY (check_id, phrase_id)
    );
    CREATE TABLE overrides (
      id TEXT PRIMARY KEY, check_id TEXT NOT NULL, slot INTEGER, status TEXT NOT NULL,
      subject_account_id TEXT, request_type_id TEXT, tier TEXT NOT NULL, asked_by_account_id TEXT,
      decided_by_account_id TEXT, demo INTEGER NOT NULL DEFAULT 0, reason_length INTEGER NOT NULL,
      security_issue_key TEXT, asked_at_ms INTEGER NOT NULL, ask_ends_at_ms INTEGER,
      decided_at_ms INTEGER, ends_at_ms INTEGER, used_at_ms INTEGER, used_event_id TEXT,
      used_to_status_id TEXT, owner_asked_at_ms INTEGER, security_decided_at_ms INTEGER,
      security_used_at_ms INTEGER, owner_used_at_ms INTEGER, updated_at_ms INTEGER NOT NULL,
      UNIQUE (check_id, slot)
    );
  `);
  enforceWidths(db);
  return {
    exec: (sql, ...params) =>
      Promise.resolve(
        Number(
          db.prepare(sql.replace(/INSERT IGNORE/g, 'INSERT OR IGNORE')).run(...bind(params))
            .changes,
        ),
      ),
    query: <T>(sql: string, ...params: Value[]) =>
      Promise.resolve(db.prepare(sql).all(...bind(params)) as T[]),
    run: (sql, ...params) => {
      db.prepare(sql).run(...bind(params));
    },
    row: <T>(sql: string, ...params: Value[]) => db.prepare(sql).get(...bind(params)) as T,
  };
}
