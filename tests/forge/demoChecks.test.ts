// D68: the demo checks' rows go, and only theirs, against the in-memory database (M).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestDb } from './sqlite';

const m = vi.hoisted(() => ({ db: null as TestDb | null }));

vi.mock('@forge/sql', () => ({ sql: {} }));
vi.mock('../../src/forge/sql/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/forge/sql/db')>()),
  exec: (sql: string, ...p: (string | number | boolean | null)[]) =>
    (m.db as TestDb).exec(sql, ...p),
  query: <T>(sql: string, ...p: (string | number | boolean | null)[]) =>
    (m.db as TestDb).query<T>(sql, ...p),
}));

const { deleteDemoChecks, listDemoChecks, markCheckDemo } =
  await import('../../src/forge/sql/demo');
const { testDb } = await import('./sqlite');

let db: TestDb;

function seed(id: string, issueId: string, demo: boolean) {
  db.run(
    `INSERT INTO checks (id, status, score, tier, updated_at_ms, issue_id, issue_key, demo)
     VALUES (?, 'open', 0, 'low', 0, ?, ?, ?)`,
    id,
    issueId,
    `ITH-${issueId}`,
    demo,
  );
  db.run("INSERT INTO signals (check_id, signal_key, points) VALUES (?, 'channel', 0)", id);
  db.run(
    `INSERT INTO factors (id, check_id, type, status, confirmation_issue_key)
     VALUES (?, ?, 'owner_check', 'awaiting_owner', ?)`,
    `f-${id}`,
    id,
    `CONF-${id}`,
  );
  db.run(
    "INSERT INTO caller_numbers (id, check_id, number_hash, created_at_ms) VALUES (?, ?, 'h', 0)",
    `n-${id}`,
    id,
  );
  db.run(
    "INSERT INTO check_cues (check_id, phrase_id, created_at_ms) VALUES (?, 'urgency:0:aa', 0)",
    id,
  );
  db.run(
    `INSERT INTO overrides (id, check_id, slot, status, tier, demo, reason_length, asked_at_ms, updated_at_ms)
     VALUES (?, ?, 1, 'used', 'low', ?, 20, 1, 1)`,
    `o-${id}`,
    id,
    demo,
  );
  db.run(
    'INSERT INTO classifications (issue_id, issue_key, mapped) VALUES (?, ?, 1)',
    issueId,
    `ITH-${issueId}`,
  );
}

const count = (table: string) => db.row<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).n;

beforeEach(() => {
  db = testDb();
  m.db = db;
  seed('live', '1', false);
  seed('demo', '2', true);
});

describe('demo checks', () => {
  it('lists the demo checks and their confirmation requests only', async () => {
    expect(await listDemoChecks()).toEqual({
      checkIds: ['demo'],
      issueIds: ['2'],
      confirmationKeys: ['CONF-demo'],
      confirmationsByCheck: { demo: ['CONF-demo'] },
    });
  });

  it('deletes every row of the demo checks and none of a live one (M)', async () => {
    expect(await deleteDemoChecks(await listDemoChecks())).toBe(1);
    for (const table of [
      'checks',
      'signals',
      'factors',
      'caller_numbers',
      'check_cues',
      'classifications',
      'overrides',
    ]) {
      expect(count(table)).toBe(1);
    }
    expect(db.row<{ id: string }>('SELECT id FROM checks').id).toBe('live');
  });

  it('a live check id passed in by mistake is still never deleted (M)', async () => {
    await deleteDemoChecks({
      checkIds: ['live', 'demo'],
      issueIds: ['1', '2'],
      confirmationKeys: [],
    });
    expect(db.row<{ id: string }>('SELECT id FROM checks').id).toBe('live');
    expect(count('factors')).toBe(1);
  });

  it('markCheckDemo marks one issue', async () => {
    expect(await markCheckDemo('1')).toBe(true);
    expect(await markCheckDemo('nope')).toBe(false);
  });
});
