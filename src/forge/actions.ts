// What every agent action on a check shares: the verifier guard (D23), reconcile afterwards
// (D25), and the shape of a refusal. Used by owner checks, manager approvals and the
// "Caller can't sign in" mark.
import { overrideRefusalText } from '../core/override';
import { ASK_OVERRIDE_ACTION, canActAsVerifier } from '../core/verifier';
import type { ActionResponse } from './contracts';
import { canTransitionIssue, JiraError } from './jira';
import { reconcileQuietly } from './reconcile';
import { writeLedger } from './sql/ledger';
import type { Signal } from '../core/types';
import { raiseSignal, type Check } from './sql/records';

export const fail = (message: string): ActionResponse => ({ ok: false, message, tone: 'error' });

/**
 * D59: where an agent action came from. The panel asks Jira as the signed-in agent whether they
 * may work on the request; an agent tool (Rovo action or MCP tool) has already asked through the
 * caller chain (D58) for this one issue, and carries that answer. Either way the same functions
 * and guards run, and only the ledger's `via` differs.
 */
export interface ActionOrigin {
  /** D68: 'demo_setup' is the admin page's demo scenarios, acting as the app. */
  via: 'panel' | 'agent_tool' | 'demo_setup';
  canWork: (issueKey: string) => Promise<boolean>;
}

export const PANEL_ORIGIN: ActionOrigin = {
  via: 'panel',
  canWork: (issueKey) => canTransitionIssue(issueKey),
};

/** The ledger data an action adds for its origin: nothing from the panel, so old shapes stay. */
export function viaData(origin: ActionOrigin): { via?: 'agent_tool' | 'demo_setup' } {
  return origin.via === 'panel' ? {} : { via: origin.via };
}

export const NO_WORK_PERMISSION = 'You need permission to work on this request to do that.';

export function httpStatusOf(error: unknown): number | null {
  return error instanceof JiraError ? error.status : null;
}

/** D23 plus the caller's permission on the issue. Writes the refusal to the ledger. */
export async function guardVerifier(
  check: Check,
  callerId: string | null,
  issueKey: string,
  action: string,
  origin: ActionOrigin = PANEL_ORIGIN,
): Promise<ActionResponse | null> {
  const verdict = canActAsVerifier(callerId, check.subjectAccountId);
  if (!verdict.ok) {
    if (verdict.reason === 'self') {
      // Each refusal is its own event, so the id is unique per attempt (finding 17 exception).
      await writeLedger({
        eventId: `verify.self_refused:${check.id}:${action}:${Date.now()}`,
        checkId: check.id,
        issueId: check.issueId,
        eventType: 'verify.self_refused',
        actorAccountId: callerId,
        data: { action, ...viaData(origin) },
      });
      console.warn(`Self-verification refused check=${check.id} action=${action}`);
      if (action === ASK_OVERRIDE_ACTION) return fail(overrideRefusalText('asker_is_subject'));
    }
    return fail(verdict.message);
  }
  if (!(await origin.canWork(issueKey))) return fail(NO_WORK_PERMISSION);
  return null;
}

/** Runs an agent action, then reconcile with the agent as the actor, even after an error. */
export async function withReconcile<T>(
  check: Check,
  actorAccountId: string | null,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } finally {
    await reconcileQuietly(check.id, { actorAccountId, closeConfirmations: true });
  }
}

/**
 * A signal read again when an agent acts (D42 at send, D41 and the shared number at a callback):
 * raised, never lowered. When it rose, reconcile applies it and the rise is ledgered once as
 * check.rescored:{check}:{signal}.
 */
export async function raiseAndLedger(
  check: Check,
  signal: Signal,
  actorAccountId: string | null,
  nowMs: number,
): Promise<void> {
  if (signal.points <= 0 || !(await raiseSignal(check.id, signal, nowMs))) return;
  const after = await reconcileQuietly(check.id, { actorAccountId });
  if (!after) return;
  await writeLedger({
    eventId: `check.rescored:${check.id}:${signal.key}`,
    checkId: check.id,
    issueId: check.issueId,
    eventType: 'check.rescored',
    actorAccountId,
    data: {
      score: after.check.score,
      tier: after.check.tier,
      previousTier: check.tier,
      reason: signal.reason,
    },
  });
}
