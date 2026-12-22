// The database upgrade window (step 4 review, fix 2): which errors mean "a migration hasn't run",
// and the runner check that keeps a real bug from being shown as an upgrade.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ list: vi.fn() }));

vi.mock('@forge/sql', () => ({ sql: {} }));
vi.mock('../../src/forge/sql/migrations', () => ({
  EXPECTED_MIGRATIONS: ['v001_a', 'v006_b'],
  migrations: { list: m.list },
}));

const { isSchemaError, isUnknownColumn, isMissingTable, isDuplicateKey } =
  await import('../../src/forge/sql/db');
const { isMigrationPending, isUpgradePending, pendingMigrations } =
  await import('../../src/forge/schema');

/** The shape @forge/sql throws (ForgeSQLAPIError): a code, a message and a context. */
function sqlError(message: string, context: object = {}): Error {
  return Object.assign(new Error(message), { code: 'SQL_EXECUTION_ERROR', context });
}

const unknownColumn = sqlError("Unknown column 'f.slot' in 'field list'");
const unknownColumnByCode = sqlError('statement failed', {
  debug: { code: 'ER_BAD_FIELD_ERROR', errno: 1054 },
});
const missingTable = sqlError("Table 'app.checks' doesn't exist");
const duplicate = sqlError("Duplicate entry 'c1-manager_approval-1' for key", {
  debug: { code: 'ER_DUP_ENTRY', errno: 1062 },
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('isSchemaError', () => {
  it('recognises a missing column or table, by message or by code', () => {
    expect(isUnknownColumn(unknownColumn)).toBe(true);
    expect(isUnknownColumn(unknownColumnByCode)).toBe(true);
    expect(isMissingTable(missingTable)).toBe(true);
    for (const e of [unknownColumn, unknownColumnByCode, missingTable]) {
      expect(isSchemaError(e)).toBe(true);
    }
  });

  it('is false for other failures', () => {
    expect(isDuplicateKey(duplicate)).toBe(true);
    expect(isSchemaError(duplicate)).toBe(false);
    expect(isSchemaError(new Error('HTTP 503'))).toBe(false);
    expect(isSchemaError(sqlError('Query timed out'))).toBe(false);
  });
});

describe('isUpgradePending', () => {
  it('is true for a schema error while the runner still has a migration to apply', async () => {
    m.list.mockResolvedValue([{ name: 'v001_a', migratedAt: new Date() }]);
    expect(await pendingMigrations()).toEqual(['v006_b']);
    expect(await isUpgradePending(unknownColumn)).toBe(true);
  });

  it("is true when the runner can't be read yet (a fresh install)", async () => {
    m.list.mockRejectedValue(missingTable);
    expect(await pendingMigrations()).toBeNull();
    expect(await isUpgradePending(missingTable)).toBe(true);
  });

  it('is false for a schema error with every migration applied: that is a bug', async () => {
    m.list.mockResolvedValue([
      { name: 'v001_a', migratedAt: new Date() },
      { name: 'v006_b', migratedAt: new Date() },
    ]);
    expect(await isUpgradePending(unknownColumn)).toBe(false);
  });

  it("never reads the runner for an error that isn't a schema error", async () => {
    expect(await isUpgradePending(duplicate)).toBe(false);
    expect(await isUpgradePending(new Error('HTTP 503'))).toBe(false);
    expect(m.list).not.toHaveBeenCalled();
  });
});

describe('isMigrationPending (D54)', () => {
  it('is true while that migration is unapplied, false once it is', async () => {
    m.list.mockResolvedValue([{ name: 'v001_a', migratedAt: new Date() }]);
    expect(await isMigrationPending('v006_b')).toBe(true);
    expect(await isMigrationPending('v001_a')).toBe(false);
  });

  it("is true when the runner can't be read, so a caller refuses rather than guesses", async () => {
    m.list.mockRejectedValue(missingTable);
    expect(await isMigrationPending('v006_b')).toBe(true);
  });
});
