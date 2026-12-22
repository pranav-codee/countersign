// Reading JSM's create-request responses. Pure: the Forge layer passes the parsed body or the
// text in. Used by the confirmation requests of owner checks (D1) and manager approvals (D53).
import { asId, clamp, pick, redactPersonalData } from './util';

/**
 * JSM's key when it refuses to raise a request on behalf of someone without the Jira Service
 * Management customer role on the site, which only org admins can grant (P8, P8b; D53). Seen
 * with HTTP 401, under both the Restricted and Open channel settings.
 */
export const CUSTOMER_ROLE_REFUSAL_KEY = 'sd.request.create.error.permission.requestor';

/** A raise refused because the person lacks the customer role (D53): HTTP 401 with that key. */
export function isCustomerRoleRefusal(status: number | null, i18nKey: string | null): boolean {
  return status === 401 && i18nKey === CUSTOMER_ROLE_REFUSAL_KEY;
}

export interface CreatedRequestData {
  issueId: string;
  issueKey: string;
  /** The request in the help center (`_links.web`), only when it is an https URL. */
  webUrl: string | null;
}

/** The request JSM created, from the create-request response; null without an id and key. */
export function readCreatedRequest(data: unknown): CreatedRequestData | null {
  const issueId = asId(pick(data, 'issueId'));
  const issueKey = asId(pick(data, 'issueKey'));
  if (!issueId || !issueKey) return null;
  const web = pick(data, '_links', 'web');
  return {
    issueId,
    issueKey,
    webUrl: typeof web === 'string' && web.startsWith('https://') ? web : null,
  };
}

export interface RequestTypeField {
  fieldId: string;
  required: boolean;
  /** `jiraSchema.type`, such as string, user or array. */
  type: string | null;
}

/** The fields Get request type fields lists, or null when the body isn't that shape. */
export function readRequestTypeFields(data: unknown): RequestTypeField[] | null {
  const list = pick(data, 'requestTypeFields');
  if (!Array.isArray(list)) return null;
  const fields: RequestTypeField[] = [];
  for (const item of list) {
    const fieldId = pick(item, 'fieldId');
    if (typeof fieldId !== 'string' || fieldId.length === 0) continue;
    const type = pick(item, 'jiraSchema', 'type');
    fields.push({
      fieldId,
      required: pick(item, 'required') === true,
      type: typeof type === 'string' ? type : null,
    });
  }
  return fields;
}

/**
 * The `requestFieldValues` of a raise. Summary is always sent. Any other given value is sent
 * only when the type lists its field, because JSM refuses a field the type doesn't have (D76).
 * Any other required text field gets the neutral sentence. With no field list (the read
 * failed), summary only.
 */
export function requestFieldValues(
  fields: readonly RequestTypeField[] | null,
  given: { summary: string } & Record<string, string>,
  neutral: string,
): Record<string, string> {
  const values: Record<string, string> = { summary: given.summary };
  for (const field of fields ?? []) {
    if (Object.hasOwn(values, field.fieldId)) continue;
    const value = Object.hasOwn(given, field.fieldId) ? given[field.fieldId] : undefined;
    if (value !== undefined) values[field.fieldId] = value;
    else if (field.required && field.type === 'string') values[field.fieldId] = neutral;
  }
  return values;
}

export interface JsmError {
  /** JSM's i18n key for the error: safe to log, it never carries personal data. */
  i18nKey: string | null;
  /**
   * JSM's error text with account ids and emails removed. It can still carry a display name,
   * so it may be shown to an admin but is never logged.
   */
  message: string | null;
}

const I18N_KEY = /^[A-Za-z0-9._-]{1,120}$/;

/** Reads JSM's error body (`errorMessage`, `i18nErrorMessage.i18nKey`). */
export function readJsmError(body: string): JsmError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { i18nKey: null, message: null };
  }
  const key = pick(parsed, 'i18nErrorMessage', 'i18nKey');
  const message = pick(parsed, 'errorMessage');
  const cleaned =
    typeof message === 'string' ? redactPersonalData(message).replace(/\s+/g, ' ').trim() : '';
  return {
    i18nKey: typeof key === 'string' && I18N_KEY.test(key) ? key : null,
    message: cleaned.length > 0 ? clamp(cleaned, 200) : null,
  };
}
