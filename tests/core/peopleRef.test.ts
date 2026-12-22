// D39: the ledger stores "ref:<uuid>"; the panel shows the person, or "erased".
import { describe, expect, it } from 'vitest';
import { actorFromRef, refFromActor, resolveActor } from '../../src/core/peopleRef';

const REF = '0b6a3c1e-2f4d-4a5b-8c7d-9e0f1a2b3c4d';

describe('refFromActor', () => {
  it('reads a ref back from the stored value', () => {
    expect(refFromActor(actorFromRef(REF))).toBe(REF);
  });

  it('treats an account id from before v004, or nothing, as no ref', () => {
    expect(refFromActor('5b10ac8d82e05b22cc7d4ef5')).toBeNull();
    expect(refFromActor('557058:0b6a3c1e-2f4d-4a5b-8c7d-9e0f1a2b3c4d')).toBeNull();
    expect(refFromActor('ref:not-a-uuid')).toBeNull();
    expect(refFromActor(null)).toBeNull();
  });
});

describe('resolveActor', () => {
  const accounts = new Map<string, string | null>([[REF, 'agent-1']]);

  it('names the person a ref stands for', () => {
    expect(resolveActor(actorFromRef(REF), accounts)).toEqual({
      kind: 'person',
      accountId: 'agent-1',
    });
  });

  it('shows an erased ref, or one with no row, as erased', () => {
    const erased = new Map<string, string | null>([[REF, null]]);
    expect(resolveActor(actorFromRef(REF), erased)).toEqual({ kind: 'erased' });
    expect(resolveActor(actorFromRef(REF), new Map())).toEqual({ kind: 'erased' });
  });

  it('shows a raw id from before v004 as it is, and no actor as Countersign', () => {
    expect(resolveActor('5b10ac8d82e05b22cc7d4ef5', accounts)).toEqual({
      kind: 'person',
      accountId: '5b10ac8d82e05b22cc7d4ef5',
    });
    expect(resolveActor(null, accounts)).toEqual({ kind: 'app' });
  });
});
