// Phase 3: the Rovo actions, also exposed as MCP tools (PHASE3-PLAN 4.2; D58, D59). Every tool:
//   - takes the caller only from the function context, never from an input;
//   - a write acts on the request from the action's Jira context, else on a valid `issueKey`
//     input, and refuses when the two differ (audit C11); a read answers for the named one first;
//   - checks the caller may see (read) or work on (write) the request before anything else;
//   - calls the same server functions as the panel, with the same guards;
//   - returns nothing that holds a code, a phone number, an email or another person's id.
// No tool enters a code, approves, verifies, withdraws or overrides.
import {
  namesAnotherRequest,
  parseStartFactor,
  resolveIssueKey,
  TOOL_TEXT,
  toolRefusal,
  toolResult,
  toolRisk,
  toolStatusForCheck,
  toolStatusForState,
  type ToolCheckFacts,
  type ToolKind,
  type ToolRefusal,
  type ToolResult,
  type ToolRisk,
  type ToolStatus,
} from '../core/agentTools';
import { type ActionOrigin } from './actions';
import { isFailure, type ActionResponse } from './contracts';
import { sendManagerApproval } from './approval';
import { reportImpersonation } from './impersonation';
import { startOwnerCheck } from './ownerCheck';
import { UPGRADE_PENDING_ACTION_TEXT } from '../core/panelView';
import { DEFAULT_PROOF_HOURS } from '../core/proofLife';
import { asId } from '../core/util';
import { checkCallerAccess } from './callerAccess';
import { lookupIssueAsApp } from './jira';
import { getPolicy } from './kvs/store';
import { panelState } from './resolvers/agent';
import { isUpgradePending } from './schema';
import { describeError } from './sql/db';
import type { PanelState } from './contracts';
import { lockdownOn } from './lockdown';

type Json = Record<string, unknown>;

function record(value: unknown): Json {
  return typeof value === 'object' && value !== null ? (value as Json) : {};
}

/**
 * The person chatting. Forge puts it in context.principal.accountId (Function arguments page);
 * the Action page says context carries accountId, so that is read too. Never from the payload.
 */
export function callerFromActionContext(context: unknown): string | null {
  const c = record(context);
  return asId(record(c.principal).accountId) ?? asId(c.accountId);
}

/** The issue key the platform put in the payload's context (issue view), if any. */
export function contextIssueKey(payload: unknown): unknown {
  return record(record(record(payload).context).jira).issueKey;
}

export interface ToolCall {
  caller: string;
  issue: { id: string; key: string };
  /** D59: the write paths' permission check, answered by the caller chain for this issue only. */
  origin: ActionOrigin;
}

/** Identity, then the key, then the issue, then the caller check. */
export async function prepareToolCall(
  tool: string,
  kind: ToolKind,
  payload: unknown,
  context: unknown,
): Promise<ToolCall | ToolRefusal> {
  const caller = callerFromActionContext(context);
  if (!caller) {
    console.warn(`Agent tool refused: no caller in context tool=${tool}`);
    return toolRefusal(TOOL_TEXT.noCaller);
  }
  const open = contextIssueKey(payload);
  const named = record(payload).issueKey;
  if (kind === 'write' && namesAnotherRequest(open, named)) {
    console.warn(`Agent tool refused: another request named tool=${tool}`);
    return toolRefusal(TOOL_TEXT.otherRequest);
  }
  // A read answers for the request that was named; its answer always carries the key.
  const key = kind === 'read' ? resolveIssueKey(named, open) : resolveIssueKey(open, named);
  if (!key) return toolRefusal(TOOL_TEXT.badKey);
  const issue = await lookupIssueAsApp(key);
  const refusedText = kind === 'read' ? TOOL_TEXT.notVisible : TOOL_TEXT.notAllowed;
  // A missing issue and one the caller can't reach get the same answer.
  if (!issue) return toolRefusal(refusedText);
  const access = await checkCallerAccess(tool, kind, caller, issue);
  if (access.path === 'refused') return toolRefusal(TOOL_TEXT.usePanel);
  if (!access.allowed) return toolRefusal(refusedText);
  const origin: ActionOrigin = {
    via: 'agent_tool',
    // Only the issue the chain just answered for, and only a write tool's answer counts.
    canWork: (key) => Promise.resolve(kind === 'write' && key === issue.key),
  };
  return { caller, issue, origin };
}

export function isRefusal(value: unknown): value is ToolRefusal {
  return typeof value === 'object' && value !== null && (value as Json).ok === false;
}

/** Runs one tool: prepare, then the body; any failure becomes a refusal the agent can relay. */
export async function runTool<T>(
  tool: string,
  kind: ToolKind,
  payload: unknown,
  context: unknown,
  body: (call: ToolCall) => Promise<T | ToolRefusal>,
): Promise<T | ToolRefusal> {
  const started = Date.now();
  try {
    const prepared = await prepareToolCall(tool, kind, payload, context);
    if (isRefusal(prepared)) {
      console.log(`Agent tool tool=${tool} outcome=refused ms=${Date.now() - started}`);
      return prepared;
    }
    const out = await body(prepared);
    console.log(
      `Agent tool tool=${tool} issue=${prepared.issue.id} outcome=${isRefusal(out) ? 'refused' : 'ok'} ms=${Date.now() - started}`,
    );
    return out;
  } catch (error) {
    if (await isUpgradePending(error)) {
      console.warn(`Agent tool tool=${tool} refused: database upgrade pending`);
      return toolRefusal(UPGRADE_PENDING_ACTION_TEXT);
    }
    console.error(
      `Agent tool tool=${tool} failed ms=${Date.now() - started}: ${describeError(error)}`,
    );
    return toolRefusal('Countersign hit an error. Try again, or use the Countersign panel.');
  }
}

type CheckState = Extract<PanelState, { kind: 'check' }>;

/** The facts get-status needs, read off the panel's state. People and numbers stay behind. */
export function toolFacts(state: CheckState, lockdown: boolean): ToolCheckFacts {
  return {
    status: state.check.status,
    tier: state.check.tier,
    score: state.check.score,
    demo: state.check.demo,
    proofMet: state.proof.met,
    proofBlock: state.proofLife?.block ?? null,
    proofHours: state.proofLife?.hours ?? DEFAULT_PROOF_HOURS,
    proofRequired: state.proof.required,
    proofMissing: state.proof.missing,
    proofSentence: state.proof.sentence,
    passedTypes: state.factors.filter((f) => f.status === 'passed').map((f) => f.type),
    waitingTypes: state.factors
      .filter((f) => f.status === 'awaiting_owner' || f.status === 'awaiting_approver')
      .map((f) => f.type),
    startAllowed: state.start.allowed,
    codeAllowed: state.code.allowed,
    requestDone: state.request.done,
    deniedBy: state.deniedBy,
    lockdown,
    overridden: state.override?.used != null,
  };
}

function statusFrom(
  issueKey: string,
  mode: 'monitor' | 'enforce',
  state: PanelState,
  lockdown: boolean,
): ToolStatus {
  if (state.kind === 'check') {
    return toolStatusForCheck(issueKey, mode, toolFacts(state, lockdown));
  }
  return toolStatusForState(issueKey, mode, state.kind);
}

/** get-status (GET): whether the request is verified, and the next step. */
export function getStatusAction(
  payload: unknown,
  context: unknown,
): Promise<ToolStatus | ToolRefusal> {
  return runTool('get-status', 'read', payload, context, async ({ caller, issue }) => {
    const policy = await getPolicy();
    // The panel's own read: reconcile runs first, exactly as on a panel load.
    const state = await panelState(issue, caller, policy);
    return statusFrom(issue.key, policy.mode, state, await lockdownOn(Date.now()));
  });
}

/** explain-risk (GET): every signal with its points and the panel's reason text. */
export function explainRiskAction(
  payload: unknown,
  context: unknown,
): Promise<ToolRisk | ToolStatus | ToolRefusal> {
  return runTool('explain-risk', 'read', payload, context, async ({ caller, issue }) => {
    const policy = await getPolicy();
    const state = await panelState(issue, caller, policy);
    if (state.kind !== 'check') return toolStatusForState(issue.key, policy.mode, state.kind);
    return toolRisk(issue.key, state.check.tier, state.check.score, state.signals);
  });
}

function fromAction(issueKey: string, r: ActionResponse): ToolResult {
  return isFailure(r)
    ? toolResult(issueKey, false, r.error)
    : toolResult(issueKey, r.ok, r.message);
}

/**
 * start-check (CREATE): sends the owner check (default) or a manager approval, through the
 * panel's functions and guards (D23, permission, a finished request, the send limits). The
 * actor is the person chatting; the ledger says via agent_tool.
 */
export function startCheckAction(
  payload: unknown,
  context: unknown,
): Promise<ToolResult | ToolRefusal> {
  return runTool('start-check', 'write', payload, context, async ({ caller, issue, origin }) => {
    const factor = parseStartFactor(record(payload).factor);
    if (!factor.ok) return toolRefusal(factor.message);
    const r =
      factor.factor === 'manager_approval'
        ? await sendManagerApproval(issue, caller, origin)
        : await startOwnerCheck(issue, caller, origin);
    return fromAction(issue.key, r);
  });
}

/**
 * report-impersonation (CREATE): the panel's Report impersonation, same checks (reason 5 to 500
 * characters, not on a finished request). It only adds risk. The reason waits in KVS for the
 * internal note; the ledger keeps its length only.
 */
export function reportImpersonationAction(
  payload: unknown,
  context: unknown,
): Promise<ToolResult | ToolRefusal> {
  return runTool(
    'report-impersonation',
    'write',
    payload,
    context,
    async ({ caller, issue, origin }) =>
      fromAction(
        issue.key,
        await reportImpersonation(issue, caller, record(payload).reason, origin),
      ),
  );
}
