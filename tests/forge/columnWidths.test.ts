// D54: every value the code writes fits its column. On 10 Dec Forge SQL silently truncated
// 'awaiting_approver' (17 characters) into factors.status VARCHAR(16), with no error; SQLite,
// which the other tests use, ignores VARCHAR lengths. This test reads the widths from the
// migrations' text (in enqueue order) and checks each value list against them.
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ApprovalRefusal } from '../../src/core/approval';
import { bypassEventId, finishedPassedEventId, monitoredEventId } from '../../src/core/bypass';
import { DIRECTORY_SOURCES, directoryEventId } from '../../src/core/directory';
import { flagEventId } from '../../src/core/flag';
import { impersonationIds, IMPERSONATION_MAX_TRIES, STEPS } from '../../src/core/impersonation';
import { MAX_OWNER_CHECKS } from '../../src/core/ownerCheck';
import { actorFromRef } from '../../src/core/peopleRef';
import { EXPORT_EVENT } from '../../src/core/ledgerExport';
import { OVERRIDE_STATUSES, overrideIds } from '../../src/core/override';
import { maskPhone } from '../../src/core/phone';
import { cantSignInClearedEventId, cantSignInEventId } from '../../src/core/reconcile';
import {
  confirmationTamperedSignal,
  CONTACT_MISMATCH_KEY,
  lockoutSignal,
  NUMBER_IMPERSONATION_KEY,
  NUMBER_RECENTLY_SET_KEY,
  scoreRequest,
} from '../../src/core/risk';
import { purgeEventId } from '../../src/core/retention';
import { SUBJECT_SOURCE_LABELS } from '../../src/core/subject';
import {
  CATEGORIES,
  CHANNELS,
  CHECK_STATUSES,
  CLASSIFICATION_SOURCES,
  FACTOR_STATUSES,
  FACTOR_TYPES,
  TIERS,
} from '../../src/core/types';
import { columnWidths, widthOf } from './schemaWidths';

const widths = columnWidths();

/** The values that don't fit `table.column`, with their lengths; [] when all fit. */
function tooLong(table: string, column: string, values: readonly string[]): string[] {
  const n = widthOf(widths, table, column);
  return values.filter((v) => v.length > n).map((v) => `${v} (${v.length} > ${n})`);
}

const longest = (values: readonly string[]): string =>
  values.reduce((a, b) => (b.length > a.length ? b : a), '');

// ---------- the value lists ----------

const SIGNAL_KEYS = [
  ...scoreRequest({
    creatorId: null,
    reporterId: null,
    appAccountId: null,
    channel: null,
    createdAtMs: null,
    subjectTimeZone: null,
    fallbackTimeZone: null,
    privileged: null,
  }).signals.map((s) => s.key),
  ...Array.from({ length: MAX_OWNER_CHECKS }, (_, i) => lockoutSignal(i + 1).key),
  confirmationTamperedSignal().key,
  NUMBER_RECENTLY_SET_KEY,
  CONTACT_MISMATCH_KEY,
  NUMBER_IMPERSONATION_KEY,
];

const SRC = join(__dirname, '..', '..', 'src');
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

/**
 * Every ledger event type: each quoted "word.word" literal in src (over-inclusive on purpose),
 * plus the per-type names built from a factor type (`${f.type}.sent`, D25's approval repairs).
 */
const EVENT_TYPES = [
  ...new Set([
    ...files(SRC).flatMap((path) =>
      [...readFileSync(path, 'utf8').matchAll(/'([a-z_]+\.[a-z_]+)'/g)].map((m) => m[1] ?? ''),
    ),
    ...FACTOR_TYPES.flatMap((t) => [`${t}.sent`, `${t}.failed`]),
  ]),
];

// Worst-case parts of an event id: ids at their column's width, epoch ms with 13 digits.
const U = randomUUID();
const MS = String(Date.now());
const ISSUE_ID = '9'.repeat(widthOf(widths, 'checks', 'issue_id'));
const TYPE_ID = '9'.repeat(widthOf(widths, 'checks', 'request_type_id'));
const ISSUE_KEY = 'K'.repeat(widthOf(widths, 'checks', 'issue_key'));
const VERSION = '9'.repeat(10);
/** guardVerifier's action names (src/forge/*.ts); the longest is used. */
const VERIFY_ACTIONS = [
  'start_owner_check',
  'submit_code',
  'cancel_owner_check',
  'send_manager_approval',
  'cancel_manager_approval',
  'mark_cant_sign_in',
  'clear_cant_sign_in',
  'withdraw',
];
/** The longest ApprovalRefusal; the type keeps it a real one. */
const LONGEST_REFUSAL: ApprovalRefusal = 'approver_is_callback_agent';

/** The event id shapes that carry more than one id, built as the code builds them. */
const EVENT_IDS: string[] = [
  U, // writeLedger's default: randomUUID()
  ...EVENT_TYPES.map((t) => `${t}:${U}`), // the common "<type>:<uuid>" shape
  `verify.self_refused:${U}:${longest(VERIFY_ACTIONS)}:${MS}`,
  `approval.refused:${U}:approve:${LONGEST_REFUSAL}:${MS}`,
  `check.rescored:${U}:${longest(SIGNAL_KEYS)}`,
  cantSignInEventId(U, Number(MS)),
  cantSignInClearedEventId(U, Number(MS)),
  `classification.mapped:${ISSUE_ID}:${TYPE_ID}`,
  `classification.unmapped:${ISSUE_ID}:${VERSION}`,
  `request_type.changed:${ISSUE_ID}:${TYPE_ID}:${TYPE_ID}`,
  `request_type.original_unknown:${ISSUE_ID}`,
  `assess.requested:${ISSUE_ID}`,
  flagEventId(ISSUE_ID),
  directoryEventId('directory.privileged_changed', U, actorFromRef(U)),
  `directory.baseline:${actorFromRef(U)}`,
  `backfill.progress:${U}:${VERSION}`,
  bypassEventId(U),
  monitoredEventId(U),
  finishedPassedEventId(U),
  `gate:${U}`,
  `confirmation.restored:${U}:${ISSUE_KEY}`,
  `confirmation.tampered:${U}:${ISSUE_KEY}`,
  `code.reissued:${U}:${VERSION}`,
  `code.wrong:${U}:${VERSION}`,
  `check.verified:${U}:${longest(TIERS)}`,
  `check.reopened:${U}:${longest(TIERS)}`,
  `policy.changed:${VERSION}`,
  // Step 6 (D56).
  impersonationIds.reported(U),
  impersonationIds.started(U, IMPERSONATION_MAX_TRIES),
  ...STEPS.map((s) => impersonationIds.step(U, s)),
  ...STEPS.map((s) => impersonationIds.failed(U, s, IMPERSONATION_MAX_TRIES)),
  impersonationIds.done(U),
  impersonationIds.callerNumber(U, Number(MS)),
  // Phase 3.1 (D71 to D74).
  `privacy.reported:${VERSION}:${VERSION}`,
  `privacy.erased:${VERSION}:${VERSION}:${MS}`,
  purgeEventId(Number(MS), [U, U]),
  `${EXPORT_EVENT}:${U}`,
  `privacy.test_seeded:${MS}`,
  `privacy.test_removed:${MS}`,
  // Phase 4 (D86).
  ...[
    overrideIds.asked,
    overrideIds.approved,
    overrideIds.refused,
    overrideIds.used,
    overrideIds.withdrawn,
    overrideIds.expired,
    overrideIds.voided,
    overrideIds.failed,
  ].map((id) => id(U)),
  overrideIds.reused(U, U),
  overrideIds.notAllowed(U, 'decide', Number(MS)),
];

// ---------- the test ----------

describe('every value the code writes fits its column (D54)', () => {
  it('reads the widths from the migrations, in enqueue order', () => {
    expect(widthOf(widths, 'checks', 'status')).toBeGreaterThan(0);
    expect(widths.has('probe_log')).toBe(false); // created by v001, dropped by v002
    expect(EVENT_TYPES).toEqual(expect.arrayContaining(['manager_approval.sent', 'gate.bypassed']));
  });

  it.each([
    ['factors', 'status', FACTOR_STATUSES],
    ['factors', 'type', FACTOR_TYPES],
    ['factors', 'id', [U]],
    ['factors', 'check_id', [U]],
    ['checks', 'status', CHECK_STATUSES],
    ['checks', 'tier', TIERS],
    ['checks', 'tier_floor', TIERS],
    ['checks', 'category', CATEGORIES],
    ['checks', 'channel', CHANNELS],
    ['checks', 'subject_source', Object.keys(SUBJECT_SOURCE_LABELS)],
    ['classifications', 'category', CATEGORIES],
    ['classifications', 'source', CLASSIFICATION_SOURCES],
    ['directory', 'source', [...DIRECTORY_SOURCES, 'test']], // 'test': P13's closed account
    ['privacy_refreshed', 'account_id', ['a'.repeat(128)]], // isReportableId's longest
    ['directory', 'phone_masked', [maskPhone(`+${'9'.repeat(15)}`)]],
    ['signals', 'signal_key', SIGNAL_KEYS],
    ['ledger', 'event_type', EVENT_TYPES],
    ['ledger', 'event_id', EVENT_IDS],
    ['ledger', 'actor_account_id', [actorFromRef(U)]],
    ['overrides', 'id', [U]],
    ['overrides', 'check_id', [U]],
    ['overrides', 'status', OVERRIDE_STATUSES],
    ['overrides', 'tier', TIERS],
    ['overrides', 'used_event_id', [U]],
    ['overrides', 'request_type_id', [TYPE_ID]],
    ['overrides', 'security_issue_key', [ISSUE_KEY]],
    ['caller_numbers', 'id', [U]],
    ['caller_numbers', 'check_id', [U]],
    ['caller_numbers', 'number_hash', ['f'.repeat(64)]],
    ['caller_numbers', 'recorded_by_ref', [actorFromRef(U)]],
  ] as const)('%s.%s', (table, column, values) => {
    expect(values.length).toBeGreaterThan(0);
    expect(tooLong(table, column, values)).toEqual([]);
  });
});
