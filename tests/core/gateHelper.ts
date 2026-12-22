// decideGate with a recent, unspoiled proof unless a test says otherwise (D81, D82). Tests about
// the proof's age and marks call the real decideGate.
import { decideGate as real, type GateDecision, type GateInput } from '../../src/core/gate';

const NOW = 1_000_000_000_000;

export function decideGate(
  input: Omit<GateInput, 'nowMs' | 'proofHours'> & Partial<GateInput>,
): GateDecision {
  const { storage } = input;
  const fresh = { lastPassedAtMs: NOW, reporterChanged: false, typeChanged: false };
  return real({
    nowMs: NOW,
    proofHours: 72,
    ...input,
    storage:
      storage.ok && storage.check
        ? { ...storage, check: { marks: fresh, ...storage.check } }
        : storage,
  });
}
