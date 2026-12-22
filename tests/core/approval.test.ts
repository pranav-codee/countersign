import { describe, expect, it } from 'vitest';
import {
  approvalAction,
  approvalQuestion,
  approvalRequestText,
  approvalSection,
  approvalView,
  approvalViewText,
  canAnswerApproval,
  canSendApproval,
  customerRoleRefusalMessage,
  isStaleRefusal,
  MAX_APPROVALS_PER_TYPE,
  NO_MANAGER_MESSAGE,
  nextApprovalSlot,
  type AnswerFacts,
  type ApprovalFactorFacts,
  type SendFacts,
} from '../../src/core/approval';
import type { FactorStatus } from '../../src/core/types';

const send = (over: Partial<SendFacts> = {}): SendFacts => ({
  agentAccountId: 'agent',
  subjectAccountId: 'olivia',
  managerAccountId: 'max',
  requestCreatorId: 'olivia',
  callbackAgentIds: [],
  demo: false,
  checkStatus: 'open',
  factors: [],
  ...over,
});

const approval = (status: FactorStatus, slot: number | null = 1): ApprovalFactorFacts => ({
  type: 'manager_approval',
  status,
  slot,
});

describe('canSendApproval: the separation rules (STEP4-PLAN 5.2)', () => {
  it('sends to the manager on file, in slot 1', () => {
    expect(canSendApproval(send())).toEqual({ ok: true, approverAccountId: 'max', slot: 1 });
  });

  it.each([
    ['no caller', { agentAccountId: null }, 'no_caller'],
    ['no subject', { subjectAccountId: null }, 'no_subject'],
    ['the agent is the subject (D23)', { agentAccountId: 'olivia' }, 'self'],
    ['no manager on file (D35)', { managerAccountId: null }, 'no_manager'],
    [
      'the manager is the subject',
      { managerAccountId: 'olivia', agentAccountId: 'a2' },
      'approver_is_subject',
    ],
    ['the manager is the agent sending it (D34)', { agentAccountId: 'max' }, 'approver_is_sender'],
    ['the manager raised the request (Q2)', { requestCreatorId: 'max' }, 'approver_is_creator'],
    [
      'the manager recorded a callback',
      { callbackAgentIds: ['max'] },
      'approver_is_callback_agent',
    ],
    ['a verified check', { checkStatus: 'verified' }, 'check_verified'],
    ['a denied check', { checkStatus: 'denied' }, 'check_denied'],
    ['a locked check', { checkStatus: 'locked' }, 'check_locked'],
    ['a withdrawn check', { checkStatus: 'withdrawn' }, 'check_withdrawn'],
  ] as const)('refuses when %s', (_name, over, reason) => {
    const v = canSendApproval(send(over as Partial<SendFacts>));
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.reason).toBe(reason);
      expect(v.message.length).toBeGreaterThan(10);
    }
  });

  it('treats a denied factor as a denied check before the row catches up', () => {
    const v = canSendApproval(
      send({ factors: [{ type: 'owner_check', status: 'denied', slot: null }] }),
    );
    expect(v).toMatchObject({ ok: false, reason: 'check_denied' });
  });

  it('relaxes only the agent, creator and callback rules on a demo check (D23-demo)', () => {
    expect(canSendApproval(send({ demo: true, agentAccountId: 'max' })).ok).toBe(true);
    expect(canSendApproval(send({ demo: true, requestCreatorId: 'max' })).ok).toBe(true);
    expect(canSendApproval(send({ demo: true, callbackAgentIds: ['max'] })).ok).toBe(true);
    // Never relaxed: the subject, a missing manager, the manager being the subject.
    expect(canSendApproval(send({ demo: true, agentAccountId: 'olivia' }))).toMatchObject({
      reason: 'self',
    });
    expect(canSendApproval(send({ demo: true, managerAccountId: null }))).toMatchObject({
      reason: 'no_manager',
    });
    expect(
      canSendApproval(send({ demo: true, managerAccountId: 'olivia', agentAccountId: 'a2' })),
    ).toMatchObject({ reason: 'approver_is_subject' });
  });

  it('allows one waiting at a time, none after a pass, and at most two', () => {
    expect(canSendApproval(send({ factors: [approval('awaiting_approver')] }))).toMatchObject({
      reason: 'waiting',
    });
    expect(canSendApproval(send({ factors: [approval('passed')] }))).toMatchObject({
      reason: 'passed',
    });
    expect(canSendApproval(send({ factors: [approval('expired', 1)] }))).toMatchObject({
      ok: true,
      slot: 2,
    });
    expect(
      canSendApproval(send({ factors: [approval('expired', 1), approval('void', 2)] })),
    ).toMatchObject({ reason: 'all_used' });
  });

  it('does not count a failed send, whose slot was released', () => {
    expect(
      canSendApproval(send({ factors: [approval('void', null), approval('expired', 1)] })),
    ).toMatchObject({ ok: true, slot: 2 });
    expect(nextApprovalSlot('manager_approval', [approval('void', null)])).toBe(1);
  });

  it('counts slots per type: owner checks never use one', () => {
    const owner: ApprovalFactorFacts = { type: 'owner_check', status: 'expired', slot: null };
    expect(nextApprovalSlot('manager_approval', [owner, owner])).toBe(1);
    expect(MAX_APPROVALS_PER_TYPE).toBe(2);
  });

  it('says how to add a manager, without promising what this build lacks (D35)', () => {
    expect(NO_MANAGER_MESSAGE).toContain(
      "Countersign's Configure page (Administration, Connected apps), under Directory",
    );
    expect(NO_MANAGER_MESSAGE.toLowerCase()).not.toContain('break');
  });
});

const answer = (over: Partial<AnswerFacts> = {}): AnswerFacts => ({
  action: 'approve',
  viewerAccountId: 'max',
  factor: {
    type: 'manager_approval',
    status: 'awaiting_approver',
    approverAccountId: 'max',
    sentByAccountId: 'agent',
    expiresAtMs: 2_000,
    ...over.factor,
  },
  subjectAccountId: 'olivia',
  managerOnFile: 'max',
  requestCreatorId: 'olivia',
  callbackAgentIds: [],
  demo: false,
  checkStatus: 'open',
  nowMs: 1_000,
  attestations: { spokeDirectly: true, subjectAsked: true },
  ...over,
  ...(over.factor ? { factor: { ...answer().factor, ...over.factor } } : {}),
});

describe('canAnswerApproval (STEP4-PLAN 5.4)', () => {
  it('lets the approver approve with both attestations', () => {
    expect(canAnswerApproval(answer())).toEqual({ ok: true });
  });

  it.each([
    ['an owner check', { factor: { type: 'owner_check' } }, 'not_approval'],
    ['someone else', { viewerAccountId: 'nina' }, 'not_approver'],
    ['no viewer', { viewerAccountId: null }, 'not_approver'],
    ['an answered approval', { factor: { status: 'passed' } }, 'not_waiting'],
    ['a closed check', { checkStatus: 'verified' }, 'check_closed'],
    ['after its deadline', { nowMs: 3_000 }, 'expired'],
    ['a changed manager (Q3)', { managerOnFile: 'nina' }, 'manager_changed'],
    ['no manager any more', { managerOnFile: null }, 'manager_changed'],
    [
      'one attestation missing',
      { attestations: { spokeDirectly: true, subjectAsked: false } },
      'attestation_missing',
    ],
    [
      'the other attestation missing',
      { attestations: { spokeDirectly: false, subjectAsked: true } },
      'attestation_missing',
    ],
    ['the approver sent it', { factor: { sentByAccountId: 'max' } }, 'approver_is_sender'],
    ['the approver raised the request', { requestCreatorId: 'max' }, 'approver_is_creator'],
    [
      'the approver recorded a callback',
      { callbackAgentIds: ['max'] },
      'approver_is_callback_agent',
    ],
  ] as const)('refuses Approve for %s', (_n, over, reason) => {
    const v = canAnswerApproval(answer(over as Partial<AnswerFacts>));
    expect(v).toMatchObject({ ok: false, reason });
  });

  it('never trusts anything but a literal true for an attestation', () => {
    const v = canAnswerApproval(
      answer({
        attestations: { spokeDirectly: 'yes' as unknown as boolean, subjectAsked: true },
      }),
    );
    expect(v).toMatchObject({ ok: false, reason: 'attestation_missing' });
  });

  it('lets the approver reject without attestations or the separation rules', () => {
    expect(
      canAnswerApproval(
        answer({
          action: 'reject',
          attestations: { spokeDirectly: false, subjectAsked: false },
          requestCreatorId: 'max',
        }),
      ),
    ).toEqual({ ok: true });
    expect(canAnswerApproval(answer({ action: 'reject', viewerAccountId: 'nina' }))).toMatchObject({
      reason: 'not_approver',
    });
  });

  it('relaxes the separation rules on a demo check only', () => {
    expect(canAnswerApproval(answer({ demo: true, requestCreatorId: 'max' }))).toEqual({
      ok: true,
    });
    expect(
      canAnswerApproval(
        answer({ demo: true, factor: { sentByAccountId: 'max' } } as Partial<AnswerFacts>),
      ),
    ).toEqual({ ok: true });
  });

  it('ledgers every refusal but a stale page', () => {
    expect(isStaleRefusal('not_waiting')).toBe(true);
    expect(isStaleRefusal('expired')).toBe(true);
    expect(isStaleRefusal('not_approver')).toBe(false);
    expect(isStaleRefusal('manager_changed')).toBe(false);
  });
});

describe('approvalView', () => {
  const view = (over: Partial<Parameters<typeof approvalView>[0]> = {}) =>
    approvalView({
      viewerAccountId: 'max',
      approverAccountId: 'max',
      factorStatus: 'awaiting_approver',
      checkStatus: 'open',
      expiresAtMs: 2_000,
      nowMs: 1_000,
      ...over,
    });

  it('shows the question only to the approver while it waits', () => {
    expect(view()).toBe('approve');
    expect(view({ viewerAccountId: 'olivia' })).toBe('waiting');
    expect(view({ viewerAccountId: null })).toBe('waiting');
  });

  it('gives each finished state its own view', () => {
    expect(view({ factorStatus: 'passed' })).toBe('done_approved');
    expect(view({ factorStatus: 'denied' })).toBe('done_rejected');
    expect(view({ factorStatus: 'expired' })).toBe('expired');
    expect(view({ factorStatus: 'void' })).toBe('void');
    expect(view({ nowMs: 3_000 })).toBe('expired');
    expect(view({ checkStatus: 'withdrawn' })).toBe('closed');
  });

  it('tells anyone else only that it is closed', () => {
    expect(view({ viewerAccountId: 'olivia', factorStatus: 'passed' })).toBe('closed');
    expect(approvalViewText('closed', false)).toBe('This check is closed.');
    expect(approvalViewText('closed', true)).toBe('This request is closed.');
    expect(approvalViewText('done_rejected', true)).toBe("Thanks, we've stopped this request.");
  });
});

describe('wording', () => {
  it('puts no names in the Jira request (D34)', () => {
    const t = approvalRequestText('ITH-52');
    expect(t.summary).toBe('Countersign: your approval is needed (ITH-52)');
    expect(t.field).toContain('help center');
    expect(JSON.stringify(t)).not.toMatch(/Olivia|manager of/);
  });

  it('asks the manager about the person, by name, over a trusted channel', () => {
    const q = approvalQuestion({
      type: 'manager_approval',
      subjectName: 'Olivia Owner',
      category: 'authentication_reset',
      requestKey: 'ITH-52',
    });
    expect(q.heading).toBe('Approve a help-desk request for Olivia Owner?');
    expect(q.body).toContain("reset Olivia Owner's password or MFA (request ITH-52)");
    expect(q.body).toContain("Don't use a number the caller gave you.");
    expect(q.spokeDirectly).toBe('I spoke to Olivia Owner myself, over a channel I trust.');
    expect(q.subjectAsked).toBe('Olivia Owner told me they asked the help desk for this.');
  });

  it('a teammate is asked to vouch, with the rest unchanged; the manager never sees it', () => {
    const facts = {
      subjectName: 'Olivia Owner',
      category: 'authentication_reset' as const,
      requestKey: 'ITH-52',
    };
    const manager = approvalQuestion({ type: 'manager_approval', ...facts });
    const teammate = approvalQuestion({ type: 'teammate_vouch', ...facts });
    expect(teammate.body).toBe(
      "You're on a team with Olivia Owner, so the help desk asked you to vouch for them. " +
        manager.body,
    );
    expect(teammate.body).toContain('over a channel you already trust');
    expect(teammate.body).toContain("Don't use a number the caller gave you.");
    expect(manager.body).not.toMatch(/vouch|on a team/);
    expect(manager.body.startsWith('The help desk has a request')).toBe(true);
    const hidden = approvalQuestion({ type: 'teammate_vouch', ...facts, subjectName: null });
    expect(hidden.body.startsWith("You're on a team with this person,")).toBe(true);
  });

  it('still reads well when the name is hidden', () => {
    const q = approvalQuestion({
      type: 'manager_approval',
      subjectName: null,
      category: 'access_grant',
      requestKey: 'ITH-1',
    });
    expect(q.heading).toBe('Approve a help-desk request for your team member?');
    expect(q.spokeDirectly).toBe('I spoke to them myself, over a channel I trust.');
    expect(q.subjectAsked).toBe('They told me they asked the help desk for this.');
  });

  it('describes every category in the third person', () => {
    for (const c of [
      'authentication_reset',
      'access_grant',
      'device_change',
      'money_movement',
      'other',
    ] as const) {
      expect(approvalAction(c, 'Olivia')).toContain('Olivia');
      expect(approvalAction(c, 'Olivia')).not.toContain('your');
    }
  });
});

describe('customerRoleRefusalMessage (D53)', () => {
  const BASE =
    "Jira won't let Countersign raise a request for the manager on file: they need the Jira " +
    'Service Management customer role, which only an org admin can grant. Ask an admin to grant ' +
    "it, then send again. This attempt doesn't count as one of the two.";

  it('says who can fix it, and that the attempt is free, without the callback', () => {
    const text = customerRoleRefusalMessage(false);
    expect(text).toBe(BASE);
    expect(text).not.toMatch(/callback/i);
  });

  it('offers the callback only when this build has it', () => {
    expect(customerRoleRefusalMessage(true)).toBe(`${BASE} Meanwhile, use the callback.`);
  });

  it('names no one', () => {
    expect(customerRoleRefusalMessage(true)).not.toMatch(/Max|Olivia|@/);
  });
});

describe('approvalSection (the agent panel, STEP4-PLAN 6)', () => {
  const f = (id: string, status: FactorStatus, slot: number | null, createdAtMs = 1) => ({
    id,
    type: 'manager_approval',
    status,
    slot,
    createdAtMs,
  });
  const section = (over: Partial<Parameters<typeof approvalSection>[0]> = {}) =>
    approvalSection({
      managerOnFile: 'max',
      viewerAccountId: 'agent',
      demo: false,
      factors: [],
      ...over,
    });

  it('is unavailable without a manager, and says so to the manager on file', () => {
    expect(section({ managerOnFile: null }).kind).toBe('unavailable');
    expect(section({ viewerAccountId: 'max' }).kind).toBe('viewer_is_manager');
    expect(section({ viewerAccountId: 'max', demo: true }).kind).toBe('ready');
  });

  it('follows one approval through its states', () => {
    expect(section().kind).toBe('ready');
    expect(section({ factors: [f('a', 'awaiting_approver', 1)] })).toMatchObject({
      kind: 'waiting',
      factorId: 'a',
    });
    expect(section({ factors: [f('a', 'passed', 1)] }).kind).toBe('approved');
    expect(section({ factors: [f('a', 'denied', 1)] }).kind).toBe('rejected');
    expect(section({ factors: [f('a', 'expired', 1)] })).toMatchObject({
      kind: 'retry',
      ended: 'expired',
      used: 1,
    });
    expect(section({ factors: [f('a', 'void', 1)] })).toMatchObject({
      kind: 'retry',
      ended: 'cancelled',
    });
    expect(section({ factors: [f('a', 'expired', 1), f('b', 'void', 2, 2)] }).kind).toBe(
      'all_used',
    );
  });

  it('does not count a failed send', () => {
    expect(section({ factors: [f('a', 'void', null)] })).toMatchObject({ kind: 'ready', used: 0 });
  });
});
