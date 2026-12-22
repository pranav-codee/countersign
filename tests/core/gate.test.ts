import { describe, expect, it } from 'vitest';
import { decideGate } from './gateHelper';
import {
  gateTier,
  LOOKUP_FAILED_MESSAGE,
  recordsFinishedPass,
  needsLookup,
  needsPurgedRead,
  purgedGateMessage,
  upgradePendingMessage,
  type GateKind,
  type StorageRead,
  type StoredCheck,
} from '../../src/core/gate';
import type { CheckStatus, Mode, Tier } from '../../src/core/types';

const KEY = 'ITH-9';
const check = (
  status: CheckStatus,
  tier: Tier = 'low',
  passedTypes: string[] = [],
  hasDeniedFactor = false,
): StoredCheck => ({
  id: 'c1',
  status,
  tier,
  passedTypes,
  hasDeniedFactor,
});
const withCheck = (c: StoredCheck, mapped = true): StorageRead => ({
  ok: true,
  classification: { mapped },
  check: c,
});
const classified = (mapped: boolean): StorageRead => ({
  ok: true,
  classification: { mapped },
  check: null,
});
const empty: StorageRead = { ok: true, classification: null, check: null };

const GATES: GateKind[] = ['verified', 'finished'];
const MODES: Mode[] = ['enforce', 'monitor'];

/** In monitor mode every decision passes; a would-be block is flagged instead. */
function expectBlocked(
  gate: GateKind,
  mode: Mode,
  storage: StorageRead,
  lookupMapped?: boolean | 'fail',
) {
  const lookup =
    lookupMapped === undefined
      ? undefined
      : lookupMapped === 'fail'
        ? ({ ok: false } as const)
        : ({ ok: true, mapped: lookupMapped } as const);
  const d = decideGate({ gate, mode, issueKey: KEY, storage, lookup });
  expect(d.wouldHaveBlocked).toBe(true);
  if (mode === 'enforce') {
    expect(d.result).toBe(false);
    expect(d.errorMessage).toBeTruthy();
  } else {
    expect(d.result).toBe(true);
    expect(d.errorMessage).toBeUndefined();
    expect(d.blockMessage).toBeTruthy();
  }
  return d;
}

function expectPassed(gate: GateKind, mode: Mode, storage: StorageRead, lookupMapped?: boolean) {
  const lookup =
    lookupMapped === undefined ? undefined : ({ ok: true, mapped: lookupMapped } as const);
  const d = decideGate({ gate, mode, issueKey: KEY, storage, lookup });
  expect(d.result).toBe(true);
  expect(d.wouldHaveBlocked).toBe(false);
  expect(d.errorMessage).toBeUndefined();
  return d;
}

describe('D10 table, both gates, both modes', () => {
  for (const gate of GATES) {
    for (const mode of MODES) {
      describe(`${gate}-gate, ${mode}`, () => {
        it('passes a request type that is not mapped', () => {
          expect(expectPassed(gate, mode, classified(false)).reason).toBe('unmapped');
        });

        it('blocks a mapped type with no check yet: "still assessing"', () => {
          const d = expectBlocked(gate, mode, classified(true));
          expect(d.reason).toBe('assessing');
          expect(d.blockMessage).toBe(
            `Countersign is still assessing ${KEY}. Try again in a minute.`,
          );
          expect(d.path).toBe('storage');
        });

        it('passes a check verified with enough proof, Low tier included', () => {
          expectPassed(gate, mode, withCheck(check('verified', 'low', ['owner_check'])));
        });

        it('blocks a check without enough proof, naming what is missing', () => {
          const d = expectBlocked(
            gate,
            mode,
            withCheck(check('open', 'elevated', ['owner_check'])),
          );
          expect(d.reason).toBe('check_open');
          if (gate === 'verified') {
            expect(d.blockMessage).toContain('1 more factor');
            expect(d.blockMessage).toContain('owner check');
            // Manager approval can supply the second factor (step 4), so there is no note.
            expect(d.blockMessage).not.toContain('not yet available');
          }
        });

        it('blocks when storage cannot be read (fail closed)', () => {
          const d = expectBlocked(gate, mode, { ok: false });
          expect(d.reason).toBe('storage_failed');
          expect(d.blockMessage).toContain('Try again in a minute.');
          expect(d.blockMessage?.toLowerCase()).not.toContain('break-glass');
        });
      });
    }
  }
});

describe('D14 lookup paths (no classification, no check)', () => {
  it('needs the lookup only when storage has neither', () => {
    expect(needsLookup(empty)).toBe(true);
    expect(needsLookup(classified(false))).toBe(false);
    expect(needsLookup(withCheck(check('open')))).toBe(false);
    expect(needsLookup({ ok: false })).toBe(false);
  });

  for (const gate of GATES) {
    for (const mode of MODES) {
      it(`${gate}/${mode}: lookup says mapped -> still assessing`, () => {
        const d = expectBlocked(gate, mode, empty, true);
        expect(d.reason).toBe('assessing');
        expect(d.path).toBe('lookup');
      });

      it(`${gate}/${mode}: lookup says unmapped -> pass`, () => {
        const d = expectPassed(gate, mode, empty, false);
        expect(d.path).toBe('lookup');
      });

      it(`${gate}/${mode}: lookup failed -> D14 text`, () => {
        const d = expectBlocked(gate, mode, empty, 'fail');
        expect(d.reason).toBe('lookup_failed');
        expect(d.blockMessage).toBe(LOOKUP_FAILED_MESSAGE);
        expect(LOOKUP_FAILED_MESSAGE.toLowerCase()).not.toContain('break-glass');
      });
    }
  }

  it('treats a missing lookup result as failed', () => {
    const d = decideGate({ gate: 'verified', mode: 'enforce', issueKey: KEY, storage: empty });
    expect(d.result).toBe(false);
    expect(d.reason).toBe('lookup_failed');
  });
});

describe('finished checks on each gate', () => {
  for (const mode of MODES) {
    it(`${mode}: verified-gate blocks denied, locked and withdrawn, each with its own message`, () => {
      const denied = expectBlocked('verified', mode, withCheck(check('denied', 'critical')));
      expect(denied.blockMessage).toContain("didn't ask for");
      const locked = expectBlocked('verified', mode, withCheck(check('locked', 'high')));
      expect(locked.blockMessage).toContain('locked after repeated wrong codes');
      // 1.1.3: it says what to do now, and promises nothing not yet built.
      expect(locked.blockMessage).toContain('Withdraw the check with a reason');
      expect(locked.blockMessage).toContain('then cancel the request');
      expect(locked.blockMessage?.toLowerCase()).not.toContain('break-glass');
      const withdrawn = expectBlocked('verified', mode, withCheck(check('withdrawn')));
      expect(withdrawn.blockMessage).toContain('withdrawn');
      expect(new Set([denied.blockMessage, locked.blockMessage, withdrawn.blockMessage]).size).toBe(
        3,
      );
    });

    it(`${mode}: finished-gate passes verified, denied and withdrawn`, () => {
      expectPassed('finished', mode, withCheck(check('verified', 'low', ['owner_check'])));
      expectPassed('finished', mode, withCheck(check('denied', 'critical')));
      expectPassed('finished', mode, withCheck(check('withdrawn')));
    });

    it(`${mode}: finished-gate blocks a locked check until it is withdrawn`, () => {
      const d = expectBlocked('finished', mode, withCheck(check('locked', 'high')));
      expect(d.blockMessage).toContain('Withdraw');
    });
  }

  it('lets the check decide even if the type is now unmapped (D5: keyed by issue)', () => {
    const d = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: KEY,
      storage: withCheck(check('open', 'low'), false),
    });
    expect(d.result).toBe(false);
    expect(d.reason).toBe('check_open');
  });

  it('only Low can be verified by one owner check: Critical names both missing parts', () => {
    const d = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: KEY,
      storage: withCheck(check('open', 'critical', [])),
    });
    expect(d.errorMessage).toContain('an owner check or manager approval');
    expect(d.errorMessage).toContain('1 more factor');
  });

  it('names the request in every message', () => {
    for (const status of ['open', 'denied', 'locked', 'withdrawn'] as const) {
      const d = decideGate({
        gate: 'verified',
        mode: 'enforce',
        issueKey: KEY,
        storage: withCheck(check(status)),
      });
      expect(d.errorMessage).toContain(KEY);
    }
  });
});

describe('D24: a verified check passes only while its proof meets its tier', () => {
  for (const mode of MODES) {
    it(`${mode}: verified status with too little proof blocks (proof_short)`, () => {
      const d = expectBlocked(
        'verified',
        mode,
        withCheck(check('verified', 'elevated', ['owner_check'])),
      );
      expect(d.reason).toBe('proof_short');
      expect(d.blockMessage).toContain('no longer meets its tier');
      expect(d.blockMessage).toContain(KEY);
    });
  }

  it('Q11: verified at Low, then the tier rises to High: blocked again', () => {
    const atLow = check('verified', 'low', ['owner_check']);
    expect(
      decideGate({ gate: 'verified', mode: 'enforce', issueKey: KEY, storage: withCheck(atLow) })
        .result,
    ).toBe(true);
    const risen = { ...atLow, tier: 'high' as Tier };
    const d = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: KEY,
      storage: withCheck(risen),
    });
    expect(d.result).toBe(false);
    expect(d.reason).toBe('proof_short');
  });

  it('the finished-gate still passes a verified check (cancel is always allowed then)', () => {
    expectPassed('finished', 'enforce', withCheck(check('verified', 'high', ['owner_check'])));
  });
});

describe('finding 3: a denied factor makes the check denied', () => {
  it('blocks resolve even while the check row still says open', () => {
    const d = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: KEY,
      storage: withCheck(check('open', 'low', [], true)),
    });
    expect(d.result).toBe(false);
    expect(d.reason).toBe('check_denied');
  });

  it('blocks resolve even if the row says verified', () => {
    const d = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: KEY,
      storage: withCheck(check('verified', 'low', ['owner_check'], true)),
    });
    expect(d.reason).toBe('check_denied');
  });

  it('lets the request be cancelled', () => {
    expectPassed('finished', 'enforce', withCheck(check('open', 'low', [], true)));
  });
});

describe('finding 6: an unknown status fails closed', () => {
  for (const gate of GATES) {
    for (const mode of MODES) {
      it(`${gate}/${mode}: blocks with check_unknown and does not throw`, () => {
        const d = expectBlocked(gate, mode, withCheck(check('overridden' as CheckStatus)));
        expect(d.reason).toBe('check_unknown');
        expect(d.blockMessage).toContain(KEY);
      });
    }
  }
});

describe('a database upgrade that has not run (step 4 review, fix 2)', () => {
  for (const gate of ['verified', 'finished'] as const) {
    for (const mode of ['enforce', 'monitor'] as const) {
      it(`${gate} gate, ${mode}: fails closed with its own reason and message`, () => {
        const d = expectBlocked(gate, mode, { ok: false, upgradePending: true });
        expect(d.reason).toBe('upgrade_pending');
        expect(d.blockMessage).toBe(upgradePendingMessage(KEY));
        expect(d.blockMessage).toContain(KEY);
        expect(d.blockMessage).toContain('Run upgrade now');
      });
    }
  }

  it('any other unreadable storage keeps its message', () => {
    const d = expectBlocked('verified', 'enforce', { ok: false, upgradePending: false });
    expect(d.reason).toBe('storage_failed');
  });
});

describe('the gate judges by the tier its stored signals imply (audit B, F2)', () => {
  const verifiedLow = (over: Partial<StoredCheck> = {}): StoredCheck => ({
    ...check('verified', 'low', ['owner_check']),
    ...over,
  });

  it('a verified Low check whose unapplied signals make it High is blocked', () => {
    const d = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: KEY,
      storage: withCheck(verifiedLow({ signalPoints: 60 })),
    });
    expect(d).toMatchObject({ result: false, reason: 'proof_short' });
    expect(d.errorMessage).toContain('a High-tier request needs');
  });

  it('signals that match the stored tier change nothing', () => {
    const d = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: KEY,
      storage: withCheck(verifiedLow({ signalPoints: 20 })),
    });
    expect(d).toMatchObject({ result: true, reason: 'check_verified' });
  });

  it('the floor counts too, and the stored tier is never lowered', () => {
    expect(gateTier(verifiedLow({ signalPoints: 0, tierFloor: 'critical' }))).toBe('critical');
    expect(gateTier({ ...verifiedLow(), tier: 'high', signalPoints: 0 })).toBe('high');
    expect(gateTier(verifiedLow({ signalPoints: 500 }))).toBe('critical');
    expect(gateTier(verifiedLow({ signalPoints: -40 }))).toBe('low');
    expect(gateTier(verifiedLow())).toBe('low');
  });
});

describe('at most one factor resting on a fresh directory value counts at the gate (D48)', () => {
  const twoRooted = (freshRoots: string[]): StoredCheck => ({
    ...check('verified', 'elevated', ['manager_approval', 'callback']),
    freshRoots,
  });

  it('a fresh manager and a fresh number make the two factors count as one', () => {
    const d = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: KEY,
      storage: withCheck(twoRooted(['manager_recently_changed', 'number_recently_set'])),
    });
    expect(d).toMatchObject({ result: false, reason: 'proof_short' });
    expect(d.errorMessage).toContain("callback on file doesn't count");
  });

  it('with only one of them fresh, both count', () => {
    for (const fresh of [['manager_recently_changed'], ['number_recently_set'], []]) {
      expect(
        decideGate({
          gate: 'verified',
          mode: 'enforce',
          issueKey: KEY,
          storage: withCheck(twoRooted(fresh)),
        }),
      ).toMatchObject({ result: true });
    }
  });
});

describe('Cancel passing a denied or withdrawn check is recorded (audit B, F1)', () => {
  const pass = (c: StoredCheck) =>
    decideGate({ gate: 'finished', mode: 'enforce', issueKey: KEY, storage: withCheck(c) });

  it('only on the finished-gate, only for a denied or withdrawn check that passed', () => {
    for (const status of ['denied', 'withdrawn'] as CheckStatus[]) {
      const c = check(status);
      expect(recordsFinishedPass('finished', pass(c), c)).toBe(true);
    }
    const verified = check('verified', 'low', ['owner_check']);
    expect(recordsFinishedPass('finished', pass(verified), verified)).toBe(false);
    const open = check('open');
    expect(recordsFinishedPass('finished', pass(open), open)).toBe(false);
    const denied = check('denied');
    expect(recordsFinishedPass('verified', pass(denied), denied)).toBe(false);
    expect(recordsFinishedPass('finished', pass(denied), null)).toBe(false);
  });

  it('a denied factor on a check whose row still says open counts as denied', () => {
    const c = check('open', 'low', [], true);
    expect(recordsFinishedPass('finished', pass(c), c)).toBe(true);
  });

  it('a monitor-mode pass that would have blocked is not a Cancel pass', () => {
    const c = check('locked');
    const d = decideGate({
      gate: 'finished',
      mode: 'monitor',
      issueKey: KEY,
      storage: withCheck(c),
    });
    expect(d.result).toBe(true);
    expect(recordsFinishedPass('finished', d, c)).toBe(false);
  });
});

describe('a purged request (D73)', () => {
  const purged: StorageRead = {
    ok: true,
    classification: { mapped: true, purged: true },
    check: null,
  };

  it('blocks Resolve with the purge message and passes Cancel, in both modes', () => {
    const resolve = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: KEY,
      storage: purged,
    });
    expect(resolve.result).toBe(false);
    expect(resolve.reason).toBe('check_purged');
    expect(resolve.errorMessage).toBe(purgedGateMessage(KEY));
    expect(resolve.path).toBe('storage');
    const monitored = decideGate({
      gate: 'verified',
      mode: 'monitor',
      issueKey: KEY,
      storage: purged,
    });
    expect(monitored).toMatchObject({
      result: true,
      wouldHaveBlocked: true,
      reason: 'check_purged',
    });
    const cancel = decideGate({
      gate: 'finished',
      mode: 'enforce',
      issueKey: KEY,
      storage: purged,
    });
    expect(cancel).toMatchObject({ result: true, wouldHaveBlocked: false, reason: 'check_purged' });
  });

  it('a mapped classification not marked purged is still assessing', () => {
    const r = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: KEY,
      storage: { ok: true, classification: { mapped: true, purged: false }, check: null },
    });
    expect(r.reason).toBe('assessing');
  });

  it('the purge mark never matters once a check exists, and never for an unmapped request', () => {
    const verified = check('verified', 'low', ['owner_check']);
    const r = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: KEY,
      storage: { ok: true, classification: { mapped: true, purged: true }, check: verified },
    });
    expect(r).toMatchObject({ result: true, reason: 'check_verified' });
    const unmapped = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: KEY,
      storage: { ok: true, classification: { mapped: false, purged: true }, check: null },
    });
    expect(unmapped).toMatchObject({ result: true, reason: 'unmapped' });
  });

  it('needsPurgedRead: only a mapped classification with no check (amendment 4)', () => {
    expect(needsPurgedRead(classified(true))).toBe(true);
    expect(needsPurgedRead(classified(false))).toBe(false);
    expect(needsPurgedRead(empty)).toBe(false);
    expect(needsPurgedRead(withCheck(check('open')))).toBe(false);
    expect(needsPurgedRead(withCheck(check('verified')))).toBe(false);
    expect(needsPurgedRead({ ok: false })).toBe(false);
  });
});
