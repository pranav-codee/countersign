// Phase 3 (D58): which request a tool acts on, and what a tool may return. The redaction tests
// are mutation-checked: a view that copied the masked number, an account id, an email or a
// phone number through fails them.
import { describe, expect, it } from 'vitest';
import {
  nextStepText,
  resolveIssueKey,
  scrubDeep,
  scrubForTool,
  toolRefusal,
  toolRisk,
  toolStatusForCheck,
  toolStatusForState,
  type ToolCheckFacts,
} from '../../src/core/agentTools';

const ACCOUNT = '712020:5fb4febc-facf-d600-76a1-c699a1b2c3d4';
const LEGACY = '5b10ac8d82e05b22cc7d4ef5';
const EMAIL = 'olivia.owner@example.com';
const PHONE = '+1 202 555 0178';

function facts(over: Partial<ToolCheckFacts> = {}): ToolCheckFacts {
  return {
    status: 'open',
    tier: 'high',
    score: 64,
    demo: false,
    proofMet: false,
    proofBlock: null,
    proofHours: 72,
    proofRequired: 'Two factors, at least one of them strong',
    proofMissing: ['a strong factor'],
    proofSentence: 'Needs two factors.',
    passedTypes: [],
    waitingTypes: [],
    startAllowed: true,
    codeAllowed: false,
    requestDone: false,
    deniedBy: null,
    lockdown: false,
    overridden: false,
    ...over,
  };
}

describe('resolveIssueKey', () => {
  it('prefers a valid key from the action context', () => {
    expect(resolveIssueKey('ITH-52', 'OPS-1')).toBe('ITH-52');
  });

  it('falls back to a valid input when the context has none', () => {
    expect(resolveIssueKey(undefined, 'ITH-52')).toBe('ITH-52');
    expect(resolveIssueKey(42, 'IT_OPS-7')).toBe('IT_OPS-7');
  });

  it('ignores an invalid context key and uses a valid input', () => {
    expect(resolveIssueKey('not a key', 'ITH-9')).toBe('ITH-9');
  });

  it.each([
    'ith-52',
    'ITH 52',
    ' ITH-52',
    'ITH-52 ',
    'ITH-52; drop table',
    'ITH-',
    '-52',
    'I-52',
    'ITH-52\nOPS-1',
    `ITH-${'9'.repeat(70)}`,
    '',
  ])('rejects %j', (bad) => {
    expect(resolveIssueKey(undefined, bad)).toBeNull();
  });

  it('rejects non-strings', () => {
    expect(resolveIssueKey(null, { key: 'ITH-1' })).toBeNull();
    expect(resolveIssueKey(undefined, 52)).toBeNull();
  });
});

describe('scrubForTool', () => {
  it('removes emails, account ids, phone numbers and masked numbers', () => {
    const out = scrubForTool(
      `Call ${PHONE} or ${EMAIL}; ids ${ACCOUNT} ${LEGACY}; on file •••• 78; also 2025550178`,
    );
    expect(out).not.toContain('555');
    expect(out).not.toContain(EMAIL);
    expect(out).not.toContain(ACCOUNT);
    expect(out).not.toContain(LEGACY);
    expect(out).not.toContain('•');
    expect(out).not.toContain('2025550178');
  });

  it('keeps ordinary text, scores and issue keys', () => {
    const text = 'ITH-52 scored 64 (High). Created outside working hours (08:00 to 18:00).';
    expect(scrubForTool(text)).toBe(text);
  });

  it('scrubs nested values but keeps keys and numbers', () => {
    expect(scrubDeep({ a: [EMAIL, { b: PHONE }], score: 64 })).toEqual({
      a: ['[email]', { b: '[number]' }],
      score: 64,
    });
  });
});

describe('toolStatusForCheck', () => {
  it('reports an open check and the next step', () => {
    const s = toolStatusForCheck('ITH-52', 'enforce', facts());
    expect(s).toMatchObject({
      ok: true,
      issueKey: 'ITH-52',
      state: 'check',
      sensitive: true,
      resolveBlocked: true,
      check: { status: 'open', tier: 'High', score: 64, verified: false },
    });
    expect(s.nextStep).toContain('start-check');
    expect(s.rules).toContain('No Countersign tool enters a code');
  });

  it('is verified only when the check is verified and its proof is met', () => {
    expect(
      toolStatusForCheck('ITH-1', 'enforce', facts({ status: 'verified', proofMet: true })),
    ).toMatchObject({ resolveBlocked: false, check: { verified: true } });
    const risen = toolStatusForCheck('ITH-1', 'enforce', facts({ status: 'verified' }));
    expect(risen.resolveBlocked).toBe(true);
    expect(risen.check?.verified).toBe(false);
  });

  it('labels passed factors and drops unknown types', () => {
    const s = toolStatusForCheck(
      'ITH-1',
      'monitor',
      facts({ passedTypes: ['owner_check', 'agent_report', 'owner_check'] }),
    );
    expect(s.check?.passed).toEqual(['owner check']);
    expect(s.rules).toContain('Monitor mode');
  });

  it('never carries people or numbers, even if they reach the facts (M)', () => {
    const s = toolStatusForCheck(
      'ITH-1',
      'enforce',
      facts({
        proofSentence: `Ask ${EMAIL} at ${PHONE} (${ACCOUNT}); on file •••• 78`,
        proofMissing: [`manager ${LEGACY}`],
        status: 'verified',
      }),
    );
    const json = JSON.stringify(s);
    for (const secret of [EMAIL, '555', ACCOUNT, LEGACY, '•']) {
      expect(json).not.toContain(secret);
    }
  });

  it('mentions a lockdown when one is on', () => {
    expect(toolStatusForCheck('ITH-1', 'enforce', facts({ lockdown: true })).rules).toContain(
      'lockdown',
    );
  });
});

describe('nextStepText', () => {
  it('covers each state', () => {
    expect(nextStepText(facts({ status: 'denied' }))).toContain('impersonation');
    expect(nextStepText(facts({ status: 'locked' }))).toContain('withdraw');
    expect(nextStepText(facts({ status: 'withdrawn' }))).toContain('cancelled');
    expect(nextStepText(facts({ codeAllowed: true }))).toContain('No tool can enter it');
    expect(nextStepText(facts({ waitingTypes: ['manager_approval'] }))).toContain(
      'manager approval',
    );
    expect(nextStepText(facts({ startAllowed: false }))).toBe('Needs two factors.');
    expect(nextStepText(facts({ requestDone: true }))).toContain('finished');
  });
  it('the owner check goes to the account owner, never to the caller (item 2)', () => {
    const start = nextStepText(facts({ startAllowed: true }));
    expect(start).toContain("goes to the account owner's help center, never to the caller");
    expect(start).toContain('a genuine caller is the owner and reads you the code');
    const code = nextStepText(facts({ codeAllowed: true }));
    expect(code).toContain('A genuine caller is the owner');
    for (const t of [start, code]) expect(t).not.toMatch(/ask the caller to open/i);
  });
});

describe('toolStatusForState', () => {
  it('treats assessing as unverified and blocked', () => {
    expect(toolStatusForState('ITH-1', 'enforce', 'assessing')).toMatchObject({
      sensitive: true,
      resolveBlocked: true,
      check: null,
    });
  });

  it('says a request that is not sensitive needs nothing', () => {
    expect(toolStatusForState('ITH-1', 'enforce', 'not_sensitive')).toMatchObject({
      sensitive: false,
      resolveBlocked: null,
    });
  });
});

describe('toolRisk', () => {
  it('lists signals by points, scrubbed (M)', () => {
    const r = toolRisk('ITH-1', 'critical', 86, [
      { key: 'channel', points: 10, available: true, reason: 'Arrived by email' },
      { key: 'cues', points: 15, available: true, reason: `Quoted: "call me on ${PHONE}"` },
      { key: 'campaign', points: 0, available: false, reason: 'Not yet available' },
    ]);
    expect(r.signals.map((s) => s.key)).toEqual(['cues', 'channel', 'campaign']);
    expect(r.tier).toBe('Critical');
    expect(JSON.stringify(r)).not.toContain('555');
    expect(r.note).toContain('untrusted');
  });
});

describe('toolRefusal', () => {
  it('scrubs its message', () => {
    expect(toolRefusal(`No access for ${EMAIL}`)).toEqual({
      ok: false,
      message: 'No access for [email]',
    });
  });
});

describe('a proof that no longer completes the request (D81, D82)', () => {
  it.each(['reporter', 'type', 'expired', 'unknown'] as const)(
    '%s: not verified, blocked, and the next step says what to do',
    (proofBlock) => {
      const s = toolStatusForCheck(
        'ITH-1',
        'enforce',
        facts({ status: 'verified', proofMet: true, proofBlock }),
      );
      expect(s.check?.verified).toBe(false);
      expect(s.resolveBlocked).toBe(true);
      expect(s.nextStep).not.toContain('can be completed');
    },
  );
});

describe('an override in what a tool says (D87)', () => {
  it('a completed one reads as never verified', () => {
    const done = facts({ overridden: true, requestDone: true });
    expect(nextStepText(done)).toMatch(/override/i);
    expect(nextStepText(done)).toMatch(/never verified/i);
    expect(toolStatusForCheck('ITH-1', 'enforce', done)).toMatchObject({
      check: { verified: false },
    });
  });

  it('reopened, it still needs the usual proof', () => {
    const open = nextStepText(facts({ overridden: true }));
    expect(open).toMatch(/never verified/i);
    expect(open).toContain(nextStepText(facts()));
  });

  it('a denial and a verified check keep their own words', () => {
    for (const status of ['denied', 'locked', 'verified'] as const) {
      const over = { status, proofMet: status === 'verified' };
      expect(nextStepText(facts({ ...over, overridden: true }))).toBe(nextStepText(facts(over)));
    }
  });
});
