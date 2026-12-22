import { describe, expect, it } from 'vitest';
import {
  countedTypes,
  describeMissing,
  freshRootKeys,
  proofSentence,
  proofStatus,
} from '../../src/core/proof';
import { tierWithArticle, type Tier } from '../../src/core/types';

describe('proofStatus (D15)', () => {
  it('Low needs one factor', () => {
    expect(proofStatus('low', []).met).toBe(false);
    expect(proofStatus('low', ['owner_check']).met).toBe(true);
  });

  it('Elevated needs two distinct factors; two owner checks are still one', () => {
    expect(proofStatus('elevated', ['owner_check']).met).toBe(false);
    expect(proofStatus('elevated', ['owner_check', 'owner_check']).met).toBe(false);
    expect(proofStatus('elevated', ['owner_check', 'owner_check']).have).toEqual(['owner_check']);
    expect(proofStatus('elevated', ['owner_check', 'callback']).met).toBe(true);
  });

  it('High needs two factors, one strong', () => {
    expect(proofStatus('high', ['callback', 'in_person']).met).toBe(false);
    expect(proofStatus('high', ['callback', 'in_person']).missing[0]).toContain('strong');
    expect(proofStatus('high', ['owner_check', 'callback']).met).toBe(true);
  });

  it('Critical needs an owner check or manager approval plus one more', () => {
    expect(proofStatus('critical', ['owner_check']).met).toBe(false);
    expect(proofStatus('critical', ['callback', 'teammate_vouch']).met).toBe(false);
    expect(proofStatus('critical', ['manager_approval', 'callback']).met).toBe(true);
    expect(proofStatus('critical', ['owner_check', 'manager_approval']).met).toBe(true);
  });

  it('lists what is missing in plain words', () => {
    expect(proofStatus('critical', []).missing).toEqual([
      'an owner check or manager approval',
      '1 more factor',
    ]);
    expect(proofStatus('elevated', []).missing).toEqual(['2 more factors']);
    expect(proofStatus('high', []).missing).toEqual([
      'a strong factor (owner check or manager approval)',
      '1 more factor',
    ]);
  });
});

describe('describeMissing', () => {
  it('says other factors are not yet available only when the tier is out of reach', () => {
    // Only the owner check exists: Elevated and above can't be met.
    expect(describeMissing('elevated', ['owner_check'], [], ['owner_check'])).toContain(
      'not yet available',
    );
    expect(describeMissing('elevated', [], [], ['owner_check'])).toContain('not yet available');
  });

  it('drops the note now that manager approval can be collected (step 4)', () => {
    for (const tier of ['elevated', 'high', 'critical'] as const) {
      expect(describeMissing(tier, ['owner_check'])).not.toContain('not yet available');
      expect(describeMissing(tier, [])).not.toContain('not yet available');
    }
  });

  it('does not add the note for Low, which an owner check can satisfy', () => {
    const text = describeMissing('low', []);
    expect(text).toContain('one factor');
    expect(text).not.toContain('not yet available');
  });

  it('names the tier and the factors already passed', () => {
    const text = describeMissing('high', ['owner_check']);
    expect(text).toContain('a High-tier');
    expect(text).toContain('passed: owner check');
  });
});

describe('tier names take the right article (1.1.1)', () => {
  it('says "an Elevated" and "a" for the others', () => {
    expect(tierWithArticle('low')).toBe('a Low');
    expect(tierWithArticle('elevated')).toBe('an Elevated');
    expect(tierWithArticle('high')).toBe('a High');
    expect(tierWithArticle('critical')).toBe('a Critical');
  });

  it('describeMissing uses it', () => {
    expect(describeMissing('elevated', [])).toMatch(/^an Elevated-tier request needs/);
    expect(describeMissing('critical', [])).toMatch(/^a Critical-tier request needs/);
    expect(describeMissing('elevated', [])).not.toContain('a Elevated');
  });
});

describe('proofSentence (1.1.1): a check that can no longer pass says so', () => {
  const base = { tier: 'elevated' as const, passedTypes: ['owner_check'], hasDeniedFactor: false };

  it('denied: names the likely impersonation and that it can only be cancelled', () => {
    const r = proofSentence({ ...base, status: 'denied' });
    expect(r.final).toBe(true);
    expect(r.text).toBe(
      "Can't be verified: the account owner said they didn't ask for this. Treat the caller as a possible impersonator. The request can only be cancelled.",
    );
  });

  it('a denied factor on a row still open reads as denied (finding 3)', () => {
    const r = proofSentence({ ...base, status: 'open', hasDeniedFactor: true });
    expect(r.final).toBe(true);
    expect(r.text).toContain('possible impersonator');
  });

  it('locked: can only be cancelled, after withdrawing', () => {
    const r = proofSentence({ ...base, status: 'locked' });
    expect(r.final).toBe(true);
    expect(r.text).toContain('locked after repeated wrong codes');
    expect(r.text).toContain('can only be cancelled; withdraw the check with a reason first');
  });

  it('withdrawn: can only be cancelled, even with a denied factor', () => {
    for (const hasDeniedFactor of [false, true]) {
      const r = proofSentence({ ...base, status: 'withdrawn', hasDeniedFactor });
      expect(r.final).toBe(true);
      expect(r.text).toBe(
        "Can't be verified: the check was withdrawn. The request can only be cancelled.",
      );
    }
  });

  it('none of the final texts lists missing factors', () => {
    for (const status of ['denied', 'locked', 'withdrawn'] as const) {
      const r = proofSentence({ ...base, status, passedTypes: [] });
      expect(r.text).not.toMatch(/needs|missing|owner check/);
    }
  });

  it('open and verified are unchanged', () => {
    expect(proofSentence({ ...base, status: 'open' })).toEqual({
      final: false,
      text: `Not verified: ${describeMissing('elevated', ['owner_check'])}`,
    });
    expect(proofSentence({ ...base, status: 'verified', tier: 'low' })).toEqual({
      final: false,
      text: 'Proof is complete.',
    });
  });
});

describe('at most one factor resting on a fresh directory value counts (D48)', () => {
  const BOTH = ['manager_recently_changed', 'number_recently_set'];

  it('reads the fresh roots from signals that scored points, nothing else', () => {
    expect(
      freshRootKeys([
        { key: 'manager_recently_changed', points: 30 },
        { key: 'number_recently_set', points: 0 },
        { key: 'provenance', points: 30 },
      ]),
    ).toEqual(['manager_recently_changed']);
    expect(freshRootKeys([])).toEqual([]);
  });

  it('keeps the first rooted factor (manager approval, the strong one) and discounts the rest', () => {
    expect(countedTypes(['callback', 'manager_approval', 'owner_check'], BOTH)).toEqual({
      counted: ['manager_approval', 'owner_check'],
      discounted: ['callback'],
    });
    expect(countedTypes(['callback', 'owner_check'], BOTH)).toEqual({
      counted: ['callback', 'owner_check'],
      discounted: [],
    });
  });

  it('a factor whose value is not fresh always counts', () => {
    expect(countedTypes(['callback', 'manager_approval'], ['manager_recently_changed'])).toEqual({
      counted: ['callback', 'manager_approval'],
      discounted: [],
    });
    expect(countedTypes(['callback', 'manager_approval'])).toMatchObject({ discounted: [] });
  });

  it('the F9 attack: a fresh manager and a fresh number never make Critical-tier proof', () => {
    // One CSV import pointed the manager and the number at accomplices.
    for (const tier of ['elevated', 'high', 'critical'] as Tier[]) {
      expect(proofStatus(tier, ['manager_approval', 'callback'], BOTH).met).toBe(false);
    }
    // The owner check still makes it, because it rests on nothing in the directory.
    expect(proofStatus('critical', ['manager_approval', 'callback', 'owner_check'], BOTH).met).toBe(
      true,
    );
    // Without the fresh values the same factors are enough, as before.
    expect(proofStatus('critical', ['manager_approval', 'callback']).met).toBe(true);
  });

  it('says which factor does not count, and why', () => {
    const text = describeMissing('elevated', ['manager_approval', 'callback'], BOTH);
    expect(text).toContain("The callback on file doesn't count");
    expect(text).toContain('changed in the last 14 days');
    expect(proofStatus('elevated', ['manager_approval', 'callback'], BOTH).discounted).toEqual([
      'callback',
    ]);
  });

  it('the panel sentence applies the same rule', () => {
    expect(
      proofSentence({
        status: 'open',
        tier: 'elevated',
        passedTypes: ['manager_approval', 'callback'],
        hasDeniedFactor: false,
        freshKeys: BOTH,
      }).text,
    ).toMatch(/^Not verified/);
  });
});
