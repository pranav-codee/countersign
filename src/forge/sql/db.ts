// Thin helpers over @forge/sql. One statement per call (Forge SQL has no multi-statement
// queries and no transactions), so every write is idempotent or conditional on its own.
import { sql } from '@forge/sql';
import type { UpdateQueryResponse } from '@forge/sql';
import { redactPersonalData } from '../../core/util';

type Param = string | number | boolean | null;

/** Booleans are sent as 1 and 0, which MySQL BOOLEAN (TINYINT) columns store. */
function bind(params: Param[]): (string | number | null)[] {
  return params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p));
}

export async function query<T>(statement: string, ...params: Param[]): Promise<T[]> {
  const result = await sql
    .prepare<T>(statement)
    .bindParams(...bind(params))
    .execute();
  return result.rows as T[];
}

/** Runs an INSERT, UPDATE or DELETE and returns the number of affected rows. */
export async function exec(statement: string, ...params: Param[]): Promise<number> {
  const result = await sql
    .prepare<UpdateQueryResponse>(statement)
    .bindParams(...bind(params))
    .execute();
  return result.rows.affectedRows;
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    const extra = (error as { context?: unknown }).context;
    return `${error.message} ${extra ? JSON.stringify(extra) : ''}`;
  }
  return typeof error === 'object' && error !== null ? JSON.stringify(error) : String(error);
}

/** True when the statement failed on a unique or primary key. */
export function isDuplicateKey(error: unknown): boolean {
  return /duplicate entry|ER_DUP_ENTRY|\b1062\b/i.test(errorText(error));
}

/** True when the statement failed because a table doesn't exist (a migration hasn't run). */
export function isMissingTable(error: unknown): boolean {
  return /doesn't exist|ER_NO_SUCH_TABLE|\b1146\b/i.test(errorText(error));
}

/** True when the statement named a column that doesn't exist (a migration hasn't run). */
export function isUnknownColumn(error: unknown): boolean {
  return /unknown column|ER_BAD_FIELD_ERROR|\b1054\b/i.test(errorText(error));
}

/**
 * True when the statement failed on a missing table or column: the shape of a schema that a
 * migration hasn't brought up to date yet. Synchronous and free; callers that can afford it
 * confirm with the migration runner (`isUpgradePending` in schema.ts).
 */
export function isSchemaError(error: unknown): boolean {
  return isMissingTable(error) || isUnknownColumn(error);
}

/** A short, safe description of an error for the logs. */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return redactPersonalData(`${typeof code === 'string' ? `${code}: ` : ''}${error.message}`);
  }
  if (typeof error === 'object' && error !== null) {
    const record = error as Record<string, unknown>;
    const code = typeof record.code === 'string' ? record.code : 'UNKNOWN';
    // 1.1.3: a raw HTTP response (or another class instance) has no own fields to show, so
    // JSON gave "{}". Name the class, and the status when there is one.
    const ctor = (error as { constructor?: { name?: unknown } }).constructor?.name;
    const kind = typeof ctor === 'string' && ctor.length > 0 && ctor !== 'Object' ? ctor : null;
    if (typeof record.status === 'number') {
      const statusText =
        typeof record.statusText === 'string' && record.statusText ? ` ${record.statusText}` : '';
      return redactPersonalData(`${kind ?? code}: HTTP ${record.status}${statusText}`);
    }
    const message = typeof record.message === 'string' ? record.message : JSON.stringify(record);
    return redactPersonalData(kind ? `${kind} ${code}: ${message}` : `${code}: ${message}`);
  }
  return redactPersonalData(String(error));
}

/** SQL numbers can arrive as numbers or strings (BIGINT); booleans as 0/1. */
export function num(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : (value as number);
  return Number.isFinite(n) ? n : 0;
}

export function numOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : num(value);
}

export function bool(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
}
