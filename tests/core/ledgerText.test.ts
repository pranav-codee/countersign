import { describe, expect, it } from 'vitest';
import {
  ledgerPointer,
  ledgerSummary,
  sealText,
  transitionText,
  verifyChainText,
  type VerifiedChain,
} from '../../src/core/ledgerText';

describe('ledgerPointer (1.1.1)', () => {
  it('points a confirmation request to the request it confirms', () => {
    expect(ledgerPointer({ kind: 'confirmation_request', forIssueKey: 'ITH-22' })).toEqual({
      issueKey: 'ITH-22',
    });
  });

  it('still points somewhere when the parent key is unknown', () => {
    expect(ledgerPointer({ kind: 'confirmation_request', forIssueKey: null })).toEqual({
      issueKey: null,
    });
  });

  it('is null where the panel shows its own ledger', () => {
    expect(ledgerPointer({ kind: 'check' })).toBeNull();
    expect(ledgerPointer({ kind: 'assessing' })).toBeNull();
  });
});

describe('ledgerSummary', () => {
  it('labels a confirmation request pointed back at the owner', () => {
    expect(
      ledgerSummary('confirmation.restored', { factorId: 'f1', confirmationIssueKey: 'ITH-23' }),
    ).toBe('Confirmation request pointed back at the owner: request ITH-23');
  });
});

describe('gate.bypassed (D43)', () => {
  it('says what was reached and what state the check was in', () => {
    expect(
      ledgerSummary('gate.bypassed', {
        issueKey: 'ITH-1',
        checkStatus: 'open',
        statusId: '5',
        statusName: 'Resolved',
        mode: 'enforce',
      }),
    ).toBe('Completed without passing Countersign: check was open, reached Resolved, mode enforce');
  });
});

describe('transitionText (1.1.3)', () => {
  it('shows the status names when the entry stored them', () => {
    expect(
      transitionText({
        transition: '10004->5',
        fromStatus: 'Waiting for support',
        toStatus: 'Resolved',
      }),
    ).toBe('Waiting for support -> Resolved');
  });

  it('falls back to the ids an older entry has', () => {
    expect(transitionText({ transition: '10004->5' })).toBe('10004 -> 5');
  });

  it('reads the create transition, which has no "from" status', () => {
    expect(transitionText({ transition: 'create->1', toStatus: 'Open' })).toBe('Create -> Open');
  });

  it('mixes a found name with an id when one lookup failed', () => {
    expect(transitionText({ transition: '10004->5', toStatus: 'Resolved' })).toBe(
      '10004 -> Resolved',
    );
  });

  it('is null for entries without a transition', () => {
    expect(transitionText({ reason: 'x' })).toBeNull();
  });

  it('is what the ledger summary shows, with the ids kept out of it', () => {
    expect(
      ledgerSummary('gate.blocked', {
        gate: 'verified',
        reason: 'check_open',
        transition: '10004->5',
        fromStatus: 'Waiting for support',
        toStatus: 'Resolved',
      }),
    ).toBe(
      'Transition blocked: gate verified, reason check_open, transition Waiting for support -> Resolved',
    );
  });
});

describe('step 4 labels', () => {
  it('names the approval, mark and directory entries', () => {
    expect(ledgerSummary('manager_approval.sent', {})).toMatch(/^Manager approval sent/);
    expect(ledgerSummary('manager.rejected', {})).toMatch(/^Manager rejected the request/);
    expect(ledgerSummary('check.cant_sign_in', {})).toMatch(/^Marked: the caller can't sign in/);
    expect(ledgerSummary('directory.manager_changed', {})).toMatch(/^Manager on file changed/);
    expect(ledgerSummary('directory.baseline', {})).toMatch(/baseline/);
  });

  it("names an approval's expiry and void as an approval, not an owner check", () => {
    expect(ledgerSummary('factor.expired', { type: 'manager_approval' })).toMatch(
      /^Manager approval expired/,
    );
    expect(ledgerSummary('factor.voided', { type: 'manager_approval' })).toMatch(
      /^Manager approval voided/,
    );
    expect(ledgerSummary('factor.expired', { factorId: 'f1' })).not.toMatch(/^Manager/);
  });
});

describe('what Verify and Check a seal claim (D85)', () => {
  const chain = (over: Partial<VerifiedChain>): VerifiedChain => ({
    ok: true,
    checked: 2,
    firstBadSeq: null,
    reason: null,
    capped: false,
    resumed: false,
    ...over,
  });
  const time = (ms: number) => `t${ms}`;

  it('an empty ledger is not called verified', () => {
    const r = verifyChainText(chain({ checked: 0 }), time);
    expect(r.tone).toBe('information');
    expect(r.text).toContain('nothing to verify');
  });

  it('says since when, and whether that is where this installation began', () => {
    expect(verifyChainText(chain({ sinceMs: 7, startsHere: true }), time).text).toContain(
      'since t7, when this installation began',
    );
    expect(verifyChainText(chain({ sinceMs: 7, startsHere: false }), time).text).not.toContain(
      'installation began',
    );
  });

  it('a seal this site did not record is an error', () => {
    expect(sealText(null, time).tone).toBe('error');
    expect(sealText(3, time)).toMatchObject({
      tone: 'success',
      text: expect.stringContaining('t3'),
    });
  });

  it('shows how long a reason was, and the text only in entries written before D84', () => {
    expect(ledgerSummary('check.withdrawn', { reasonLength: 17 })).toContain('17 characters');
    expect(ledgerSummary('check.withdrawn', { reason: 'left the company' })).toContain(
      'left the company',
    );
  });
});

describe('override entries (D86)', () => {
  it("tells an ask on one's own request from a verification of it (D23)", () => {
    expect(ledgerSummary('verify.self_refused', { action: 'ask_override' })).toBe(
      'Refused: agent asked for an override on their own request',
    );
    for (const data of [{ action: 'start_owner_check' }, { action: null }]) {
      expect(ledgerSummary('verify.self_refused', data)).toBe(
        'Refused: agent tried to verify their own request',
      );
    }
  });

  it('say in words what happened, and mark a demo and one person who did both', () => {
    expect(ledgerSummary('override.voided', { overrideId: 'o1', reason: 'type_changed' })).toBe(
      'Override ended by a change: reason the request type changed',
    );
    expect(ledgerSummary('override.not_allowed', { reason: 'same_person' })).toContain(
      'they asked for it themselves',
    );
    const used = ledgerSummary('override.used', { demo: true, samePerson: true });
    expect(used).toContain('not verified');
    expect(used).toContain('demo');
    expect(used).toContain('one person asked and approved');
  });
});
