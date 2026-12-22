// Opaque people references in the ledger (D39). From migration v004 the ledger's actor column
// holds "ref:<uuid>" instead of an account id; the people_refs table maps the ref to the account
// and can be erased, after which the ledger still verifies but no longer names the person.
// Rows written before v004 keep the raw account id (a known limitation).

export const REF_PREFIX = 'ref:';

const REF_PATTERN = /^ref:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function actorFromRef(ref: string): string {
  return `${REF_PREFIX}${ref}`;
}

/** The ref in a stored actor value, or null when the value is a raw account id (or empty). */
export function refFromActor(actor: string | null): string | null {
  if (!actor || !REF_PATTERN.test(actor)) return null;
  return actor.slice(REF_PREFIX.length);
}

export type ResolvedActor =
  { kind: 'app' } | { kind: 'person'; accountId: string } | { kind: 'erased' };

/**
 * What the ledger shows in "By". A ref with no account behind it (erased, or never resolvable)
 * shows as erased; a raw id from before v004 is shown as it is.
 */
export function resolveActor(
  actor: string | null,
  accounts: ReadonlyMap<string, string | null>,
): ResolvedActor {
  if (!actor) return { kind: 'app' };
  const ref = refFromActor(actor);
  if (ref === null) return { kind: 'person', accountId: actor };
  const accountId = accounts.get(ref) ?? null;
  return accountId ? { kind: 'person', accountId } : { kind: 'erased' };
}
