// D60: the teammate vouch in core: the shortlist, the send and answer rules, the ledger events
// reconcile repairs, and the teammate wording across step 6's texts. Mutation-checked: dropping
// any exclusion or cap, the shortlist check on send, the approver check on answer, or the
// security description's no-personal-data rule fails a test here.
import { describe, expect, it } from 'vitest';
import {
  approvalSection,
  approvalViewText,
  canAnswerApproval,
  canSendApproval,
  canSendVouch,
  otherApproverIds,
  refusalMessage,
  type AnswerFacts,
  type VouchSendFacts,
} from '../../src/core/approval';
import type { StoredCheck } from '../../src/core/gate';
import { decideGate } from './gateHelper';
import { howText, noteText, securityDescription } from '../../src/core/impersonation';
import { eventLabel, ledgerSummary } from '../../src/core/ledgerText';
import { deniedMessage } from '../../src/core/ownerCheck';
import { DENIED_TITLES, factorStatusLabel, factorTypeLabel } from '../../src/core/panelView';
import { proofSentence, proofStatus } from '../../src/core/proof';
import { approvalEvents, deniedByTypes, DENIED_BY_FACTOR } from '../../src/core/types';
import { buildShortlist, excludedIds, type ShortlistTeam } from '../../src/core/vouch';

const SUBJECT = 'olivia';
const AGENT = 'agent';
const MANAGER = 'max';

function team(n: number, members: string[]): ShortlistTeam {
  return { ari: `ari:cloud:identity::team/t${n}`, name: `Team ${n}`, members };
}

const NONE = {
  subjectAccountId: SUBJECT,
  viewerAccountId: AGENT,
  managerOnFile: MANAGER,
  managerApproverIds: [] as string[],
  callbackAgentIds: [] as string[],
  requestCreatorId: null as string | null,
};

describe('buildShortlist', () => {
  it('excludes the requester, the viewer, the manager, approvers, callback agents and the creator (M)', () => {
    const members = [SUBJECT, AGENT, MANAGER, 'old-mgr', 'cb', 'creator', 'app', 'tess', 'tom'];
    const list = buildShortlist([team(1, members)], {
      ...NONE,
      managerApproverIds: ['old-mgr'],
      callbackAgentIds: ['cb'],
      requestCreatorId: 'creator',
      appAccountId: 'app',
    });
    expect(list.map((c) => c.accountId)).toEqual(['tess', 'tom']);
  });

  it('ranks people by shared teams, then the graph order, and deduplicates', () => {
    const list = buildShortlist(
      [team(1, ['tess', 'tom']), team(2, ['tom', 'uma']), team(3, ['tom', 'tom'])],
      NONE,
    );
    expect(list).toEqual([
      { accountId: 'tom', teamName: 'Team 1', sharedTeams: 3 },
      { accountId: 'tess', teamName: 'Team 1', sharedTeams: 1 },
      { accountId: 'uma', teamName: 'Team 2', sharedTeams: 1 },
    ]);
  });

  it('reads at most 5 teams of 25 members (M)', () => {
    const teams = Array.from({ length: 7 }, (_, t) =>
      team(
        t,
        Array.from({ length: 30 }, (_, i) => `t${t}m${i}`),
      ),
    );
    const list = buildShortlist(teams, NONE);
    expect(list).toHaveLength(5 * 25);
    expect(list.some((c) => c.accountId.startsWith('t5'))).toBe(false);
    expect(list.some((c) => c.accountId.endsWith('m25'))).toBe(false);
  });

  it('ignores empty ids in the exclusions', () => {
    expect(excludedIds({ ...NONE, viewerAccountId: null, requestCreatorId: '' }).size).toBe(2);
  });
});

function vouch(over: Partial<VouchSendFacts> = {}): VouchSendFacts {
  return {
    agentAccountId: AGENT,
    subjectAccountId: SUBJECT,
    pickAccountId: 'tess',
    shortlist: ['tess', 'tom'],
    managerOnFile: MANAGER,
    requestCreatorId: null,
    callbackAgentIds: [],
    otherApproverIds: [],
    checkStatus: 'open',
    factors: [],
    ...over,
  };
}

describe('canSendVouch', () => {
  it('sends to a teammate on the server shortlist, in the first free slot', () => {
    expect(canSendVouch(vouch())).toEqual({ ok: true, approverAccountId: 'tess', slot: 1 });
  });

  it.each([
    ['no pick', { pickAccountId: null }, 'no_pick'],
    ['the subject sending (D23)', { agentAccountId: SUBJECT }, 'self'],
    ['the subject picked', { pickAccountId: SUBJECT, shortlist: [SUBJECT] }, 'approver_is_subject'],
    ['the sender picked', { pickAccountId: AGENT, shortlist: [AGENT] }, 'approver_is_sender'],
    ['a pick not on the shortlist (M)', { pickAccountId: 'eve' }, 'not_on_shortlist'],
    [
      'the manager on file (M)',
      { pickAccountId: MANAGER, shortlist: [MANAGER] },
      'approver_is_manager',
    ],
    ['the creator (M)', { requestCreatorId: 'tess' }, 'approver_is_creator'],
    ['a callback agent (M)', { callbackAgentIds: ['tess'] }, 'approver_is_callback_agent'],
    [
      "another approval's approver (M)",
      { otherApproverIds: ['tess'] },
      'approver_gave_other_factor',
    ],
    ['a closed check', { checkStatus: 'verified' as const }, 'check_verified'],
    [
      'a denied factor',
      { factors: [{ type: 'owner_check', status: 'denied' as const, slot: 1 }] },
      'check_denied',
    ],
    [
      'one waiting',
      { factors: [{ type: 'teammate_vouch', status: 'awaiting_approver' as const, slot: 1 }] },
      'waiting',
    ],
    [
      'one passed',
      { factors: [{ type: 'teammate_vouch', status: 'passed' as const, slot: 1 }] },
      'passed',
    ],
    [
      'both used',
      {
        factors: [
          { type: 'teammate_vouch', status: 'expired' as const, slot: 1 },
          { type: 'teammate_vouch', status: 'void' as const, slot: 2 },
        ],
      },
      'all_used',
    ],
  ])('refuses %s', (_name, over, reason) => {
    const v = canSendVouch(vouch(over));
    expect(v).toMatchObject({ ok: false, reason });
  });

  it('words its refusals for a vouch, not a manager', () => {
    const v = canSendVouch(
      vouch({ factors: [{ type: 'teammate_vouch', status: 'awaiting_approver', slot: 1 }] }),
    );
    expect(v).toMatchObject({ message: 'A vouch request is already waiting for a teammate.' });
    expect(refusalMessage('waiting')).toContain('manager');
  });
});

describe('manager approval and the vouch never share a person (D60)', () => {
  const factors = [
    { type: 'teammate_vouch', status: 'passed' as const, approverAccountId: MANAGER },
    { type: 'teammate_vouch', status: 'expired' as const, approverAccountId: 'tom' },
    { type: 'manager_approval', status: 'awaiting_approver' as const, approverAccountId: 'nina' },
  ];

  it('otherApproverIds counts the other type, waiting or passed only', () => {
    expect(otherApproverIds('manager_approval', factors)).toEqual([MANAGER]);
    expect(otherApproverIds('teammate_vouch', factors)).toEqual(['nina']);
  });

  it('refuses a manager approval to someone already vouching (M)', () => {
    const v = canSendApproval({
      agentAccountId: AGENT,
      subjectAccountId: SUBJECT,
      managerAccountId: MANAGER,
      requestCreatorId: null,
      callbackAgentIds: [],
      demo: false,
      checkStatus: 'open',
      factors: [],
      otherApproverIds: [MANAGER],
    });
    expect(v).toMatchObject({ ok: false, reason: 'approver_gave_other_factor' });
  });
});

function answer(over: Partial<AnswerFacts> = {}, factor: Partial<AnswerFacts['factor']> = {}) {
  return {
    action: 'approve' as const,
    viewerAccountId: 'tess',
    factor: {
      type: 'teammate_vouch',
      status: 'awaiting_approver' as const,
      approverAccountId: 'tess',
      sentByAccountId: AGENT,
      expiresAtMs: null,
      ...factor,
    },
    subjectAccountId: SUBJECT,
    managerOnFile: MANAGER,
    requestCreatorId: null,
    callbackAgentIds: [],
    demo: false,
    checkStatus: 'open' as const,
    nowMs: 1,
    attestations: { spokeDirectly: true, subjectAsked: true },
    ...over,
  };
}

describe('canAnswerApproval for a vouch', () => {
  it('lets the teammate approve, whoever the manager on file is', () => {
    expect(canAnswerApproval(answer())).toEqual({ ok: true });
    expect(canAnswerApproval(answer({ managerOnFile: null }))).toEqual({ ok: true });
  });

  it('only the teammate it was sent to may answer (M)', () => {
    expect(canAnswerApproval(answer({ viewerAccountId: 'eve' }))).toMatchObject({
      reason: 'not_approver',
    });
    expect(canAnswerApproval(answer({ viewerAccountId: 'eve', action: 'reject' }))).toMatchObject({
      reason: 'not_approver',
    });
  });

  it('Reject needs only the approver of a waiting vouch on an open check', () => {
    expect(
      canAnswerApproval(
        answer({ action: 'reject', attestations: { spokeDirectly: false, subjectAsked: false } }),
      ),
    ).toEqual({ ok: true });
  });

  it.each([
    ['the manager on file (M)', { managerOnFile: 'tess' }, 'approver_is_manager'],
    [
      "another approval's approver (M)",
      { otherApproverIds: ['tess'] },
      'approver_gave_other_factor',
    ],
    ['the creator', { requestCreatorId: 'tess' }, 'approver_is_creator'],
    ['a callback agent', { callbackAgentIds: ['tess'] }, 'approver_is_callback_agent'],
    [
      'a missing attestation',
      { attestations: { spokeDirectly: true, subjectAsked: false } },
      'attestation_missing',
    ],
  ])('refuses Approve by %s', (_n, over, reason) => {
    expect(canAnswerApproval(answer(over))).toMatchObject({ ok: false, reason });
  });

  it('has no demo exception (M)', () => {
    expect(canAnswerApproval(answer({ demo: true }, { sentByAccountId: 'tess' }))).toMatchObject({
      reason: 'approver_is_sender',
    });
  });

  it('a manager approval still needs the manager on file (Q3)', () => {
    expect(
      canAnswerApproval(
        answer(
          { viewerAccountId: MANAGER, managerOnFile: 'nina' },
          {
            type: 'manager_approval',
            approverAccountId: MANAGER,
          },
        ),
      ),
    ).toMatchObject({ reason: 'manager_changed' });
  });
});

describe('the section and the portal', () => {
  it('the vouch section never says "no manager"', () => {
    expect(
      approvalSection({
        type: 'teammate_vouch',
        managerOnFile: null,
        viewerAccountId: AGENT,
        demo: false,
        factors: [],
      }).kind,
    ).toBe('ready');
    expect(
      approvalSection({ managerOnFile: null, viewerAccountId: AGENT, demo: false, factors: [] })
        .kind,
    ).toBe('unavailable');
  });

  it('the waiting line names the teammate', () => {
    expect(approvalViewText('waiting', false, 'teammate_vouch')).toBe(
      'Waiting for the teammate to respond.',
    );
    expect(approvalViewText('waiting', false)).toBe('Waiting for the manager to respond.');
  });
});

describe('teammate wording (amendment 3)', () => {
  it('maps the type to its own denial and events', () => {
    expect(DENIED_BY_FACTOR.teammate_vouch).toBe('teammate');
    expect(deniedByTypes(['teammate_vouch'])).toBe('teammate');
    expect(deniedByTypes(['manager_approval', 'teammate_vouch'])).toBe('manager');
    expect(approvalEvents('teammate_vouch')).toEqual({
      approved: 'teammate.approved',
      rejected: 'teammate.rejected',
    });
  });

  it('the note says a teammate rejected it, and names no one', () => {
    const note = noteText({ kind: 'teammate', security: { outcome: 'done', key: 'SEC-4' } });
    expect(note).toBe(
      'Countersign: a teammate asked to vouch for the requester rejected the request.\n' +
        "It can't be completed; cancel it.\n" +
        'Security has been told: SEC-4.',
    );
  });

  it('the security description says how it was reported, with no personal data (M)', () => {
    const lines = securityDescription({
      issueKey: 'ITH-52',
      kind: 'teammate',
      tierLabel: 'Critical',
      atMs: Date.UTC(2026, 11, 14, 9, 30),
      ledgerSeq: 412,
    });
    expect(lines).toContain(
      'How it was reported: a teammate asked to vouch for the requester rejected the request',
    );
    const text = lines.join('\n');
    expect(text).not.toMatch(/@|\b\d{6}:|555|Olivia|Tess|Max/);
    expect(howText('teammate')).not.toContain('manager');
  });

  it('the banner, the table, the panel refusal and the gate say teammate', () => {
    expect(DENIED_TITLES.teammate).toBe(
      'A teammate asked to vouch for the requester rejected this request',
    );
    expect(factorStatusLabel('denied', 'teammate_vouch')).toBe('Teammate rejected');
    expect(factorStatusLabel('passed', 'teammate_vouch')).toBe('Approved');
    expect(factorTypeLabel('teammate_vouch')).toBe('Teammate vouch');
    expect(deniedMessage('teammate')).toContain('teammate');
    const stored: StoredCheck = {
      id: 'c1',
      status: 'denied',
      tier: 'critical',
      passedTypes: [],
      hasDeniedFactor: true,
      deniedTypes: ['teammate_vouch'],
    };
    const d = decideGate({
      gate: 'verified',
      mode: 'enforce',
      issueKey: 'ITH-52',
      storage: { ok: true, classification: { mapped: true }, check: stored },
    });
    expect(d.errorMessage).toBe(
      "Countersign: a teammate asked to vouch for the requester rejected ITH-52, so it can't be completed. Cancel it instead.",
    );
  });

  it('the proof line names the teammate', () => {
    const p = proofSentence({
      status: 'denied',
      tier: 'critical',
      passedTypes: [],
      hasDeniedFactor: true,
      deniedFactorType: 'teammate_vouch',
    });
    expect(p.text).toContain('a teammate asked to vouch for the requester rejected this request');
  });

  it('the ledger labels say teammate', () => {
    expect(eventLabel('teammate_vouch.sent')).toBe('Teammate vouch request sent');
    expect(eventLabel('teammate.approved')).toBe('Teammate vouched for the requester');
    expect(eventLabel('teammate.rejected')).toBe('Teammate rejected the request');
    expect(eventLabel('factor.expired', { type: 'teammate_vouch' })).toBe('Teammate vouch expired');
    expect(eventLabel('approval.refused', { type: 'teammate_vouch' })).toBe(
      'Refused: teammate vouch not allowed',
    );
    expect(eventLabel('approval.refused', { type: 'manager_approval' })).toBe(
      'Refused: manager approval not allowed',
    );
    expect(ledgerSummary('teammate.rejected', { tier: 'critical' })).toBe(
      'Teammate rejected the request: tier critical',
    );
  });

  it('counts as a factor type, but not a strong one', () => {
    const s = proofStatus('high', ['teammate_vouch', 'callback']);
    expect(s.met).toBe(false);
    expect(proofStatus('elevated', ['teammate_vouch', 'callback']).met).toBe(true);
  });
});
