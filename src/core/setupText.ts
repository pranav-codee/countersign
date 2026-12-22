// What the setup page says about the gate's limits (audit C: C3, C4, C39), and the safe Request
// Resolver runbook. The runbook is also in docs/RUNBOOK-request-resolver.md; a test keeps the two
// the same. No Node or Forge imports: the UI uses this.

export const SETUP_INTRO =
  'Choose what Countersign protects and how it responds. Every change is versioned and written to the ledger.';

// ---------- C3 (D78): Enforce with an empty directory ----------

export const EMPTY_DIRECTORY_TITLE = 'Enforce is on, but your directory is empty';
export const EMPTY_DIRECTORY_TEXT =
  "Countersign can't tell who an account belongs to. A request from a help center account scores " +
  "+30 and needs two kinds of proof, so it usually can't be verified; one from an Atlassian account " +
  'can still pass on its own owner check. Import your directory below.';

export function showEmptyDirectoryWarning(input: {
  mode: 'monitor' | 'enforce';
  /** Null when the directory couldn't be read: nothing is claimed then. */
  directoryEmpty: boolean | null;
}): boolean {
  return input.mode === 'enforce' && input.directoryEmpty === true;
}

// ---------- C4: transitions that never ask the gate ----------

export const SKIPPED_TRANSITIONS_TITLE = 'Three kinds of transition skip this gate';
export const SKIPPED_TRANSITIONS_TEXT: readonly string[] = [
  "Jira doesn't ask the gate when a customer moves a request in the help center, when an approval step moves it, or when a development trigger moves it. Turn these off on every transition that completes a sensitive request.",
  "Add the gate to every workflow of the project: an agent can change a request's work type, and the new type's workflow may have no gate.",
];

// ---------- C10 (D83): is the gate attached at all ----------

export const GATE_UNSEEN_TITLE = "Countersign hasn't seen the gate on these request types";
export const GATE_UNSEEN_TEXT =
  'No request of these types has asked the gate since this was first recorded (version 4.9). If one was completed since then, its workflow has no gate and nothing is blocked. Add the condition "Countersign verified gate" to the transition that completes the request, in the project\'s workflow, then move one test request through it. The gate works only in company-managed projects.';

export interface GateSeenRow {
  name: string;
  /** Null: never seen. */
  seenAtMs: number | null;
}

export function gateSeenText(row: GateSeenRow, formatTime: (atMs: number) => string): string {
  return row.seenAtMs === null
    ? `${row.name}: gate never seen.`
    : `${row.name}: gate last seen ${formatTime(row.seenAtMs)}.`;
}

/** What Enforce will do, shown every time it is switched on (audit C10). */
export function enforceSwitchLines(input: {
  mappedTypes: number;
  openRequests: number;
  capped: boolean;
  /** Names of the mapped types whose gate was never seen. */
  unseen: readonly string[];
}): string[] {
  if (input.mappedTypes === 0) {
    return [
      'No request type is marked as sensitive, so nothing will be blocked. Choose the types first.',
    ];
  }
  const one = input.openRequests === 1 && !input.capped;
  const lines = [
    `${input.capped ? 'At least ' : ''}${input.openRequests} open sensitive request${one ? '' : 's'} can't be completed until ${one ? 'its requester is' : 'their requesters are'} verified.`,
  ];
  if (input.unseen.length > 0) {
    lines.push(
      `The gate has never been seen on: ${input.unseen.join(', ')}. Enforce blocks nothing there until the condition "Countersign verified gate" is on the transition that completes the request.`,
    );
  }
  return lines;
}

// ---------- C34 (D85): uninstalling deletes the ledger ----------

export const UNINSTALL_TITLE = 'Export the ledger before you uninstall';
export const UNINSTALL_TEXT =
  "Uninstalling deletes the ledger from this site, and installing again starts a new, empty one. Atlassian keeps an uninstalled app's data for 28 days, and a recovery must be asked for within 21. Export the whole ledger first and keep the file and its seal.";

// ---------- C39 (D79): the reset must come after the gate ----------

export const RESET_ORDER_TITLE = 'The reset itself must come after the gate';
export const RESET_ORDER_TEXT: readonly string[] = [
  'Countersign holds the request, not the account. Let an Automation rule do the reset, the access grant or the bank change, after the gated transition.',
  "Don't connect Okta, Microsoft Entra or IdentityNow to Request Resolver in this space, or it can act before the gate is asked.",
];

export const RUNBOOK_TITLE = 'A safe runbook for Request Resolver';
export const RUNBOOK_INTRO =
  'Atlassian\'s runbook resets at step 3. Ours asks Countersign first. Put the gate on the transition to "Execute reset" as well as on Resolve, and give Request Resolver these steps:';

export const RUNBOOK_STEPS: readonly string[] = [
  'Change the status to "Execute reset".',
  "If the status can't be changed, stop. The requester isn't verified yet. Tag the assignee, or the support team if you are the assignee, and wait. Don't reset anything another way.",
  'Wait until the status is "Reset done". An Automation rule does the reset and sets that status.',
  'Post this comment: "Your reset is done. Reply here if you didn\'t ask for it." Then change the status to "Waiting for customer".',
];

export const RUNBOOK_AUTOMATION =
  'The Automation rule: when a request moves to "Execute reset", call your identity provider, then move the request to "Reset done".';

/** D91: what keeps an override usable with this runbook. */
export const RUNBOOK_GATE =
  'Leave the gate off one transition only: "Execute reset" to "Reset done". A request can\'t be in "Execute reset" without passing the gate, and an override is used up by that first step, so a gate there would stop the rule after the reset has run.';

// ---------- D86: overrides ----------

export const OVERRIDES_TITLE = 'Overrides';
export const OVERRIDES_TEXT =
  "For a real person who can't be verified in time. An agent asks, a different Jira admin approves in the Countersign panel, and the request can then be completed once within 30 minutes, without proof. " +
  'Security gets a request every time, and the account owner gets a notice with "This wasn\'t me". Denied, locked and bank-detail requests can never be overridden. Needs a security project and a confirmation request type. Off by default.';
export const OVERRIDES_LABEL = 'Allow overrides';

// ---------- C33: settings that point at something Jira no longer shows ----------

export const MISSING_TYPES_TITLE = 'No longer in Jira';
export const MISSING_TYPES_TEXT =
  "These sensitive request types were deleted, or you can't see their project. Countersign keeps " +
  'them, so their requests stay blocked until verified. If a new type replaced one, mark the new type above.';

export const UNREADABLE_TYPES_TITLE = "Some request types couldn't be read";
export const UNREADABLE_TYPES_TEXT =
  "Jira didn't answer for these types' service project just now. They are still sensitive. Reload the page before you change them.";

export const CONFIRMATION_MISSING_TEXT =
  "The saved confirmation type isn't among the types Jira shows you now. Other settings can still be saved, but owner checks can't be sent if it was deleted. Choose another.";
