import { migrationRunner } from '@forge/sql';

// Versioned schema migrations. Forge SQL tracks each operation name per installation and runs
// only the ones it has not run before, so names must never change once deployed.
// Every statement is idempotent (IF EXISTS / IF NOT EXISTS), because runs are retried.
// No AUTO_INCREMENT and no foreign keys (Forge SQL guidance); times are epoch milliseconds.

// v001 (probes, retired): kept so the runner's history stays consistent on existing installs.
const CREATE_PROBE_LOG = `CREATE TABLE IF NOT EXISTS probe_log (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  probe VARCHAR(16) NOT NULL,
  request_key VARCHAR(32) NULL,
  outcome VARCHAR(64) NOT NULL,
  detail VARCHAR(1024) NULL,
  duration_ms INT NULL,
  INDEX idx_probe_log_created (created_at)
)`;

const DROP_PROBE_LOG = 'DROP TABLE IF EXISTS probe_log';

/** One row per request in a covered space: the request type at creation, sticky (D14). */
const CREATE_CLASSIFICATIONS = `CREATE TABLE IF NOT EXISTS classifications (
  issue_id VARCHAR(32) NOT NULL PRIMARY KEY,
  issue_key VARCHAR(64) NOT NULL,
  project_id VARCHAR(32) NOT NULL,
  request_type_id VARCHAR(32) NULL,
  mapped BOOLEAN NOT NULL,
  category VARCHAR(32) NULL,
  source VARCHAR(16) NOT NULL,
  classified_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL,
  INDEX idx_classifications_project_type (project_id, request_type_id)
)`;

const CREATE_CHECKS = `CREATE TABLE IF NOT EXISTS checks (
  id CHAR(36) NOT NULL PRIMARY KEY,
  issue_id VARCHAR(32) NOT NULL,
  issue_key VARCHAR(64) NOT NULL,
  project_id VARCHAR(32) NOT NULL,
  request_type_id VARCHAR(32) NULL,
  subject_account_id VARCHAR(128) NULL,
  category VARCHAR(32) NOT NULL,
  channel VARCHAR(32) NULL,
  score INT NOT NULL,
  tier VARCHAR(16) NOT NULL,
  tier_floor VARCHAR(16) NULL,
  policy_version INT NOT NULL,
  status VARCHAR(16) NOT NULL,
  owner_checks_sent INT NOT NULL DEFAULT 0,
  created_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL,
  UNIQUE KEY uq_checks_issue (issue_id),
  INDEX idx_checks_status_created (status, created_at_ms),
  INDEX idx_checks_subject_created (subject_account_id, created_at_ms)
)`;

const CREATE_SIGNALS = `CREATE TABLE IF NOT EXISTS signals (
  check_id CHAR(36) NOT NULL,
  signal_key VARCHAR(32) NOT NULL,
  points INT NOT NULL,
  available BOOLEAN NOT NULL,
  reason VARCHAR(255) NOT NULL,
  created_at_ms BIGINT NOT NULL,
  PRIMARY KEY (check_id, signal_key)
)`;

const CREATE_FACTORS = `CREATE TABLE IF NOT EXISTS factors (
  id CHAR(36) NOT NULL PRIMARY KEY,
  check_id CHAR(36) NOT NULL,
  type VARCHAR(32) NOT NULL,
  status VARCHAR(16) NOT NULL,
  subject_account_id VARCHAR(128) NOT NULL,
  confirmation_issue_id VARCHAR(32) NULL,
  confirmation_issue_key VARCHAR(64) NULL,
  code_hash CHAR(64) NULL,
  code_expires_at_ms BIGINT NULL,
  codes_issued INT NOT NULL DEFAULT 0,
  attempts INT NOT NULL DEFAULT 0,
  sent_by_account_id VARCHAR(128) NULL,
  created_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL,
  finished_at_ms BIGINT NULL,
  INDEX idx_factors_check (check_id),
  UNIQUE KEY uq_factors_confirmation_issue (confirmation_issue_id),
  UNIQUE KEY uq_factors_confirmation_key (confirmation_issue_key)
)`;

/** Append-only, hash-chained (D16). seq is assigned by the writer, never AUTO_INCREMENT. */
const CREATE_LEDGER = `CREATE TABLE IF NOT EXISTS ledger (
  seq BIGINT NOT NULL PRIMARY KEY,
  event_id VARCHAR(128) NOT NULL,
  check_id CHAR(36) NULL,
  issue_id VARCHAR(32) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_account_id VARCHAR(128) NULL,
  data TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL,
  prev_hash CHAR(64) NOT NULL,
  hash CHAR(64) NOT NULL,
  UNIQUE KEY uq_ledger_event (event_id),
  INDEX idx_ledger_check (check_id),
  INDEX idx_ledger_issue (issue_id)
)`;

// v003_1 (Phase 1.1): where the subject came from (D27), and each factor's deadline (D26).
// Nullable, so rows written before 1.1 stay valid and the old code keeps working.
const ADD_CHECKS_SUBJECT_SOURCE =
  'ALTER TABLE checks ADD COLUMN IF NOT EXISTS subject_source VARCHAR(16) NULL';
const ADD_FACTORS_EXPIRES_AT =
  'ALTER TABLE factors ADD COLUMN IF NOT EXISTS expires_at_ms BIGINT NULL';

// v003_2 (Phase 1.1.1): the claim that lets only one worker close a confirmation request.
const ADD_FACTORS_CLOSE_CLAIMED_AT =
  'ALTER TABLE factors ADD COLUMN IF NOT EXISTS close_claimed_at_ms BIGINT NULL';

// v004 (Phase 2 step 1, D39): opaque people references. From v004 the ledger's actor column holds
// "ref:<uuid>"; this table maps a ref to its account. Erasing a person sets account_id to NULL,
// so the ledger still verifies but no longer names them.
const CREATE_PEOPLE_REFS = `CREATE TABLE IF NOT EXISTS people_refs (
  ref CHAR(36) NOT NULL PRIMARY KEY,
  account_id VARCHAR(128) NULL,
  created_at_ms BIGINT NOT NULL,
  erased_at_ms BIGINT NULL,
  UNIQUE KEY uq_people_refs_account (account_id)
)`;

// v005 (Phase 2 step 2, D38): the directory. The number on file is stored encrypted (phone_enc),
// masked (phone_masked) and as a keyed hash (phone_hash); never in clear text.
const CREATE_DIRECTORY = `CREATE TABLE IF NOT EXISTS directory (
  account_id VARCHAR(128) NOT NULL PRIMARY KEY,
  manager_account_id VARCHAR(128) NULL,
  phone_enc VARCHAR(255) NULL,
  phone_masked VARCHAR(16) NULL,
  phone_hash CHAR(64) NULL,
  privileged BOOLEAN NOT NULL DEFAULT FALSE,
  source VARCHAR(16) NOT NULL,
  created_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL,
  INDEX idx_directory_phone_hash (phone_hash),
  INDEX idx_directory_manager (manager_account_id)
)`;

// v006 (Phase 2 step 4): approvals, "Caller can't sign in", the demo flag, and when the directory's
// trust-root values were last set (D41, D42). Every column is nullable or defaulted, so rows
// written before stay valid. The unique index is last: two clicks can't claim the same approval
// slot, and NULL slots (owner checks, failed sends) never collide.
const ADD_FACTORS_APPROVER =
  'ALTER TABLE factors ADD COLUMN IF NOT EXISTS approver_account_id VARCHAR(128) NULL';
const ADD_FACTORS_SLOT = 'ALTER TABLE factors ADD COLUMN IF NOT EXISTS slot INT NULL';
const ADD_CHECKS_CANT_SIGN_IN =
  'ALTER TABLE checks ADD COLUMN IF NOT EXISTS cant_sign_in_at_ms BIGINT NULL';
const ADD_CHECKS_DEMO =
  'ALTER TABLE checks ADD COLUMN IF NOT EXISTS demo BOOLEAN NOT NULL DEFAULT FALSE';
const ADD_DIRECTORY_PHONE_SET_AT =
  'ALTER TABLE directory ADD COLUMN IF NOT EXISTS phone_set_at_ms BIGINT NULL';
const ADD_DIRECTORY_MANAGER_SET_AT =
  'ALTER TABLE directory ADD COLUMN IF NOT EXISTS manager_set_at_ms BIGINT NULL';
const ADD_FACTORS_SLOT_UNIQUE =
  'CREATE UNIQUE INDEX IF NOT EXISTS uq_factors_check_type_slot ON factors (check_id, type, slot)';

// v007 (D54): 'awaiting_approver' is 17 characters and factors.status was VARCHAR(16); Forge SQL
// truncated it on insert with no error. Widening a VARCHAR keeps every stored value, and running
// it again on a VARCHAR(32) column changes nothing. MODIFY replaces the whole column definition,
// so NOT NULL is restated. The rows already truncated are repaired by ordinary SQL after the
// runner (lifecycle.ts), not here: the runner sends statements to the DDL endpoint, and a
// refused UPDATE would leave this migration pending for good.
export const FACTOR_STATUS_WIDTH_MIGRATION = 'v007_factors_status_width';
const WIDEN_FACTORS_STATUS = 'ALTER TABLE factors MODIFY COLUMN status VARCHAR(32) NOT NULL';

// v008 (step 6, D56): the numbers callers gave, only as keyed hashes under the directory's hash
// key (D37), so they compare with numbers on file and across checks. Never the number itself.
// recorded_by_ref is the opaque people ref (D39), "ref:<uuid>".
export const CALLER_NUMBERS_MIGRATION = 'v008_create_caller_numbers';
const CREATE_CALLER_NUMBERS = `CREATE TABLE IF NOT EXISTS caller_numbers (
  id CHAR(36) NOT NULL PRIMARY KEY,
  check_id CHAR(36) NOT NULL,
  number_hash CHAR(64) NOT NULL,
  recorded_by_ref VARCHAR(64) NULL,
  created_at_ms BIGINT NOT NULL,
  INDEX idx_caller_numbers_check (check_id),
  INDEX idx_caller_numbers_hash (number_hash)
)`;

// v009 (Phase 3, D61 to D65): the dashboard's daily rollup, the campaign radar's campaigns and
// the phrase ids R3 counts. metrics_daily is long format; source keeps live and demo rows apart
// (D62), and project_id '*' holds the site totals. check_cues holds phrase ids such as
// 'urgency:0', never request text. The indexes serve R1 and R4, the rollup's ranges, the Ledger
// tab's search by key, and the factor mix.
const CREATE_METRICS_DAILY = `CREATE TABLE IF NOT EXISTS metrics_daily (
  day CHAR(10) NOT NULL,
  project_id VARCHAR(32) NOT NULL,
  metric VARCHAR(32) NOT NULL,
  source VARCHAR(8) NOT NULL,
  value BIGINT NOT NULL,
  zone VARCHAR(64) NOT NULL,
  computed_at_ms BIGINT NOT NULL,
  PRIMARY KEY (day, project_id, metric, source),
  INDEX idx_metrics_source_day (source, day)
)`;
const CREATE_CAMPAIGNS = `CREATE TABLE IF NOT EXISTS campaigns (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  rule VARCHAR(8) NOT NULL,
  window_start_ms BIGINT NOT NULL,
  window_end_ms BIGINT NOT NULL,
  evidence TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL,
  lockdown_until_ms BIGINT NULL,
  ended_at_ms BIGINT NULL,
  demo BOOLEAN NOT NULL DEFAULT FALSE,
  INDEX idx_campaigns_created (created_at_ms)
)`;
const CREATE_CHECK_CUES = `CREATE TABLE IF NOT EXISTS check_cues (
  check_id CHAR(36) NOT NULL,
  phrase_id VARCHAR(32) NOT NULL,
  created_at_ms BIGINT NOT NULL,
  PRIMARY KEY (check_id, phrase_id),
  INDEX idx_check_cues_phrase (phrase_id, created_at_ms)
)`;
const ADD_LEDGER_TYPE_CREATED_INDEX =
  'CREATE INDEX IF NOT EXISTS idx_ledger_type_created ON ledger (event_type, created_at_ms)';
const ADD_CHECKS_CREATED_INDEX =
  'CREATE INDEX IF NOT EXISTS idx_checks_created ON checks (created_at_ms)';
const ADD_CHECKS_ISSUE_KEY_INDEX =
  'CREATE INDEX IF NOT EXISTS idx_checks_issue_key ON checks (issue_key)';
const ADD_FACTORS_STATUS_FINISHED_INDEX =
  'CREATE INDEX IF NOT EXISTS idx_factors_status_finished ON factors (status, finished_at_ms)';

/** The last v009 migration: the dashboard, radar and demo history wait for it. */
export const PHASE3_MIGRATION = 'v009_factors_status_finished_index';

// v010 (Phase 3.1, D71 to D74): personal-data reporting, closed-account erasure and retention.
// privacy_refreshed holds when an account answered "updated", so later reports date from then
// (the user privacy guide's updatedAt). A purged request keeps its classification, marked, so
// nothing recreates its check (D73), and the Ledger search still finds it by key. Erasure nulls a
// closed account's factor references, so the subject column becomes nullable (MODIFY restates the
// whole definition, as v007 did). The two factor indexes serve the report's keyset reads and the
// erasure's updates.
const CREATE_PRIVACY_REFRESHED = `CREATE TABLE IF NOT EXISTS privacy_refreshed (
  account_id VARCHAR(128) NOT NULL PRIMARY KEY,
  refreshed_at_ms BIGINT NOT NULL
)`;
const ADD_CLASSIFICATIONS_PURGED_AT =
  'ALTER TABLE classifications ADD COLUMN IF NOT EXISTS purged_at_ms BIGINT NULL';
const ADD_CLASSIFICATIONS_ISSUE_KEY_INDEX =
  'CREATE INDEX IF NOT EXISTS idx_classifications_issue_key ON classifications (issue_key)';
const MAKE_FACTORS_SUBJECT_NULLABLE =
  'ALTER TABLE factors MODIFY COLUMN subject_account_id VARCHAR(128) NULL';
const ADD_FACTORS_APPROVER_INDEX =
  'CREATE INDEX IF NOT EXISTS idx_factors_approver ON factors (approver_account_id, created_at_ms)';
const ADD_FACTORS_SENT_BY_INDEX =
  'CREATE INDEX IF NOT EXISTS idx_factors_sent_by ON factors (sent_by_account_id, created_at_ms)';

// D82 (audit C2, C32): why a verified check no longer completes its request. The gate reads both,
// so before v011 has run it fails closed for a verified check, with the upgrade message.
const ADD_CHECKS_REPORTER_CHANGED =
  'ALTER TABLE checks ADD COLUMN IF NOT EXISTS reporter_changed_at_ms BIGINT NULL';
const ADD_CHECKS_TYPE_CHANGED =
  'ALTER TABLE checks ADD COLUMN IF NOT EXISTS type_changed_at_ms BIGINT NULL';

// v012 (Phase 4, D86): the two-person override. Its own table, not a factor row: every passed
// factor counts as proof, and an override never does. slot is null once an ask failed, so its
// place is free again. The account columns are indexed for D72's report and erasure, and those two
// jobs and the purge (D73) wait for this table.
export const OVERRIDES_MIGRATION = 'v012_create_overrides';
const CREATE_OVERRIDES = `CREATE TABLE IF NOT EXISTS overrides (
  id CHAR(36) NOT NULL PRIMARY KEY,
  check_id CHAR(36) NOT NULL,
  slot INT NULL,
  status VARCHAR(16) NOT NULL,
  subject_account_id VARCHAR(128) NULL,
  request_type_id VARCHAR(32) NULL,
  tier VARCHAR(16) NOT NULL,
  asked_by_account_id VARCHAR(128) NULL,
  decided_by_account_id VARCHAR(128) NULL,
  demo BOOLEAN NOT NULL DEFAULT FALSE,
  reason_length INT NOT NULL,
  security_issue_key VARCHAR(64) NULL,
  asked_at_ms BIGINT NOT NULL,
  ask_ends_at_ms BIGINT NULL,
  decided_at_ms BIGINT NULL,
  ends_at_ms BIGINT NULL,
  used_at_ms BIGINT NULL,
  used_event_id CHAR(36) NULL,
  used_to_status_id VARCHAR(32) NULL,
  owner_asked_at_ms BIGINT NULL,
  security_decided_at_ms BIGINT NULL,
  security_used_at_ms BIGINT NULL,
  owner_used_at_ms BIGINT NULL,
  updated_at_ms BIGINT NOT NULL,
  UNIQUE KEY uq_overrides_check_slot (check_id, slot),
  INDEX idx_overrides_status_asked (status, asked_at_ms),
  INDEX idx_overrides_asked (asked_at_ms),
  INDEX idx_overrides_subject (subject_account_id, asked_at_ms),
  INDEX idx_overrides_asked_by (asked_by_account_id, asked_at_ms),
  INDEX idx_overrides_decided_by (decided_by_account_id, asked_at_ms)
)`;

// The app must have exactly one migrationRunner chain; this module is the only place it is built.
export const migrations = migrationRunner
  .enqueue('v001_create_probe_log', CREATE_PROBE_LOG)
  .enqueue('v002_drop_probe_log', DROP_PROBE_LOG)
  .enqueue('v002_create_classifications', CREATE_CLASSIFICATIONS)
  .enqueue('v002_create_checks', CREATE_CHECKS)
  .enqueue('v002_create_signals', CREATE_SIGNALS)
  .enqueue('v002_create_factors', CREATE_FACTORS)
  .enqueue('v002_create_ledger', CREATE_LEDGER)
  .enqueue('v003_1_checks_subject_source', ADD_CHECKS_SUBJECT_SOURCE)
  .enqueue('v003_1_factors_expires_at', ADD_FACTORS_EXPIRES_AT)
  .enqueue('v003_2_factors_close_claimed_at', ADD_FACTORS_CLOSE_CLAIMED_AT)
  .enqueue('v004_create_people_refs', CREATE_PEOPLE_REFS)
  .enqueue('v005_create_directory', CREATE_DIRECTORY)
  .enqueue('v006_factors_approver', ADD_FACTORS_APPROVER)
  .enqueue('v006_factors_slot', ADD_FACTORS_SLOT)
  .enqueue('v006_checks_cant_sign_in', ADD_CHECKS_CANT_SIGN_IN)
  .enqueue('v006_checks_demo', ADD_CHECKS_DEMO)
  .enqueue('v006_directory_phone_set_at', ADD_DIRECTORY_PHONE_SET_AT)
  .enqueue('v006_directory_manager_set_at', ADD_DIRECTORY_MANAGER_SET_AT)
  .enqueue('v006_factors_slot_unique', ADD_FACTORS_SLOT_UNIQUE)
  .enqueue('v007_factors_status_width', WIDEN_FACTORS_STATUS)
  .enqueue('v008_create_caller_numbers', CREATE_CALLER_NUMBERS)
  .enqueue('v009_create_metrics_daily', CREATE_METRICS_DAILY)
  .enqueue('v009_create_campaigns', CREATE_CAMPAIGNS)
  .enqueue('v009_create_check_cues', CREATE_CHECK_CUES)
  .enqueue('v009_ledger_type_created_index', ADD_LEDGER_TYPE_CREATED_INDEX)
  .enqueue('v009_checks_created_index', ADD_CHECKS_CREATED_INDEX)
  .enqueue('v009_checks_issue_key_index', ADD_CHECKS_ISSUE_KEY_INDEX)
  .enqueue('v009_factors_status_finished_index', ADD_FACTORS_STATUS_FINISHED_INDEX)
  .enqueue('v010_create_privacy_refreshed', CREATE_PRIVACY_REFRESHED)
  .enqueue('v010_classifications_purged_at', ADD_CLASSIFICATIONS_PURGED_AT)
  .enqueue('v010_classifications_issue_key_index', ADD_CLASSIFICATIONS_ISSUE_KEY_INDEX)
  .enqueue('v010_factors_subject_nullable', MAKE_FACTORS_SUBJECT_NULLABLE)
  .enqueue('v010_factors_approver_index', ADD_FACTORS_APPROVER_INDEX)
  .enqueue('v010_factors_sent_by_index', ADD_FACTORS_SENT_BY_INDEX)
  .enqueue('v011_checks_reporter_changed', ADD_CHECKS_REPORTER_CHANGED)
  .enqueue('v011_checks_type_changed', ADD_CHECKS_TYPE_CHANGED)
  .enqueue('v012_create_overrides', CREATE_OVERRIDES);

/** Every migration name this build expects, in order. The admin page compares with the runner. */
export const EXPECTED_MIGRATIONS = [
  'v001_create_probe_log',
  'v002_drop_probe_log',
  'v002_create_classifications',
  'v002_create_checks',
  'v002_create_signals',
  'v002_create_factors',
  'v002_create_ledger',
  'v003_1_checks_subject_source',
  'v003_1_factors_expires_at',
  'v003_2_factors_close_claimed_at',
  'v004_create_people_refs',
  'v005_create_directory',
  'v006_factors_approver',
  'v006_factors_slot',
  'v006_checks_cant_sign_in',
  'v006_checks_demo',
  'v006_directory_phone_set_at',
  'v006_directory_manager_set_at',
  'v006_factors_slot_unique',
  FACTOR_STATUS_WIDTH_MIGRATION,
  CALLER_NUMBERS_MIGRATION,
  'v009_create_metrics_daily',
  'v009_create_campaigns',
  'v009_create_check_cues',
  'v009_ledger_type_created_index',
  'v009_checks_created_index',
  'v009_checks_issue_key_index',
  PHASE3_MIGRATION,
  'v010_create_privacy_refreshed',
  'v010_classifications_purged_at',
  'v010_classifications_issue_key_index',
  'v010_factors_subject_nullable',
  'v010_factors_approver_index',
  'v010_factors_sent_by_index',
  'v011_checks_reporter_changed',
  'v011_checks_type_changed',
  OVERRIDES_MIGRATION,
];
