// Step 6 (D56): the pure rules of the impersonation response, the report, the caller-number
// signals, and the wording of a report wherever a denial is worded.
import { describe, expect, it } from 'vitest';
import { decideGate } from './gateHelper';
import {
  canReport,
  doneOutcomes,
  howText,
  IMPERSONATION_MAX_TRIES,
  impersonationIds,
  LOCKED_BEFORE_TEXT,
  noteText,
  planRun,
  readResponse,
  REPORT_REFUSALS,
  requiredResolved,
  RESPONSE_PENDING_MS,
  responseView,
  secLabel,
  securityDescription,
  securitySummary,
  type ResponseEntry,
} from '../../src/core/impersonation';
import { ledgerSummary } from '../../src/core/ledgerText';
import { deniedMessage, DENIED_MESSAGE, REPORTED_MESSAGE } from '../../src/core/ownerCheck';
import {
  DENIED_TITLES,
  FACTOR_TYPE_LABELS,
  factorStatusLabel,
  factorTypeLabel,
  keepActionResult,
} from '../../src/core/panelView';
import { normalisePolicy } from '../../src/core/policy';
import { proofSentence, proofStatus } from '../../src/core/proof';
import { missingLedger, planState, recordedKeys } from '../../src/core/reconcile';
import {
  contactMismatchSignal,
  CONTACT_MISMATCH_KEY,
  NUMBER_IMPERSONATION_KEY,
  numberImpersonationSignal,
} from '../../src/core/risk';
import {
  DENIED_BY_FACTOR,
  deniedByTypes,
  FACTOR_TYPES,
  REPORT_TYPE,
  type FactorType,
} from '../../src/core/types';

const C = 'c1';
const entry = (eventId: string, data: ResponseEntry['data'] = {}): ResponseEntry => ({
  eventId,
  eventType: eventId.split(':')[0] ?? '',
  data,
});

describe('every factor type is worded (amendment C)', () => {
  const denialWording = (t: FactorType) => {
    const by = deniedByTypes([t]);
    const gate = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: 'ITH-9',
      storage: {
        ok: true,
        classification: { mapped: true },
        check: {
          id: 'c1',
          status: 'denied',
          tier: 'critical',
          passedTypes: [],
          hasDeniedFactor: true,
          deniedTypes: [t],
        },
      },
    }).errorMessage;
    const proof = proofSentence({
      status: 'denied',
      tier: 'critical',
      passedTypes: [],
      hasDeniedFactor: true,
      deniedFactorType: t,
    }).text;
    return { by, gate, proof, refusal: deniedMessage(by), status: factorStatusLabel('denied', t) };
  };

  it.each(FACTOR_TYPES)('%s has its own label and its own denial wording', (t) => {
    expect(FACTOR_TYPE_LABELS[t]).toBeTruthy();
    expect(factorTypeLabel(t)).toBe(FACTOR_TYPE_LABELS[t]);
    expect(DENIED_BY_FACTOR[t]).toBeTruthy();
    const mine = denialWording(t);
    expect(mine.by).toBe(DENIED_BY_FACTOR[t]);
    if (t === 'owner_check') return;
    // Anything but the owner check must never read as "the owner said it wasn't them".
    const owner = denialWording('owner_check');
    expect(mine.gate).not.toBe(owner.gate);
    expect(mine.proof).not.toBe(owner.proof);
    expect(mine.refusal).not.toBe(owner.refusal);
    expect(mine.status).not.toBe(owner.status);
  });

  it('a report reads as a report everywhere', () => {
    const w = denialWording(REPORT_TYPE);
    expect(w.by).toBe('report');
    expect(w.refusal).toBe(REPORTED_MESSAGE);
    expect(w.gate).toBe(
      "Countersign: an agent reported ITH-9 as a possible impersonation, so it can't be completed. Cancel it instead.",
    );
    expect(w.proof).toContain('an agent reported this request as a possible impersonation');
    expect(w.status).toBe('Reported');
    expect(factorTypeLabel(REPORT_TYPE)).toBe('Impersonation report');
  });

  it('the order of wording when more than one factor is denied: owner, callback, manager, report', () => {
    expect(deniedByTypes(['agent_report', 'owner_check'])).toBe('owner');
    expect(deniedByTypes(['agent_report', 'callback'])).toBe('callback');
    expect(deniedByTypes(['agent_report', 'manager_approval'])).toBe('manager');
    expect(deniedByTypes(['agent_report'])).toBe('report');
    expect(deniedByTypes([])).toBe('owner');
    expect(deniedMessage('owner')).toBe(DENIED_MESSAGE);
  });

  it('a report never counts as proof', () => {
    expect(proofStatus('low', ['agent_report']).met).toBe(false);
  });
});

describe('reconcile with a report', () => {
  const NOW = 10_000_000;
  const check = {
    id: C,
    status: 'open' as const,
    score: 30,
    tier: 'elevated' as const,
    tierFloor: null,
    category: 'authentication_reset',
    createdAtMs: 1,
    updatedAtMs: 1,
  };
  const report = {
    id: 'r1',
    type: REPORT_TYPE,
    status: 'denied' as const,
    createdAtMs: 1,
    updatedAtMs: 1,
    finishedAtMs: 1,
    expiresAtMs: null,
    codeExpiresAtMs: null,
    codesIssued: 0,
    attempts: 0,
    confirmationIssueKey: null,
  };

  it('a denied report denies the check at Critical, even a verified one', () => {
    for (const status of ['open', 'verified', 'locked'] as const) {
      const effects = planState({
        check: { ...check, status },
        factors: [report],
        signals: [],
        nowMs: NOW,
        responseWindowMs: 30 * 60_000,
      });
      expect(effects).toContainEqual(
        expect.objectContaining({ kind: 'set_status', from: status, to: 'denied' }),
      );
      expect(effects).toContainEqual(expect.objectContaining({ tier: 'critical' }));
    }
  });

  it('repairs the report under its own id, never as the owner denying', () => {
    const specs = missingLedger({
      check: { ...check, status: 'denied', tier: 'critical' },
      factors: [report],
      signals: [],
      recorded: [],
      nowMs: NOW,
    });
    expect(specs.map((s) => s.eventId)).toContain(`impersonation.reported:${C}`);
    expect(specs.some((s) => s.eventType === 'owner.denied')).toBe(false);
    const repaired = specs.find((s) => s.eventType === 'impersonation.reported');
    expect(repaired?.data).toEqual({
      factorId: 'r1',
      type: REPORT_TYPE,
      tier: 'critical',
      repaired: true,
    });
  });

  it('a recorded report stands for the check denial', () => {
    const keys = recordedKeys(C, [
      { eventId: `impersonation.reported:${C}`, eventType: 'impersonation.reported', data: {} },
    ]);
    expect(keys.has(`check.denied:${C}`)).toBe(true);
  });
});

describe('a run of the response', () => {
  it('starts at try 1, and stops after done or 3 tries', () => {
    expect(planRun(readResponse(C, []))).toEqual({ kind: 'run', attempt: 1, last: false });
    const two = [entry(impersonationIds.started(C, 1)), entry(impersonationIds.started(C, 2))];
    expect(planRun(readResponse(C, two))).toEqual({ kind: 'run', attempt: 3, last: true });
    const three = [...two, entry(impersonationIds.started(C, 3))];
    expect(planRun(readResponse(C, three))).toEqual({ kind: 'gave_up', tries: 3 });
    expect(IMPERSONATION_MAX_TRIES).toBe(3);
    expect(planRun(readResponse(C, [entry(impersonationIds.done(C))]))).toEqual({
      kind: 'finished',
    });
  });

  it('reads each step, and the security key', () => {
    const r = readResponse(C, [
      entry(impersonationIds.step(C, 'flag'), { outcome: 'done' }),
      entry(impersonationIds.step(C, 'security'), { outcome: 'done', key: 'SEC-7' }),
      entry(impersonationIds.step('other', 'priority'), { outcome: 'done' }),
    ]);
    expect(r.steps.get('flag')).toEqual({ outcome: 'done', key: null });
    expect(r.steps.get('security')).toEqual({ outcome: 'done', key: 'SEC-7' });
    expect(r.steps.has('priority')).toBe(false);
    expect(requiredResolved(r.steps)).toBe(false);
  });

  it('done needs flag, priority, security and note; the link is best effort', () => {
    const steps = readResponse(
      C,
      (['flag', 'priority', 'security', 'note'] as const).map((s) =>
        entry(impersonationIds.step(C, s), {
          outcome: s === 'priority' ? 'not_available' : 'done',
        }),
      ),
    ).steps;
    expect(requiredResolved(steps)).toBe(true);
    expect(doneOutcomes(steps, 0)).toEqual({
      flag: 'done',
      priority: 'not_available',
      security: 'done',
      note: 'done',
      link: 'failed',
      number: 'not_available',
    });
    expect(doneOutcomes(new Map(), 2)).toMatchObject({ flag: 'failed', number: 'done' });
  });

  it('ids are deterministic and fit the ledger columns', () => {
    const id = '0123abcd-0000-4000-8000-000000000000';
    expect(secLabel(id)).toBe('countersign-sec-0123abcd');
    for (const e of [
      impersonationIds.failed(id, 'security', 3),
      impersonationIds.started(id, 3),
      impersonationIds.callerNumber(id, Date.now()),
    ]) {
      expect(e.length).toBeLessThanOrEqual(128);
      expect(e.split(':')[0]?.length ?? 99).toBeLessThanOrEqual(48);
    }
  });
});

describe('the note and the security request (decision 8, amendment F)', () => {
  it('a report: the fixed sentence, then the reason; it never names the agent', () => {
    const text = noteText({
      kind: 'report',
      reason: '  Caller pressed for an urgent reset  ',
      security: { outcome: 'done', key: 'SEC-7' },
    });
    expect(text.split('\n')).toEqual([
      'An agent reported this request as a possible impersonation.',
      'Reason: Caller pressed for an urgent reset',
      "It can't be completed; cancel it.",
      'Security has been told: SEC-7.',
    ]);
  });

  it('a locked check says so (amendment D)', () => {
    expect(
      noteText({
        kind: 'report',
        reason: 'x'.repeat(5),
        lockedBefore: true,
        security: { outcome: 'failed' },
      }),
    ).toContain(LOCKED_BEFORE_TEXT);
  });

  it('the other denials name how, not who', () => {
    expect(noteText({ kind: 'owner', security: { outcome: 'not_configured' } })).toBe(
      'Countersign: the person it is for chose "This wasn\'t me" on an owner check.\n' +
        "It can't be completed; cancel it.\n" +
        "No security project is set on Countersign's Configure page (Administration, Connected apps), so tell your security team yourself.",
    );
    expect(noteText({ kind: 'callback', security: { outcome: 'failed' } })).toContain(
      "Countersign couldn't open a security request",
    );
  });

  it('the security request carries no names, emails or numbers', () => {
    const lines = securityDescription({
      issueKey: 'ITH-77',
      kind: 'callback',
      tierLabel: 'Critical',
      atMs: Date.UTC(2026, 11, 14, 9, 30),
      ledgerSeq: 412,
    });
    expect(securitySummary('ITH-77')).toBe('Countersign: possible impersonation on ITH-77');
    expect(lines).toContain('Time: 2026-12-14 09:30 UTC');
    expect(lines).toContain('Ledger entry: #412');
    expect(lines).toContain(`How it was reported: ${howText('callback')}`);
    expect(lines.join(' ')).not.toMatch(/@|\+\d|olivia|max/i);
  });
});

describe('Report impersonation rules (section 2)', () => {
  const ok = { requestDone: false, checkStatus: 'open', reason: 'Caller pressed hard' };

  it('open, verified and locked checks can be reported, with the reason trimmed', () => {
    for (const checkStatus of ['open', 'verified', 'locked']) {
      expect(canReport({ ...ok, checkStatus })).toEqual({
        ok: true,
        reason: 'Caller pressed hard',
      });
    }
  });

  it('refuses with the plan texts', () => {
    expect(canReport({ ...ok, requestDone: true })).toMatchObject({
      message: 'This request is already completed.',
    });
    expect(canReport({ ...ok, checkStatus: 'denied' })).toMatchObject({
      message: 'This request is already reported as a possible impersonation.',
    });
    expect(canReport({ ...ok, checkStatus: 'withdrawn' })).toMatchObject({
      message: 'The check was withdrawn.',
    });
    for (const reason of ['abcd', '   abcd   ', 'x'.repeat(501), 42, undefined]) {
      expect(canReport({ ...ok, reason })).toMatchObject({
        message: REPORT_REFUSALS.reason_length,
      });
    }
    expect(canReport({ ...ok, reason: 'x'.repeat(500) }).ok).toBe(true);
  });
});

describe('the caller-number signals (section 4)', () => {
  it('+20 only when there is a number on file and it differs', () => {
    expect(contactMismatchSignal('a', 'b')).toEqual({
      key: CONTACT_MISMATCH_KEY,
      points: 20,
      available: true,
      reason: "The number the caller gave isn't the number on file",
    });
    expect(contactMismatchSignal('a', 'a')).toBeNull();
    expect(contactMismatchSignal('a', null)).toBeNull();
  });

  it('+40 when the number was on a denied check elsewhere, naming no request', () => {
    expect(numberImpersonationSignal(1)).toEqual({
      key: NUMBER_IMPERSONATION_KEY,
      points: 40,
      available: true,
      reason: 'The number the caller gave was used in a reported impersonation',
    });
    expect(numberImpersonationSignal(0)).toBeNull();
  });
});

describe('the Response list (section 5)', () => {
  const base = { checkId: C, deniedAtMs: 0, nowMs: 1000 };

  it('in progress before any entry, then none after two hours', () => {
    expect(responseView({ ...base, entries: [] })).toEqual({ state: 'in_progress', items: [] });
    expect(responseView({ ...base, entries: [], nowMs: RESPONSE_PENDING_MS })).toEqual({
      state: 'none',
      items: [],
    });
  });

  it('lists each step, links the security request, and says done', () => {
    const entries = [
      entry(impersonationIds.started(C, 1)),
      entry(impersonationIds.step(C, 'flag'), { outcome: 'done' }),
      entry(impersonationIds.step(C, 'priority'), { outcome: 'not_available' }),
      entry(impersonationIds.step(C, 'security'), { outcome: 'done', key: 'SEC-7' }),
      entry(impersonationIds.step(C, 'note'), { outcome: 'done' }),
      entry(impersonationIds.done(C), { outcomes: { number: 'done' } }),
    ];
    expect(responseView({ ...base, entries })).toEqual({
      state: 'done',
      items: [
        { step: 'flag', text: 'Flagged' },
        { step: 'priority', text: "Priority can't be changed on this request" },
        { step: 'security', text: 'Security request SEC-7', key: 'SEC-7' },
        { step: 'note', text: 'Internal note added' },
        { step: 'number', text: "Caller's number remembered" },
      ],
    });
  });

  it('pending steps while the response runs; no security project', () => {
    const view = responseView({
      ...base,
      entries: [
        entry(impersonationIds.started(C, 1)),
        entry(impersonationIds.step(C, 'security'), { outcome: 'not_configured' }),
      ],
    });
    expect(view.state).toBe('in_progress');
    expect(view.items.map((i) => i.text)).toEqual([
      'Flag: pending',
      'Priority: pending',
      "No security project is set on Countersign's Configure page (Administration, Connected apps)",
      'Internal note: pending',
    ]);
  });
});

describe('ledger labels', () => {
  it('labels every new event', () => {
    for (const type of [
      'impersonation.reported',
      'impersonation.started',
      'impersonation.flagged',
      'impersonation.priority',
      'impersonation.security',
      'impersonation.noted',
      'impersonation.linked',
      'impersonation.step_failed',
      'impersonation.done',
      'caller_number.recorded',
    ]) {
      expect(ledgerSummary(type, {})).not.toBe(type);
    }
  });
});

describe('the panel and the policy (step 6)', () => {
  it('every way a check is denied has a banner title', () => {
    for (const kind of ['owner', 'manager', 'callback', 'report'] as const) {
      expect(DENIED_TITLES[kind].length).toBeGreaterThan(0);
    }
    expect(DENIED_TITLES.report).toBe('An agent reported this request as a possible impersonation');
  });

  it("the report's message stays once the check is denied; a saved number's does not", () => {
    expect(keepActionResult('report', 'denied')).toBe(true);
    expect(keepActionResult('report', 'verified')).toBe(false);
    expect(keepActionResult('caller_number', 'denied')).toBe(false);
    expect(keepActionResult('caller_number', 'open')).toBe(true);
  });

  it('the security destination is kept only when both ids are there', () => {
    expect(normalisePolicy({}).securityDestination).toBeNull();
    expect(
      normalisePolicy({ securityDestination: { projectId: '10', issueTypeId: '20' } })
        .securityDestination,
    ).toEqual({ projectId: '10', issueTypeId: '20' });
    for (const bad of [{ projectId: '10' }, { projectId: '', issueTypeId: '2' }, 'x', 7]) {
      expect(normalisePolicy({ securityDestination: bad }).securityDestination).toBeNull();
    }
  });
});
