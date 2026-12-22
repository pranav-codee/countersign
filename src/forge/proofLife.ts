// What the panel, the agent tools and "code accepted" say about a verified proof (D81, D82). The
// gate reads the same marks itself (validators.ts) and stays the control.
import { proofBlock, proofValidUntilMs } from '../core/proofLife';
import type { Policy } from '../core/policy';
import type { ProofLifeView } from './contracts';
import { describeError } from './sql/db';
import { readPassMarks, type Check } from './sql/records';

/**
 * Null when the check is denied, locked or withdrawn, or is open with nothing to warn about. An
 * open check never expires, but a change of reporter or type already blocks it. Marks that can't
 * be read (before v011) are "unknown": the gate blocks a verified check then too. A finished
 * request isn't called expired: its proof was used while it was good.
 */
export async function proofLife(
  check: Pick<Check, 'id' | 'status'>,
  policy: Pick<Policy, 'proofHours'>,
  requestDone = false,
): Promise<ProofLifeView | null> {
  if (check.status !== 'verified' && check.status !== 'open') return null;
  const verified = check.status === 'verified';
  const hours = policy.proofHours;
  try {
    const marks = await readPassMarks(check.id);
    const block = proofBlock(marks, Date.now(), hours);
    const shown = block === 'expired' && (!verified || requestDone) ? null : block;
    if (!verified && shown === null) return null;
    return {
      validUntilMs:
        verified && marks.lastPassedAtMs !== null
          ? proofValidUntilMs(marks.lastPassedAtMs, hours)
          : null,
      block: shown,
      hours,
    };
  } catch (error) {
    console.warn(`Proof marks unavailable check=${check.id}: ${describeError(error)}`);
    return verified ? { validUntilMs: null, block: 'unknown', hours } : null;
  }
}
