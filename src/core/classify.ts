// How a request's classification changes (D14). The classification is sticky: the type at
// creation decides, except that a request can only become stricter on its own (unmapped to
// mapped re-classifies; mapped to unmapped by a type change keeps the gate; one sensitive type to
// another moves the check or blocks it, D82). Only an admin unmapping a type relaxes it.

export type ClassifyAction =
  | { kind: 'insert'; mapped: boolean }
  | { kind: 'map' }
  | { kind: 'unmap' }
  | { kind: 'keep_after_type_change' }
  /** D82: the request is on another sensitive type than its check, or is back on it. */
  | { kind: 'retype' }
  | { kind: 'none' };

export interface ClassifyInput {
  existing: { mapped: boolean; requestTypeId: string | null } | null;
  currentTypeId: string | null;
  currentMapped: boolean;
  /**
   * Audit finding 1: the request was sensitive when it was created (or, after a type change
   * whose original can't be read, is treated as if it was). A first classification is mapped
   * when either the type at creation or the current type is mapped: the stricter one wins.
   */
  creationMapped?: boolean;
  /** Types an admin just unmapped (mapping-change runs only). */
  removedTypeIds: readonly string[];
  /** The issue-updated event says the request type changed. */
  typeChanged: boolean;
  /**
   * D82: the current type isn't the one the check was made for (with no check, the one it was
   * classified by), or it is again and the check still carries the mark.
   */
  retyped?: boolean;
}

export function classifyAction(input: ClassifyInput): ClassifyAction {
  const { existing } = input;
  if (!existing)
    return { kind: 'insert', mapped: input.currentMapped || input.creationMapped === true };
  if (!existing.mapped && input.currentMapped) return { kind: 'map' };
  if (existing.mapped && !input.currentMapped) {
    if (existing.requestTypeId && input.removedTypeIds.includes(existing.requestTypeId)) {
      return { kind: 'unmap' };
    }
    if (input.typeChanged) return { kind: 'keep_after_type_change' };
  }
  if (existing.mapped && input.currentMapped && input.retyped) return { kind: 'retype' };
  return { kind: 'none' };
}

/** Whether the classification is mapped after the action. */
export function mappedAfter(input: ClassifyInput, action: ClassifyAction): boolean {
  switch (action.kind) {
    case 'insert':
      return action.mapped;
    case 'map':
    case 'retype':
      return true;
    case 'unmap':
      return false;
    case 'keep_after_type_change':
      return true;
    case 'none':
      return input.existing?.mapped ?? false;
  }
}

// ---------- the request type at creation (audit finding 1) ----------

/**
 * What is known about the request type a request was created with:
 * - known: read from the issue-created event, or from the first request-type change in the
 *   history (null when it had none);
 * - unchanged: the complete history has no request-type change, so the current type is it;
 * - unknown: the type changed, but the original value can't be read, or the history is longer
 *   than the pages read and shows no change (audit B, F13).
 */
export type CreationType =
  { kind: 'known'; typeId: string | null } | { kind: 'unchanged' } | { kind: 'unknown' };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function idText(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/**
 * The request type in an issue-created event. The event carries custom fields in Get issue's
 * format when `customFieldsStatus` is INCLUDED (Jira events reference), the same shape the
 * backfill's search reads (`<field>.requestType.id`). Undefined when the event can't say:
 * custom fields omitted, or the field id isn't known yet.
 */
export function typeFromCreatedEvent(
  event: unknown,
  typeFieldId: string | null,
): string | null | undefined {
  const e = record(event);
  if (!e || !typeFieldId || e.customFieldsStatus !== 'INCLUDED') return undefined;
  const fields = record(e.customFields);
  if (!fields || !(typeFieldId in fields)) return undefined;
  const value = record(fields[typeFieldId]);
  if (!value) return null;
  return idText(record(value.requestType)?.id);
}

interface HistoryItem {
  field?: unknown;
  fieldId?: unknown;
  from?: unknown;
}

function isTypeItem(item: HistoryItem, typeFieldId: string | null): boolean {
  if (typeFieldId && item.fieldId === typeFieldId) return true;
  return typeof item.field === 'string' && /request type/i.test(item.field);
}

/**
 * The request type at creation from the issue's history (oldest first). The first request-type
 * change's "from" is the original type when it is a request type id (digits); any other value
 * can't be trusted, so the result is unknown. No change in the pages read means unchanged.
 */
export function creationTypeFromHistory(
  histories: readonly { created?: unknown; items?: unknown }[],
  typeFieldId: string | null,
  /**
   * Audit B, F13: the history read covers every change. When it doesn't, a type change may sit
   * past the pages read, so "no change seen" means unknown (fail-closed for trigger, sweep and
   * manual), as D27 treats the reporter.
   */
  complete = true,
): CreationType {
  const ordered = [...histories].sort((a, b) => {
    const ta = typeof a.created === 'string' ? Date.parse(a.created) : Number.NaN;
    const tb = typeof b.created === 'string' ? Date.parse(b.created) : Number.NaN;
    return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0);
  });
  for (const history of ordered) {
    const items = Array.isArray(history.items) ? (history.items as HistoryItem[]) : [];
    const change = items.find((item) => isTypeItem(item, typeFieldId));
    if (!change) continue;
    if (change.from === null || change.from === undefined || change.from === '') {
      return { kind: 'known', typeId: null };
    }
    const from = idText(change.from);
    return from && /^\d+$/.test(from) ? { kind: 'known', typeId: from } : { kind: 'unknown' };
  }
  return complete ? { kind: 'unchanged' } : { kind: 'unknown' };
}
