// Reading a Reporter change from an issue-updated changelog, and the deterministic ledger key for
// it (D29 as amended in 1.1.1). No Forge imports.
import { createHash } from 'crypto';
import { asId, pick } from './util';

export interface ReporterChange {
  /** The new reporter's account id, when the changelog carries it. */
  to: string | null;
}

function same(a: unknown, b: unknown): boolean {
  return (a ?? null) === (b ?? null);
}

/** An own string property only: "toString" would otherwise find Object.prototype.toString. */
function ownText(item: unknown, key: string): string | null {
  if (typeof item !== 'object' || item === null || !Object.hasOwn(item, key)) return null;
  const v = (item as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : null;
}

/**
 * The first Reporter item that actually changes the value, or null. Jira and JSM can write
 * extra changelogs after one reporter edit; an item whose old and new values are equal is not
 * a change and is ignored.
 */
export function reporterChangeFrom(items: unknown): ReporterChange | null {
  if (!Array.isArray(items)) return null;
  for (const item of items) {
    const field = String(pick(item, 'field') ?? '');
    const fieldId = String(pick(item, 'fieldId') ?? '');
    if (field !== 'reporter' && fieldId !== 'reporter') continue;
    const from = asId(pick(item, 'from')) ?? asId(pick(item, 'tmpFromAccountId'));
    const to = asId(pick(item, 'to')) ?? asId(pick(item, 'tmpToAccountId'));
    const unchanged =
      same(from, to) && same(ownText(item, 'fromString'), ownText(item, 'toString'));
    if (unchanged) continue;
    return { to };
  }
  return null;
}

/**
 * The part of a ledger event id that names one reporter value: a short hash of the account id,
 * so the id stays short and holds no raw account id. Without the account id, the changelog id
 * is used, which still makes a redelivery of the same changelog a no-op.
 */
export function reporterKey(to: string | null, changelogId: string | null): string {
  if (to) return createHash('sha256').update(to, 'utf8').digest('hex').slice(0, 16);
  return `changelog-${changelogId ?? 'unknown'}`;
}
