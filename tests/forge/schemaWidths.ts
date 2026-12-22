// The width of every CHAR(n) and VARCHAR(n) column, read from the text of
// src/forge/sql/migrations.ts (D54). Statements are applied in the order the runner applies them:
// the order of the .enqueue() calls. CREATE TABLE, ADD COLUMN, MODIFY COLUMN and DROP TABLE are
// understood; anything else changes no width. Shared by the column-width test and the SQLite
// helper, which enforces the same widths.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS = join(__dirname, '..', '..', 'src', 'forge', 'sql', 'migrations.ts');

export type Widths = ReadonlyMap<string, ReadonlyMap<string, number>>;

/** `const NAME = <string literal>` → the SQL text, for template, single and double quotes. */
function constants(source: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /const (\w+)\s*=\s*(`[^`]*`|'[^']*'|"[^"]*")\s*;/g;
  for (const m of source.matchAll(re)) {
    const [, name, literal] = m;
    if (name && literal) out.set(name, literal.slice(1, -1));
  }
  return out;
}

const COLUMN = /^\s*(\w+)\s+(?:VAR)?CHAR\((\d+)\)/i;

function apply(widths: Map<string, Map<string, number>>, sql: string): void {
  const create = /^\s*CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*)\)\s*$/i.exec(sql);
  if (create) {
    const [, table = '', body = ''] = create;
    const columns = new Map<string, number>();
    for (const line of body.split('\n')) {
      const c = COLUMN.exec(line);
      if (c?.[1] && c[2]) columns.set(c[1], Number(c[2]));
    }
    if (!widths.has(table)) widths.set(table, columns);
    return;
  }
  const alter =
    /^\s*ALTER TABLE (\w+) (?:ADD COLUMN IF NOT EXISTS|MODIFY COLUMN) (\w+) (?:VAR)?CHAR\((\d+)\)/i.exec(
      sql,
    );
  if (alter) {
    const [, table = '', column = '', n = ''] = alter;
    const columns = widths.get(table);
    if (!columns) throw new Error(`ALTER on unknown table ${table}`);
    columns.set(column, Number(n));
    return;
  }
  const drop = /^\s*DROP TABLE IF EXISTS (\w+)\s*$/i.exec(sql);
  if (drop?.[1]) widths.delete(drop[1]);
}

/** Widths after every enqueued migration, in enqueue order. */
export function columnWidths(source = readFileSync(MIGRATIONS, 'utf8')): Widths {
  const sqlByName = constants(source);
  const widths = new Map<string, Map<string, number>>();
  const enqueued = [...source.matchAll(/\.enqueue\('([^']+)',\s*(\w+)\)/g)];
  if (enqueued.length === 0) throw new Error('No .enqueue() calls found in migrations.ts');
  for (const [, migration, constant] of enqueued) {
    const sql = constant ? sqlByName.get(constant) : undefined;
    if (sql === undefined)
      throw new Error(`Migration ${migration}: constant ${constant} not found`);
    apply(widths, sql);
  }
  return widths;
}

/** One column's width. Throws when the column has no CHAR or VARCHAR width, so a typo can't pass. */
export function widthOf(widths: Widths, table: string, column: string): number {
  const n = widths.get(table)?.get(column);
  if (n === undefined) throw new Error(`No CHAR/VARCHAR width for ${table}.${column}`);
  return n;
}
