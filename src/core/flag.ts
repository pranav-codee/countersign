// Flagging for review (audit B, F7; PLAN.md "Spot sensitive requests"). A request whose type
// isn't mapped never meets the gate, so filing a reset under "General question" is the cheapest
// way around it. Its words are read once, when it is first classified: if they ask for a
// sensitive change, the request is flagged for a person to look at. A flag adds no score and
// never blocks anything. Pure; no Forge imports.
import { CUE_LABELS, CUE_TYPES, cueInput, displaySpan, phraseCues, type CueText } from './cues';

const W = (source: string): RegExp => new RegExp(`\\b(?:${source})\\b`, 'i');

/** What a sensitive request asks for, one pattern per kind (D51). */
export const INTENT_PHRASES: readonly { label: string; pattern: RegExp }[] = [
  { label: 'a password', pattern: W('passwords?|passcodes?|pass word') },
  {
    label: 'MFA',
    pattern: W(
      'mfa|2fa|two[- ]factor|multi[- ]factor|authenticator(?: app)?|one[- ]time (?:code|passcode|password)|otp',
    ),
  },
  {
    label: 'account recovery',
    pattern: W(
      'recovery (?:codes?|keys?|email|phone|number)|recover (?:my|the|his|her|their) account|account recovery|locked out',
    ),
  },
  {
    label: 'bank details',
    pattern: W(
      'bank (?:details|account|info|information)|account number|sort code|routing number|iban|swift code',
    ),
  },
  { label: 'payroll', pattern: W('payroll|direct deposit|salary (?:account|payment)|payslips?') },
  {
    label: 'admin access',
    pattern: W(
      'admin(?:istrator)? (?:access|rights|role|privileges?)|global admin|domain admin|root access|elevated access|privileged access',
    ),
  },
];

export const FLAG_LABEL = 'countersign-review';

export const flagEventId = (issueId: string): string => `request.flagged:${issueId}`;

/**
 * The reasons to flag a request, or none. Only a sensitive ask flags it; the social-engineering
 * cues in the same words are added to the reasons, never flag on their own (an urgent printer
 * ticket is not a reset). Spans are shown with digits masked, as on the panel.
 */
export function flagReasons(text: CueText): string[] {
  const input = cueInput(text);
  const intents = INTENT_PHRASES.filter((p) => p.pattern.test(input)).map(
    (p) => `mentions ${p.label}`,
  );
  if (intents.length === 0) return [];
  const cues = phraseCues(text);
  const firstOfType = CUE_TYPES.map((type) => cues.find((c) => c.type === type)).filter(
    (c) => c !== undefined,
  );
  return [...intents, ...firstOfType.map((c) => `${CUE_LABELS[c.type]} "${displaySpan(c.span)}"`)];
}

/** The panel's one line. */
export function flagText(reasons: readonly string[]): string {
  return `Flagged for review: ${reasons.join('; ')}.`;
}
