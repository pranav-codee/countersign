// Reads what a rejected call carried, for the logs (1.1.3). Some Forge helpers reject with the raw
// HTTP response instead of an Error (privacy.reportPersonalData does), which describeError could
// only show as "UNKNOWN: {}". Nothing here is shown or logged without formatRejection's redaction.
import { formatRejection, REJECTION_HEADERS, statusLine, type RejectionParts } from '../core/util';

function text(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

interface ResponseLike {
  status?: unknown;
  statusText?: unknown;
  headers?: { get?: (name: string) => string | null };
  text?: () => Promise<string>;
}

export async function rejectionParts(error: unknown): Promise<RejectionParts> {
  const parts: RejectionParts = {
    kind: null,
    name: null,
    code: null,
    message: null,
    status: null,
    statusText: null,
    headers: {},
    body: null,
  };
  if (typeof error !== 'object' || error === null) {
    parts.message = String(error);
    return parts;
  }
  const record = error as Record<string, unknown> & ResponseLike;
  const kind = (error as { constructor?: { name?: unknown } }).constructor?.name;
  parts.kind = typeof kind === 'string' && kind.length > 0 ? kind : null;
  parts.name = text(record.name);
  parts.code = text(record.code);
  parts.message = text(record.message);
  if (typeof record.status === 'number') {
    parts.status = record.status;
    parts.statusText = text(record.statusText);
  }
  const headers = record.headers;
  if (headers && typeof headers.get === 'function') {
    for (const name of REJECTION_HEADERS) {
      try {
        const value = headers.get(name);
        if (value) parts.headers[name] = value;
      } catch {
        // A header that can't be read is left out.
      }
    }
  }
  // Only a response has a body worth reading; an Error with a text() method is left alone.
  if (parts.status !== null && typeof record.text === 'function') {
    try {
      parts.body = await record.text();
    } catch {
      parts.body = null;
    }
  }
  return parts;
}

export interface RejectionDetail {
  status: number | null;
  /** "HTTP 403 Forbidden", or null when the rejection carried no status. */
  statusLine: string | null;
  /** One redacted line, safe to log. */
  detail: string;
  /** The Retry-After header of a refused call (D71: a 429 waits for it), or null. */
  retryAfter: string | null;
}

export async function describeRejection(error: unknown): Promise<RejectionDetail> {
  const parts = await rejectionParts(error);
  return {
    status: parts.status,
    statusLine: statusLine(parts),
    detail: formatRejection(parts),
    retryAfter: parts.headers['retry-after'] ?? null,
  };
}
