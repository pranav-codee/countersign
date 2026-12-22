// Small text helpers shared by the Forge layer. No Forge imports.

const ACCOUNT_ID_PATTERNS: readonly RegExp[] = [
  /\b\d{6}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  /\b[0-9a-f]{24}\b/gi,
  /\bqm:[0-9a-f-]{36}:[0-9a-f-]{36}\b/gi,
];
const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/** Removes account ids and email addresses so a message is safe to log. */
export function redactPersonalData(text: string): string {
  let out = text.replace(EMAIL_PATTERN, '[email]');
  for (const pattern of ACCOUNT_ID_PATTERNS) {
    out = out.replace(pattern, '[account]');
  }
  return out;
}

interface ErrorShape {
  fields: string[];
  messages: number;
}

function errorShape(parsed: unknown): ErrorShape {
  if (typeof parsed !== 'object' || parsed === null) return { fields: [], messages: 0 };
  const record = parsed as Record<string, unknown>;
  let messages = typeof record.errorMessage === 'string' ? 1 : 0;
  if (Array.isArray(record.errorMessages)) messages += record.errorMessages.length;
  const fields =
    typeof record.errors === 'object' && record.errors !== null
      ? Object.keys(record.errors as Record<string, unknown>)
          .filter((k) => /^[A-Za-z0-9_.-]{1,64}$/.test(k))
          .sort()
      : [];
  return { fields, messages };
}

/**
 * Turns an HTTP response into a short, safe line: the status, the names of the fields Jira
 * complained about, and how many messages it sent. Jira's message text is never included,
 * because it can carry display names (review finding 19). `extra` adds parts the caller has
 * already made safe, such as JSM's i18n key (D76).
 */
export function summariseHttp(
  status: number,
  body: string,
  maxLength = 400,
  extra: readonly string[] = [],
): string {
  const trimmed = body.trim();
  const parts: string[] = [];
  if (trimmed.length > 0) {
    try {
      const shape = errorShape(JSON.parse(trimmed));
      if (shape.fields.length > 0) parts.push(`fields: ${shape.fields.join(', ')}`);
      if (shape.messages > 0)
        parts.push(`${shape.messages} message${shape.messages === 1 ? '' : 's'}`);
    } catch {
      parts.push('non-JSON body');
    }
  }
  parts.push(...extra);
  return clamp(
    parts.length > 0 ? `HTTP ${status} (${parts.join('; ')})` : `HTTP ${status}`,
    maxLength,
  );
}

/** Response headers safe to log when a call is refused: none carries personal data. */
export const REJECTION_HEADERS = [
  'forge-proxy-error',
  'www-authenticate',
  'retry-after',
  'x-failure-category',
  'atl-traceid',
] as const;

/** What can be read from a rejected call: an Error, a raw HTTP response, or anything else. */
export interface RejectionParts {
  /** The constructor name, such as Response or ProxyRequestError. */
  kind: string | null;
  name: string | null;
  code: string | null;
  message: string | null;
  status: number | null;
  statusText: string | null;
  headers: Partial<Record<(typeof REJECTION_HEADERS)[number], string>>;
  body: string | null;
}

/** Redacts first, so a cut never leaves part of an account id or email behind. */
function safePart(text: string, maxLength: number): string {
  return clamp(redactPersonalData(text).replace(/\s+/g, ' ').trim(), maxLength);
}

/** "HTTP 403 Forbidden", or null when there is no status. */
export function statusLine(parts: Pick<RejectionParts, 'status' | 'statusText'>): string | null {
  if (parts.status === null) return null;
  return parts.statusText ? `HTTP ${parts.status} ${parts.statusText}` : `HTTP ${parts.status}`;
}

/**
 * One safe log line for a rejected call (1.1.3, P7): "Response: HTTP 403 Forbidden;
 * www-authenticate=...; body=...". Account ids and emails are redacted, the body is cut to 300
 * characters and the line to 600.
 */
export function formatRejection(parts: RejectionParts): string {
  const kind = parts.kind ?? 'Unknown';
  const status = statusLine(parts);
  const segments = [status ? `${kind}: ${status}` : kind];
  if (parts.name && parts.name !== parts.kind) segments.push(`name=${safePart(parts.name, 80)}`);
  if (parts.code) segments.push(`code=${safePart(parts.code, 80)}`);
  if (parts.message) segments.push(`message=${safePart(parts.message, 200)}`);
  for (const header of REJECTION_HEADERS) {
    const value = parts.headers[header];
    if (value) segments.push(`${header}=${safePart(value, 200)}`);
  }
  if (parts.body !== null) {
    const body = safePart(parts.body, 300);
    segments.push(body.length > 0 ? `body=${body}` : 'body empty');
  }
  return clamp(segments.join('; '), 600);
}

/** Clamps free text to a column width. */
export function clamp(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text;
}

/** A request type with no portal groups is hidden from the customer portal. */
export function isHiddenRequestType(groupIds: readonly string[] | null | undefined): boolean {
  return !groupIds || groupIds.length === 0;
}

/** Reads a value from an unknown object path, or undefined. */
export function pick(value: unknown, ...path: string[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** A string or number as a non-empty string, else null. */
export function asId(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}
