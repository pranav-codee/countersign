// The impersonation response (step 6, D56). Pure: the steps and their ledger ids, what a run
// does next, the internal note, the security request's text, the report rules and the panel's
// Response list. No crypto and no Forge imports: the agent panel imports this module.
import { SETUP_PAGE_NAME } from './adminPages';
import type { JsonObject } from './ledger';
import type { DeniedBy } from './types';

export const IMPERSONATION_LABEL = 'countersign-impersonation';
/** Tries per check: the immediate job plus the sweep's repairs (D25 style). */
export const IMPERSONATION_MAX_TRIES = 3;
export const REASON_MIN = 5;
export const REASON_MAX = 500;
/** Numbers a caller gave, per check. Each only adds risk; the cap bounds what one check holds. */
export const MAX_CALLER_NUMBERS = 5;

/** The label that makes the security request findable, so a retry never creates a second. */
export function secLabel(checkId: string): string {
  return `countersign-sec-${checkId.slice(0, 8)}`;
}

/**
 * The steps, in the order a run takes them. The security request comes before the note, so the
 * note can name it. The link is best effort: it is tried once and never retried.
 */
export const STEPS = ['flag', 'priority', 'security', 'note', 'link'] as const;
export type StepName = (typeof STEPS)[number];
/** The steps that must be resolved before the response is done (the link is best effort). */
export const REQUIRED_STEPS: readonly StepName[] = ['flag', 'priority', 'security', 'note'];

export type StepOutcome = 'done' | 'not_available' | 'not_configured' | 'failed';

const STEP_EVENT: Record<StepName, string> = {
  flag: 'impersonation.flagged',
  priority: 'impersonation.priority',
  security: 'impersonation.security',
  note: 'impersonation.noted',
  link: 'impersonation.linked',
};

/** Deterministic ledger ids (finding 17): a repeated write of the same fact is dropped. */
export const impersonationIds = {
  reported: (checkId: string) => `impersonation.reported:${checkId}`,
  started: (checkId: string, attempt: number) => `impersonation.started:${checkId}:${attempt}`,
  step: (checkId: string, step: StepName) => `${STEP_EVENT[step]}:${checkId}`,
  failed: (checkId: string, step: StepName, attempt: number) =>
    `impersonation.step_failed:${checkId}:${step}:${attempt}`,
  done: (checkId: string) => `impersonation.done:${checkId}`,
  callerNumber: (checkId: string, atMs: number) => `caller_number.recorded:${checkId}:${atMs}`,
};

export function stepEventType(step: StepName): string {
  return STEP_EVENT[step];
}

export interface ResponseEntry {
  eventId: string;
  eventType: string;
  data: JsonObject;
}

function isOutcome(v: unknown): v is StepOutcome {
  return v === 'done' || v === 'not_available' || v === 'not_configured' || v === 'failed';
}

/** What the ledger already says about one check's response. */
export interface RecordedResponse {
  done: JsonObject | null;
  tries: number;
  /** Each step recorded so far, with its outcome and (security) the request key. */
  steps: Map<StepName, { outcome: StepOutcome; key: string | null }>;
}

export function readResponse(checkId: string, entries: readonly ResponseEntry[]): RecordedResponse {
  const steps = new Map<StepName, { outcome: StepOutcome; key: string | null }>();
  let done: JsonObject | null = null;
  let tries = 0;
  for (const e of entries) {
    if (e.eventId === impersonationIds.done(checkId)) done = e.data;
    if (e.eventType === 'impersonation.started') tries += 1;
    for (const step of STEPS) {
      if (e.eventId !== impersonationIds.step(checkId, step)) continue;
      const outcome = isOutcome(e.data.outcome) ? e.data.outcome : 'done';
      const key = typeof e.data.key === 'string' ? e.data.key : null;
      steps.set(step, { outcome, key });
    }
  }
  return { done, tries, steps };
}

export type RunPlan =
  | { kind: 'finished' }
  | { kind: 'gave_up'; tries: number }
  | { kind: 'run'; attempt: number; last: boolean };

/** Whether a run should start, and which try it is. */
export function planRun(recorded: RecordedResponse): RunPlan {
  if (recorded.done) return { kind: 'finished' };
  if (recorded.tries >= IMPERSONATION_MAX_TRIES) return { kind: 'gave_up', tries: recorded.tries };
  const attempt = recorded.tries + 1;
  return { kind: 'run', attempt, last: attempt >= IMPERSONATION_MAX_TRIES };
}

/** True when every required step has an outcome, so the response can be marked done. */
export function requiredResolved(steps: RecordedResponse['steps']): boolean {
  return REQUIRED_STEPS.every((s) => steps.has(s));
}

/** The done entry's outcomes: a step with no outcome by then failed. */
export function doneOutcomes(
  steps: RecordedResponse['steps'],
  numbersRemembered: number | null,
): Record<StepName | 'number', StepOutcome> {
  const out = {} as Record<StepName | 'number', StepOutcome>;
  for (const s of STEPS) out[s] = steps.get(s)?.outcome ?? 'failed';
  out.number =
    numbersRemembered === null ? 'failed' : numbersRemembered > 0 ? 'done' : 'not_available';
  return out;
}

// ---------- the note and the security request ----------

/** How the denial was made, for the note and the security request. Never names anyone. */
const HOW: Record<DeniedBy, string> = {
  owner: 'the person it is for chose "This wasn\'t me" on an owner check',
  manager: 'the manager on file rejected a manager approval',
  teammate: 'a teammate asked to vouch for the requester rejected the request',
  callback: "the person said on a callback to their number on file that they didn't ask for it",
  report: 'an agent reported it as a possible impersonation',
};

export function howText(kind: DeniedBy): string {
  return HOW[kind];
}

export type SecurityResult =
  { outcome: 'done'; key: string } | { outcome: 'not_configured' } | { outcome: 'failed' };

export const LOCKED_BEFORE_TEXT =
  'The check was locked after repeated wrong codes before it was reported.';

function securitySentence(security: SecurityResult): string {
  switch (security.outcome) {
    case 'done':
      return `Security has been told: ${security.key}.`;
    case 'not_configured':
      return `No security project is set on ${SETUP_PAGE_NAME}, so tell your security team yourself.`;
    case 'failed':
      return "Countersign couldn't open a security request; tell your security team.";
  }
}

/**
 * The internal note on the request (never public). An agent's report opens with the fixed
 * sentence and the agent's reason, and never names the agent: Jira's history and the ledger
 * show who acted.
 */
export function noteText(input: {
  kind: DeniedBy;
  security: SecurityResult;
  reason?: string | null;
  lockedBefore?: boolean;
}): string {
  const lines: string[] = [];
  if (input.kind === 'report') {
    lines.push('An agent reported this request as a possible impersonation.');
    const reason = input.reason?.trim();
    lines.push(reason ? `Reason: ${reason}` : 'Reason: not available.');
    if (input.lockedBefore) lines.push(LOCKED_BEFORE_TEXT);
  } else {
    lines.push(`Countersign: ${HOW[input.kind]}.`);
  }
  lines.push("It can't be completed; cancel it.");
  lines.push(securitySentence(input.security));
  return lines.join('\n');
}

export function securitySummary(issueKey: string): string {
  return `Countersign: possible impersonation on ${issueKey}`;
}

/**
 * The security request's description, as lines (one paragraph each). Decision 8: no names,
 * emails or numbers; only the request key, how it was reported, the tier, the time and the
 * ledger entry.
 */
export function securityDescription(input: {
  issueKey: string;
  kind: DeniedBy;
  tierLabel: string;
  atMs: number;
  ledgerSeq: number | null;
}): string[] {
  return [
    `Countersign stopped ${input.issueKey} as a possible impersonation.`,
    `Request: ${input.issueKey} (linked to this issue)`,
    `How it was reported: ${HOW[input.kind]}`,
    `Tier: ${input.tierLabel}`,
    `Time: ${new Date(input.atMs).toISOString().replace('T', ' ').slice(0, 16)} UTC`,
    `Ledger entry: ${input.ledgerSeq === null ? 'see the request' : `#${input.ledgerSeq}`}`,
    'Countersign puts no names, emails or phone numbers here. Open the request for the details.',
  ];
}

// ---------- Report impersonation ----------

export type ReportRefusal = 'done' | 'reason_length' | 'already_denied' | 'withdrawn';

export const REPORT_REFUSALS: Record<ReportRefusal, string> = {
  done: 'This request is already completed.',
  reason_length: `Give a reason of ${REASON_MIN} to ${REASON_MAX} characters.`,
  already_denied: 'This request is already reported as a possible impersonation.',
  withdrawn: 'The check was withdrawn.',
};

/**
 * Who may report is checked by the caller (anyone who can work the request; decision 4). Open,
 * verified and locked checks can be reported (a report only adds risk; on a verified check it
 * reopens the gate). The reason is measured after trimming.
 */
export function canReport(input: {
  requestDone: boolean;
  checkStatus: string;
  reason: unknown;
}): { ok: true; reason: string } | { ok: false; refusal: ReportRefusal; message: string } {
  const refuse = (refusal: ReportRefusal) => ({
    ok: false as const,
    refusal,
    message: REPORT_REFUSALS[refusal],
  });
  if (input.requestDone) return refuse('done');
  if (input.checkStatus === 'denied') return refuse('already_denied');
  if (input.checkStatus === 'withdrawn') return refuse('withdrawn');
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) return refuse('reason_length');
  return { ok: true, reason };
}

export const REPORTED_TEXT =
  'Reported. The request is now Critical and can only be cancelled. Countersign is flagging it and telling security.';

// ---------- the caller's number ----------

export const CALLER_NUMBER_TEXT = {
  saved: 'Number recorded. Countersign keeps only a keyed hash of it.',
  duplicate: 'That number is already recorded on this request.',
  cap: `This request already has ${MAX_CALLER_NUMBERS} numbers recorded.`,
  notOpen: 'A number can only be recorded while the check is open.',
} as const;

// ---------- the panel's Response list ----------

export interface ResponseItem {
  step: StepName | 'number';
  text: string;
  /** The security request's key, for a link. */
  key?: string;
}

export interface ResponseView {
  state: 'in_progress' | 'done' | 'none';
  items: ResponseItem[];
}

/** How long a denial with no response entries yet still reads as "in progress". */
export const RESPONSE_PENDING_MS = 2 * 60 * 60 * 1000;

const STEP_TEXT: Record<StepName, Partial<Record<StepOutcome, string>> & { pending: string }> = {
  flag: { done: 'Flagged', failed: "The request couldn't be flagged", pending: 'Flag: pending' },
  priority: {
    done: 'Priority raised',
    not_available: "Priority can't be changed on this request",
    failed: "Priority couldn't be raised",
    pending: 'Priority: pending',
  },
  security: {
    done: 'Security request opened',
    not_configured: `No security project is set on ${SETUP_PAGE_NAME}`,
    failed: "The security request couldn't be opened",
    pending: 'Security request: pending',
  },
  note: {
    done: 'Internal note added',
    failed: "The internal note couldn't be added",
    pending: 'Internal note: pending',
  },
  link: {
    done: 'Security request linked to this request',
    failed: "The security request couldn't be linked (best effort)",
    not_available: '',
    pending: '',
  },
};

/**
 * The Response list under the red banner, from the check's ledger entries. A denial with no
 * entries yet is "in progress" for two hours; after that, none was recorded (a denial from before
 * step 6, or a lost job the sweep didn't repair).
 */
export function responseView(input: {
  checkId: string;
  entries: readonly ResponseEntry[];
  deniedAtMs: number;
  nowMs: number;
}): ResponseView {
  const recorded = readResponse(input.checkId, input.entries);
  const started = recorded.tries > 0 || recorded.steps.size > 0 || recorded.done !== null;
  if (!started) {
    return {
      state: input.nowMs - input.deniedAtMs < RESPONSE_PENDING_MS ? 'in_progress' : 'none',
      items: [],
    };
  }
  const items: ResponseItem[] = [];
  for (const step of STEPS) {
    const got = recorded.steps.get(step);
    if (step === 'security' && got?.outcome === 'done' && got.key) {
      items.push({ step, text: `Security request ${got.key}`, key: got.key });
      continue;
    }
    const text = got ? STEP_TEXT[step][got.outcome] : STEP_TEXT[step].pending;
    if (text) items.push({ step, text });
  }
  const numbers = recorded.done?.outcomes;
  const numberOutcome =
    typeof numbers === 'object' && numbers !== null && !Array.isArray(numbers)
      ? (numbers as JsonObject).number
      : undefined;
  if (numberOutcome === 'done') items.push({ step: 'number', text: "Caller's number remembered" });
  else if (numberOutcome !== undefined) items.push({ step: 'number', text: 'No number recorded' });
  return { state: recorded.done ? 'done' : 'in_progress', items };
}
