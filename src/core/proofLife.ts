// How long a verified check stays good, and what spoils it (D81, D82; audit C1, C2, C32). Pure: the
// gate, the panel and the agent tools all ask proofBlock, so they can never disagree. A spoiled
// proof can't be renewed on the same request: the way forward is a new request, or, for a change,
// changing it back.
import { SETUP_PAGE_NAME } from './adminPages';

export const DEFAULT_PROOF_HOURS = 72;
export const MIN_PROOF_HOURS = 1;
export const MAX_PROOF_HOURS = 720;

const HOUR_MS = 3_600_000;

/** A whole number of hours in range, else the default. */
export function normaliseProofHours(value: unknown): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' &&
    Number.isInteger(n) &&
    n >= MIN_PROOF_HOURS &&
    n <= MAX_PROOF_HOURS
    ? n
    : DEFAULT_PROOF_HOURS;
}

/** What storage says about a verified check since its proof was given. */
export interface PassMarks {
  /** When its newest factor passed. Null counts as too old. */
  lastPassedAtMs: number | null;
  /** The reporter isn't the verified person now. */
  reporterChanged: boolean;
  /** The request moved to another sensitive type after someone had answered. */
  typeChanged: boolean;
}

export type ProofBlock = 'reporter' | 'type' | 'expired';

export function proofValidUntilMs(lastPassedAtMs: number, proofHours: number): number {
  return lastPassedAtMs + normaliseProofHours(proofHours) * HOUR_MS;
}

/**
 * Why a check whose proof meets its tier still can't complete the request, or null. Missing marks
 * count as expired, so a caller that forgets to read them blocks.
 */
export function proofBlock(
  marks: PassMarks | undefined,
  nowMs: number,
  proofHours: number,
): ProofBlock | null {
  if (marks?.reporterChanged) return 'reporter';
  if (marks?.typeChanged) return 'type';
  if (typeof marks?.lastPassedAtMs !== 'number') return 'expired';
  return nowMs > proofValidUntilMs(marks.lastPassedAtMs, proofHours) ? 'expired' : null;
}

export function hoursText(hours: number): string {
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}

/** The gate's message (Jira shows it in the transition's error). */
export function proofBlockMessage(block: ProofBlock, key: string, proofHours: number): string {
  if (block === 'expired') {
    return `Countersign: the requester of ${key} was verified more than ${hoursText(normaliseProofHours(proofHours))} ago. Raise a new request.`;
  }
  const what = block === 'reporter' ? 'reporter' : 'request type';
  return `Countersign: the ${what} of ${key} changed after the requester was verified. Change it back, or raise a new request.`;
}

/** The panel and the tools, when the marks can't be read (before v011, or a storage failure). */
export const PROOF_UNKNOWN_TITLE = "Countersign can't confirm this proof right now";
export const PROOF_UNKNOWN_TEXT =
  'The request is blocked until it can. Try again in a minute. After an update, a Jira admin may ' +
  `need to select Run upgrade now on ${SETUP_PAGE_NAME}.`;

/** The panel's banner for a spoiled proof: what happened, then what to do next. */
export const PROOF_BLOCK_TITLES: Record<ProofBlock, string> = {
  reporter: 'The reporter changed: this request is blocked',
  type: 'The request type changed: this request is blocked',
  expired: 'The proof has expired: this request is blocked',
};

export function proofBlockNextStep(block: ProofBlock, proofHours: number): string {
  switch (block) {
    case 'reporter':
      return 'The reporter is no longer the person who was verified. Set the reporter back to the verified account, or cancel this request and ask for a new one.';
    case 'type':
      return 'The person was asked about a different request type. Change the request type back, or cancel this request and ask for a new one.';
    case 'expired':
      return `The requester was verified more than ${hoursText(normaliseProofHours(proofHours))} ago, and a proof can't be renewed on the same request. Cancel this request and ask the requester to raise a new one, which gets its own check.`;
  }
}
