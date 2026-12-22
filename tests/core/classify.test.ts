import { describe, expect, it } from 'vitest';
import {
  classifyAction,
  creationTypeFromHistory,
  mappedAfter,
  typeFromCreatedEvent,
  type ClassifyInput,
} from '../../src/core/classify';

const input = (overrides: Partial<ClassifyInput>): ClassifyInput => ({
  existing: null,
  currentTypeId: '320',
  currentMapped: false,
  removedTypeIds: [],
  typeChanged: false,
  ...overrides,
});

describe('classifyAction (D14)', () => {
  it('writes a first classification from the current type', () => {
    expect(classifyAction(input({ currentMapped: true }))).toEqual({
      kind: 'insert',
      mapped: true,
    });
    expect(classifyAction(input({}))).toEqual({ kind: 'insert', mapped: false });
  });

  it('re-classifies unmapped to mapped (type changed, or the admin mapped the type)', () => {
    const i = input({ existing: { mapped: false, requestTypeId: '320' }, currentMapped: true });
    expect(classifyAction(i)).toEqual({ kind: 'map' });
    expect(mappedAfter(i, { kind: 'map' })).toBe(true);
  });

  it('keeps the gate when an agent changes a mapped type to an unmapped one', () => {
    const i = input({
      existing: { mapped: true, requestTypeId: '330' },
      currentMapped: false,
      typeChanged: true,
    });
    const action = classifyAction(i);
    expect(action).toEqual({ kind: 'keep_after_type_change' });
    expect(mappedAfter(i, action)).toBe(true);
  });

  it('unmaps only when an admin removed the stored type', () => {
    const i = input({
      existing: { mapped: true, requestTypeId: '330' },
      currentMapped: false,
      removedTypeIds: ['330'],
    });
    expect(classifyAction(i)).toEqual({ kind: 'unmap' });
    expect(mappedAfter(i, { kind: 'unmap' })).toBe(false);
  });

  it('ignores removal of a type the request was not classified under', () => {
    const i = input({
      existing: { mapped: true, requestTypeId: '330' },
      currentMapped: false,
      removedTypeIds: ['999'],
    });
    expect(classifyAction(i)).toEqual({ kind: 'none' });
    expect(mappedAfter(i, { kind: 'none' })).toBe(true);
  });

  it('a sensitive request on another sensitive type is retyped and stays gated (D82)', () => {
    const i = input({
      existing: { mapped: true, requestTypeId: '330' },
      currentMapped: true,
      retyped: true,
    });
    expect(classifyAction(i)).toEqual({ kind: 'retype' });
    expect(mappedAfter(i, { kind: 'retype' })).toBe(true);
    // To a type that isn't sensitive, the gate still applies (D14).
    expect(classifyAction({ ...i, currentMapped: false, typeChanged: true })).toEqual({
      kind: 'keep_after_type_change',
    });
  });

  it('does nothing when nothing changed', () => {
    expect(
      classifyAction(
        input({ existing: { mapped: true, requestTypeId: '330' }, currentMapped: true }),
      ),
    ).toEqual({ kind: 'none' });
  });
});

describe('the type at creation (audit finding 1)', () => {
  it('a first classification is mapped when the type at creation was, whatever it is now', () => {
    expect(classifyAction(input({ creationMapped: true }))).toEqual({
      kind: 'insert',
      mapped: true,
    });
    expect(classifyAction(input({ creationMapped: false }))).toEqual({
      kind: 'insert',
      mapped: false,
    });
  });

  it('only affects a first classification', () => {
    const existing = { mapped: false, requestTypeId: '320' };
    expect(classifyAction(input({ existing, creationMapped: true }))).toEqual({ kind: 'none' });
  });

  const event = (value: unknown, status = 'INCLUDED') => ({
    eventType: 'avi:jira:created:issue',
    customFieldsStatus: status,
    customFields: { customfield_10010: value },
  });

  it('reads the request type from the created event', () => {
    expect(typeFromCreatedEvent(event({ requestType: { id: '10' } }), 'customfield_10010')).toBe(
      '10',
    );
    expect(typeFromCreatedEvent(event({ requestType: { id: 10 } }), 'customfield_10010')).toBe(
      '10',
    );
    expect(typeFromCreatedEvent(event(null), 'customfield_10010')).toBeNull();
  });

  it("says nothing when the event can't: fields omitted, no field id, or not in the event", () => {
    expect(
      typeFromCreatedEvent(event({ requestType: { id: '10' } }, 'EXCLUDED'), 'customfield_10010'),
    ).toBeUndefined();
    expect(typeFromCreatedEvent(event({ requestType: { id: '10' } }), null)).toBeUndefined();
    expect(
      typeFromCreatedEvent(event({ requestType: { id: '10' } }), 'customfield_99999'),
    ).toBeUndefined();
    expect(typeFromCreatedEvent(null, 'customfield_10010')).toBeUndefined();
  });

  const change = (created: string, from: unknown, field = 'Customer Request Type') => ({
    created,
    items: [{ field, fieldId: 'customfield_10010', from }],
  });

  it('the first request-type change in the history holds the original type', () => {
    const histories = [
      change('2026-12-08T11:00:00.000+0000', '30'),
      change('2026-12-08T10:00:00.000+0000', '10'),
    ];
    expect(creationTypeFromHistory(histories, 'customfield_10010')).toEqual({
      kind: 'known',
      typeId: '10',
    });
  });

  it('matches by field name when the field id is not known', () => {
    const histories = [
      {
        created: '2026-12-08T10:00:00.000+0000',
        items: [{ field: 'Customer Request Type', from: '10' }],
      },
    ];
    expect(creationTypeFromHistory(histories, null)).toEqual({ kind: 'known', typeId: '10' });
  });

  it('no change means unchanged; an empty "from" means it had no type', () => {
    expect(
      creationTypeFromHistory([{ items: [{ field: 'summary', from: 'x' }] }], 'customfield_10010'),
    ).toEqual({ kind: 'unchanged' });
    expect(
      creationTypeFromHistory([change('2026-12-08T10:00:00.000+0000', null)], 'customfield_10010'),
    ).toEqual({ kind: 'known', typeId: null });
  });

  it('a history longer than the pages read, with no change in them, is unknown (audit B, F13)', () => {
    const quiet = [{ items: [{ field: 'summary', from: 'x' }] }];
    expect(creationTypeFromHistory(quiet, 'customfield_10010', false)).toEqual({ kind: 'unknown' });
    expect(creationTypeFromHistory(quiet, 'customfield_10010', true)).toEqual({
      kind: 'unchanged',
    });
    // A change seen in the pages read still decides, complete or not.
    expect(
      creationTypeFromHistory(
        [change('2026-12-08T10:00:00.000+0000', '10')],
        'customfield_10010',
        false,
      ),
    ).toEqual({ kind: 'known', typeId: '10' });
  });

  it('a "from" that is not a request type id is unknown, never trusted', () => {
    expect(
      creationTypeFromHistory(
        [change('2026-12-08T10:00:00.000+0000', 'Password reset')],
        'customfield_10010',
      ),
    ).toEqual({ kind: 'unknown' });
    expect(
      creationTypeFromHistory(
        [change('2026-12-08T10:00:00.000+0000', 'sd/10')],
        'customfield_10010',
      ),
    ).toEqual({ kind: 'unknown' });
  });
});
