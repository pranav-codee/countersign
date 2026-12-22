import { describe, expect, it } from 'vitest';
import {
  approvalRetryText,
  attemptsLeftText,
  factorOrder,
  factorStatusLabel,
  factorTypeLabel,
  isFinalCheck,
  keepActionResult,
  pollDelay,
  POLL_FAST_MS,
  POLL_LIMIT_MS,
  POLL_SLOW_MS,
  shouldPoll,
  NOT_IN_DIRECTORY_TEXT,
  panelControls,
  showNotInDirectory,
  TRIPWIRE_NOTE,
  type PanelControlsInput,
} from '../../src/core/panelView';
import type { FactorStatus } from '../../src/core/types';

const cell = (status: FactorStatus, attemptsLeft = 3, codeExpiresAtMs: number | null = null) =>
  attemptsLeftText({ status, attemptsLeft, codeExpiresAtMs, formatClock: () => '16:07' });

describe('attempts left in the factor table (1.1.2)', () => {
  it('shows "-" for a finished factor, like Expires', () => {
    for (const status of ['denied', 'void', 'expired', 'passed'] as const) {
      expect(cell(status)).toBe('-');
    }
  });

  it('keeps 0 for a locked factor', () => {
    expect(cell('locked', 0)).toBe('0');
  });

  it('shows the count while the factor is active', () => {
    expect(cell('awaiting_owner')).toBe('3');
    expect(cell('code_issued', 2, 1)).toBe('2 (code expires 16:07)');
    expect(cell('code_issued', 2, null)).toBe('2');
  });
});

const controls = (over: Partial<PanelControlsInput>) =>
  panelControls({
    checkStatus: 'open',
    requestDone: false,
    startAllowed: true,
    ownerFactorWaiting: false,
    canCancelOwnerCheck: false,
    canWithdraw: true,
    ...over,
  });

describe('code entry (1.1.2, 1.1.3)', () => {
  it('is hidden once the check is final', () => {
    for (const status of ['denied', 'locked', 'withdrawn', 'verified'] as const) {
      expect(isFinalCheck(status)).toBe(true);
      expect(controls({ checkStatus: status, startAllowed: false }).showCodeEntry).toBe(false);
      expect(controls({ checkStatus: status, ownerFactorWaiting: true }).showCodeEntry).toBe(false);
    }
  });

  it('is shown before the first owner check, with its "Send an owner check first" hint', () => {
    expect(controls({}).showCodeEntry).toBe(true);
  });

  it('is shown while an owner check is waiting, including the second after a lockout', () => {
    expect(controls({ startAllowed: false, ownerFactorWaiting: true }).showCodeEntry).toBe(true);
  });

  it('is hidden when no owner check can be sent and none is waiting', () => {
    // The owner check passed on an Elevated check, or 2 of 2 were used.
    expect(controls({ startAllowed: false, ownerFactorWaiting: false }).showCodeEntry).toBe(false);
  });
});

describe('a finished request is read-only (1.1.3)', () => {
  it('shows no start, code entry, cancel or withdraw', () => {
    const c = controls({
      requestDone: true,
      ownerFactorWaiting: true,
      canCancelOwnerCheck: true,
      canWithdraw: true,
    });
    expect(c).toEqual({
      readOnly: true,
      showStart: false,
      showCodeEntry: false,
      showCancel: false,
      showWithdraw: false,
      showApprovalSend: false,
      showApprovalCancel: false,
      showCallbackActions: false,
      showCantSignIn: false,
    });
  });

  it('shows the controls the server allows on an open request', () => {
    expect(controls({ canCancelOwnerCheck: true, ownerFactorWaiting: true })).toEqual({
      readOnly: false,
      showStart: true,
      showCodeEntry: true,
      showCancel: true,
      showWithdraw: true,
      showApprovalSend: false,
      showApprovalCancel: false,
      showCallbackActions: false,
      showCantSignIn: true,
    });
    expect(controls({ canWithdraw: false }).showWithdraw).toBe(false);
  });

  it('step 5: the callback actions only when offered, and never on a finished request', () => {
    expect(controls({ callbackOffered: true }).showCallbackActions).toBe(true);
    expect(controls({ callbackOffered: true, requestDone: true }).showCallbackActions).toBe(false);
    expect(controls({}).showCallbackActions).toBe(false);
  });

  it('step 5: a recorded callback keeps its message when it verified or denied the check', () => {
    expect(keepActionResult('callback_record', 'verified')).toBe(true);
    expect(keepActionResult('callback_record', 'denied')).toBe(true);
    expect(keepActionResult('callback_reveal', 'verified')).toBe(false);
  });
});

describe('the last action message once the check is final (1.1.2)', () => {
  it('keeps every message while the check is open', () => {
    for (const action of ['start', 'code', 'cancel', 'withdraw', null] as const) {
      expect(keepActionResult(action, 'open')).toBe(true);
    }
  });

  it('hides a leftover "Owner check sent" on a final check', () => {
    for (const status of ['denied', 'locked', 'withdrawn', 'verified'] as const) {
      expect(keepActionResult('start', status)).toBe(false);
      expect(keepActionResult('cancel', status)).toBe(false);
    }
  });

  it('keeps the message of the action that finished the check', () => {
    expect(keepActionResult('code', 'verified')).toBe(true);
    expect(keepActionResult('code', 'locked')).toBe(true);
    expect(keepActionResult('withdraw', 'withdrawn')).toBe(true);
  });

  it('hides a code message when the owner denied afterwards', () => {
    expect(keepActionResult('code', 'denied')).toBe(false);
    expect(keepActionResult('withdraw', 'denied')).toBe(false);
  });
});

describe('a stale "Owner check sent" (1.1.3)', () => {
  it('is hidden once its owner check is no longer waiting', () => {
    for (const f of ['expired', 'void', 'passed', 'locked', 'denied'] as const) {
      expect(keepActionResult('start', 'open', f)).toBe(false);
    }
  });

  it('is kept while its owner check is waiting', () => {
    expect(keepActionResult('start', 'open', 'awaiting_owner')).toBe(true);
    expect(keepActionResult('start', 'open', 'code_issued')).toBe(true);
  });

  it('keeps a failed start, or one whose owner check the panel has not loaded yet', () => {
    expect(keepActionResult('start', 'open', null)).toBe(true);
    expect(keepActionResult('start', 'open')).toBe(true);
  });

  it('leaves code and cancel messages alone', () => {
    expect(keepActionResult('code', 'open', 'expired')).toBe(true);
    expect(keepActionResult('cancel', 'open', 'void')).toBe(true);
  });
});

describe('step 4: "Caller can\'t sign in" and manager approval in the panel', () => {
  it('leads with the factors that need no account when the caller is locked out (D33)', () => {
    expect(factorOrder({ cantSignIn: true })).toEqual([
      'manager_approval',
      'teammate_vouch',
      'callback',
      'owner_check',
    ]);
    expect(factorOrder({ cantSignIn: false })).toEqual([
      'owner_check',
      'manager_approval',
      'teammate_vouch',
      'callback',
    ]);
  });

  it('keeps the owner check as a tripwire with its note', () => {
    expect(TRIPWIRE_NOTE).toContain("This wasn't me");
    expect(TRIPWIRE_NOTE).toMatch(/^Still send it/);
  });

  it('offers approval send and cancel only on an open request, as the server says', () => {
    const open = controls({ approvalOffered: true, canCancelApproval: true });
    expect(open.showApprovalSend).toBe(true);
    expect(open.showApprovalCancel).toBe(true);
    const done = controls({ requestDone: true, approvalOffered: true, canCancelApproval: true });
    expect(done.showApprovalSend).toBe(false);
    expect(done.showApprovalCancel).toBe(false);
    expect(controls({}).showApprovalSend).toBe(false);
  });

  it('shows the mark only while the check is open', () => {
    expect(controls({}).showCantSignIn).toBe(true);
    for (const status of ['denied', 'locked', 'withdrawn', 'verified'] as const) {
      expect(controls({ checkStatus: status }).showCantSignIn).toBe(false);
    }
  });

  it('hides a leftover "Manager approval sent" once that approval has ended', () => {
    expect(keepActionResult('approval_send', 'open', 'awaiting_approver')).toBe(true);
    expect(keepActionResult('approval_send', 'open', 'expired')).toBe(false);
    expect(keepActionResult('approval_send', 'open', null)).toBe(true);
  });

  it('names each factor type and its states', () => {
    expect(factorTypeLabel('owner_check')).toBe('Owner check');
    expect(factorTypeLabel('manager_approval')).toBe('Manager approval');
    expect(factorStatusLabel('denied', 'manager_approval')).toBe('Manager rejected');
    expect(factorStatusLabel('denied', 'owner_check')).toBe("Owner: wasn't me");
    expect(factorStatusLabel('awaiting_approver', 'manager_approval')).toBe('Waiting for approver');
    expect(factorStatusLabel('passed', 'manager_approval')).toBe('Approved');
    expect(cell('awaiting_approver')).toBe('-');
  });

  it('says why another manager approval can be sent', () => {
    expect(approvalRetryText('expired')).toContain("didn't answer in time");
    expect(approvalRetryText('cancelled')).toContain('was cancelled');
  });
});

describe('the D47 dead end (open item 18)', () => {
  const signal = (points: number) => [
    { key: 'privileged_target', points: 0 },
    { key: 'requester_not_in_directory', points },
  ];

  it('says so on an open check whose requester is missing from a non-empty directory', () => {
    expect(showNotInDirectory({ status: 'open', signals: signal(30) })).toBe(true);
    expect(NOT_IN_DIRECTORY_TEXT).toBe(
      "This requester isn't in your directory, so Countersign can't collect enough proof. Add them to the directory, or withdraw the check and handle it outside Countersign.",
    );
  });

  it('says nothing when the requester is in the directory, or the directory is empty', () => {
    // Both score 0 points (D47: an empty directory makes the signal unavailable).
    expect(showNotInDirectory({ status: 'open', signals: signal(0) })).toBe(false);
    expect(showNotInDirectory({ status: 'open', signals: [] })).toBe(false);
  });

  it('says nothing once the check is final', () => {
    for (const status of ['verified', 'denied', 'locked', 'withdrawn'] as const) {
      expect(showNotInDirectory({ status, signals: signal(30) })).toBe(false);
    }
  });
});

describe('polling while the check is open (item 1)', () => {
  const open = { kind: 'check', checkStatus: 'open' as const, requestDone: false };

  it('polls an open check with nothing waiting, so Rovo and help-center changes show', () => {
    expect(shouldPoll(open)).toBe(true);
    expect(shouldPoll({ kind: 'assessing' })).toBe(true);
    expect(shouldPoll({ kind: 'upgrade_pending' })).toBe(true);
  });

  it('stops for a final check or a done request, unless something still runs', () => {
    for (const status of ['verified', 'denied', 'withdrawn', 'locked'] as const) {
      expect(shouldPoll({ ...open, checkStatus: status })).toBe(false);
    }
    expect(shouldPoll({ ...open, requestDone: true })).toBe(false);
    expect(shouldPoll({ ...open, checkStatus: 'denied', responseInProgress: true })).toBe(true);
    expect(shouldPoll({ ...open, requestDone: true, anyFactorActive: true })).toBe(true);
    expect(shouldPoll({ kind: 'not_sensitive' })).toBe(false);
    expect(shouldPoll({ kind: 'confirmation_request' })).toBe(false);
  });

  it('same cadence and the 10-minute cap', () => {
    expect(pollDelay(0)).toBe(POLL_FAST_MS);
    expect(pollDelay(61_000)).toBe(POLL_SLOW_MS);
    expect(pollDelay(POLL_LIMIT_MS)).toBe(POLL_SLOW_MS);
    expect(pollDelay(POLL_LIMIT_MS + 1)).toBeNull();
    expect(POLL_LIMIT_MS).toBe(10 * 60 * 1000);
  });
});

describe('the vouch section message (item 5)', () => {
  it('"Vouch request sent" stays while the teammate is asked, then goes', () => {
    expect(keepActionResult('vouch_send', 'open', 'awaiting_approver')).toBe(true);
    expect(keepActionResult('vouch_send', 'open', null)).toBe(true);
    for (const st of ['passed', 'denied', 'expired', 'void'] as const) {
      expect(keepActionResult('vouch_send', 'open', st)).toBe(false);
    }
  });

  it('manager approval and the owner check follow the same rule', () => {
    for (const st of ['passed', 'denied', 'expired', 'void'] as const) {
      expect(keepActionResult('approval_send', 'open', st)).toBe(false);
    }
    expect(keepActionResult('start', 'open', 'locked')).toBe(false);
    expect(keepActionResult('vouch_cancel', 'verified')).toBe(false);
  });
});
