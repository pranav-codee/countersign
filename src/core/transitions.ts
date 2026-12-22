// Choosing the transition that closes a confirmation request once its factor is finished
// (review finding 7 and finding 22). Pure: the Forge layer reads the issue's transitions as
// the app and passes them in.

export interface TransitionOption {
  id: string;
  name: string;
  /** The target status category key: 'new', 'indeterminate' or 'done'. */
  toCategory: string | null;
  /** Required fields on the transition screen, with the values Jira allows. */
  requiredFields: { key: string; allowedValues: { id: string; name: string }[] }[];
}

export interface TransitionChoice {
  id: string;
  fields?: Record<string, { id: string }>;
}

const PASSED_NAMES = /resolve|done|complete|close/i;
const OTHER_NAMES = /cancel|decline|reject|withdraw|close/i;
const PASSED_RESOLUTIONS = /done|resolved|fixed|complete/i;
const OTHER_RESOLUTIONS = /cancel|declined|won't|wont|withdrawn|duplicate/i;

/** Fills the transition's required fields: only a resolution can be filled; anything else rules it out. */
function fill(option: TransitionOption, passed: boolean): TransitionChoice | null {
  const fields: Record<string, { id: string }> = {};
  for (const field of option.requiredFields) {
    if (field.key !== 'resolution' || field.allowedValues.length === 0) return null;
    const wanted = passed ? PASSED_RESOLUTIONS : OTHER_RESOLUTIONS;
    const value = field.allowedValues.find((v) => wanted.test(v.name)) ?? field.allowedValues[0];
    if (!value) return null;
    fields.resolution = { id: value.id };
  }
  return Object.keys(fields).length > 0 ? { id: option.id, fields } : { id: option.id };
}

/**
 * The transition to a done status whose name fits the outcome ("Resolve" after a pass,
 * "Cancel" otherwise), else any transition to a done status. Null when none can be made
 * without fields the app cannot fill.
 */
export function chooseCloseTransition(
  options: readonly TransitionOption[],
  outcome: 'passed' | 'other',
): TransitionChoice | null {
  const toDone = options.filter((o) => o.toCategory === 'done');
  const preferred = outcome === 'passed' ? PASSED_NAMES : OTHER_NAMES;
  const ordered = [
    ...toDone.filter((o) => preferred.test(o.name)),
    ...toDone.filter((o) => !preferred.test(o.name)),
  ];
  for (const option of ordered) {
    const choice = fill(option, outcome === 'passed');
    if (choice) return choice;
  }
  return null;
}
