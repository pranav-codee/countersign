// One check id per request (audit finding 6). The id is derived from the issue id, so every
// worker and every retry that assesses the same request writes under the same id: the signals
// can be written before the check row, and a retry after a failure part-way completes the same
// check instead of leaving one without its signals.
import { createHash } from 'crypto';

/** A name-based UUID (version 5 layout, SHA-256 based) for the request's check. */
export function checkIdFor(issueId: string): string {
  const bytes = Buffer.from(
    createHash('sha256').update(`countersign/check/v1|${issueId}`, 'utf8').digest().subarray(0, 16),
  );
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x50, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
