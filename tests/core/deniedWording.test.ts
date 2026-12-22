// Wording by factor type (owner check vs manager approval) and readable finish reasons.
import { describe, expect, it } from 'vitest';
import type { StoredCheck } from '../../src/core/gate';
import { decideGate } from './gateHelper';
import { FINISH_REASON_TEXT, ledgerSummary } from '../../src/core/ledgerText';
import {
  canStartOwnerCheck,
  DENIED_MESSAGE,
  deniedMessage,
  MANAGER_REJECTED_MESSAGE,
} from '../../src/core/ownerCheck';
import { proofSentence } from '../../src/core/proof';
import type { FinishReason } from '../../src/core/reconcile';
import { deniedByTypes } from '../../src/core/types';

describe('deniedByTypes', () => {
  it('is the manager only when every denied factor is an approval', () => {
    expect(deniedByTypes(['manager_approval'])).toBe('manager');
    expect(deniedByTypes(['owner_check'])).toBe('owner');
    expect(deniedByTypes(['owner_check', 'manager_approval'])).toBe('owner');
    expect(deniedByTypes([])).toBe('owner');
  });
});

describe('denied messages', () => {
  it('keeps the owner wording and words a manager rejection as such', () => {
    expect(DENIED_MESSAGE).toBe(
      "The owner said this wasn't them. The request can only be cancelled.",
    );
    expect(deniedMessage('owner')).toBe(DENIED_MESSAGE);
    expect(deniedMessage('manager')).toBe(
      'The manager rejected this request. The request can only be cancelled.',
    );
  });

  it('canStartOwnerCheck on a denied check names who denied it', () => {
    const base = { checkStatus: 'denied' as const, ownerChecksSent: 0, ownerFactorStatuses: [] };
    expect(canStartOwnerCheck(base)).toEqual({ ok: false, message: DENIED_MESSAGE });
    expect(canStartOwnerCheck({ ...base, deniedBy: 'owner' })).toEqual({
      ok: false,
      message: DENIED_MESSAGE,
    });
    expect(canStartOwnerCheck({ ...base, deniedBy: 'manager' })).toEqual({
      ok: false,
      message: MANAGER_REJECTED_MESSAGE,
    });
  });

  it('a denied owner factor is always worded as the owner', () => {
    const r = canStartOwnerCheck({
      checkStatus: 'denied',
      ownerChecksSent: 1,
      ownerFactorStatuses: ['denied'],
      deniedBy: 'manager',
    });
    expect(r).toEqual({ ok: false, message: DENIED_MESSAGE });
  });
});

describe('gate message for a denied check', () => {
  const denied = (deniedTypes?: string[]): StoredCheck => ({
    id: 'c1',
    status: 'denied',
    tier: 'critical',
    passedTypes: [],
    hasDeniedFactor: true,
    ...(deniedTypes ? { deniedTypes } : {}),
  });
  const message = (c: StoredCheck) =>
    decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: 'ITH-9',
      storage: { ok: true, classification: { mapped: true }, check: c },
    });

  it('owner wording is unchanged', () => {
    for (const c of [denied(), denied(['owner_check'])]) {
      const d = message(c);
      expect(d.result).toBe(false);
      expect(d.reason).toBe('check_denied');
      expect(d.errorMessage).toBe(
        "Countersign: the account owner said they didn't ask for ITH-9, so it can't be completed. Cancel it instead.",
      );
    }
  });

  it('manager wording, with the same block', () => {
    const d = message(denied(['manager_approval']));
    expect(d.result).toBe(false);
    expect(d.reason).toBe('check_denied');
    expect(d.errorMessage).toBe(
      "Countersign: the manager rejected ITH-9, so it can't be completed. Cancel it instead.",
    );
  });
});

describe('proofSentence for a denied check', () => {
  const base = { status: 'denied' as const, tier: 'critical' as const, passedTypes: [] };
  it('owner and manager wording', () => {
    expect(
      proofSentence({ ...base, hasDeniedFactor: true, deniedFactorType: 'owner_check' }).text,
    ).toBe(
      "Can't be verified: the account owner said they didn't ask for this. Treat the caller as a possible impersonator. The request can only be cancelled.",
    );
    expect(
      proofSentence({ ...base, hasDeniedFactor: true, deniedFactorType: 'manager_approval' }).text,
    ).toBe(
      "Can't be verified: the manager rejected this request. Treat the caller as a possible impersonator. The request can only be cancelled.",
    );
  });
});

describe('ledger labels by factor type', () => {
  const types = new Map([
    ['fo', 'owner_check'],
    ['fm', 'manager_approval'],
  ]);

  it('factor.voided', () => {
    expect(ledgerSummary('factor.voided', { factorId: 'fo' }, types)).toBe('Owner check voided');
    expect(ledgerSummary('factor.voided', { factorId: 'fm' }, types)).toBe(
      'Manager approval voided',
    );
    expect(ledgerSummary('factor.voided', { factorId: 'x', type: 'manager_approval' })).toBe(
      'Manager approval voided',
    );
    // An entry with no stored type and no known factor keeps the owner wording.
    expect(ledgerSummary('factor.voided', { factorId: 'unknown' }, types)).toBe(
      'Owner check voided',
    );
  });

  it('confirmation.restored', () => {
    const data = { factorId: 'fo', confirmationIssueKey: 'ITH-23' };
    expect(ledgerSummary('confirmation.restored', data, types)).toBe(
      'Confirmation request pointed back at the owner: request ITH-23',
    );
    expect(ledgerSummary('confirmation.restored', { ...data, factorId: 'fm' }, types)).toBe(
      'Confirmation request pointed back at the manager: request ITH-23',
    );
    expect(
      ledgerSummary('confirmation.restored', { ...data, factorId: 'x', type: 'manager_approval' }),
    ).toBe('Confirmation request pointed back at the manager: request ITH-23');
  });

  it('a stored type wins over the lookup', () => {
    expect(
      ledgerSummary('factor.voided', { factorId: 'fo', type: 'manager_approval' }, types),
    ).toBe('Manager approval voided');
  });
});

describe('finish reasons in the ledger', () => {
  const cases: [FinishReason, string][] = [
    ['no_response', 'no answer in time'],
    ['code_not_used', 'the code was not used in time'],
    ['check_closed', 'the check is no longer open'],
    ['manager_changed', 'the manager on file changed'],
  ];

  it.each(cases)('%s reads as "%s"', (reason, text) => {
    expect(FINISH_REASON_TEXT[reason]).toBe(text);
    expect(ledgerSummary('factor.expired', { factorId: 'f1', reason })).toBe(
      `Owner check expired: reason ${text}`,
    );
    expect(
      ledgerSummary('factor.expired', { factorId: 'f1', type: 'manager_approval', reason }),
    ).toBe(`Manager approval expired: reason ${text}`);
  });

  it('no raw code is shown for any finish reason', () => {
    for (const [reason] of cases) {
      expect(ledgerSummary('factor.voided', { factorId: 'f1', reason })).not.toContain(reason);
    }
  });

  it('other reasons are shown as written', () => {
    expect(
      ledgerSummary('factor.voided', { factorId: 'f1', reason: 'The check was withdrawn.' }),
    ).toBe('Owner check voided: reason The check was withdrawn.');
  });
});
