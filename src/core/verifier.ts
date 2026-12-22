// D23: nobody verifies their own request. An agent asking for their own reset, or an agent who
// is the subject of a request raised on their behalf, could otherwise open the portal as
// themselves, get the code and type it in. The same rule applies to every later factor:
// a manager can't approve their own request, a teammate can't vouch for themselves.

/** The one guarded action that isn't a verification (D86): its refusal has its own words. */
export const ASK_OVERRIDE_ACTION = 'ask_override';

export const SELF_VERIFY_MESSAGE = "You can't verify your own request. Ask another agent.";

export type VerifierCheck =
  { ok: true } | { ok: false; reason: 'self' | 'no_caller' | 'no_subject'; message: string };

export function canActAsVerifier(
  callerAccountId: string | null | undefined,
  subjectAccountId: string | null | undefined,
): VerifierCheck {
  if (!callerAccountId) {
    return {
      ok: false,
      reason: 'no_caller',
      message: "Countersign couldn't tell who you are. Reload the page and try again.",
    };
  }
  if (!subjectAccountId) {
    return {
      ok: false,
      reason: 'no_subject',
      message: 'This check has no recorded requester, so it cannot be verified.',
    };
  }
  if (callerAccountId === subjectAccountId) {
    return { ok: false, reason: 'self', message: SELF_VERIFY_MESSAGE };
  }
  return { ok: true };
}
