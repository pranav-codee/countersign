// D83 (audit C8, C10): what the setup page says about the hourly checks and the gate.
import { describe, expect, it } from 'vitest';
import { enforceSwitchLines, gateSeenText } from '../../src/core/setupText';
import {
  noBypassesText,
  SWEEP_LATE_MS,
  SWEEP_PART_LABELS,
  SWEEP_PARTS,
  sweepPartState,
  sweepWarning,
} from '../../src/core/sweepParts';

const NOW = 1_000_000_000_000;
const time = (ms: number) => `t${ms}`;

describe('the hourly checks', () => {
  it('a part is late only after three hours, and failed at once', () => {
    const at = (atMs: number, failed = false) =>
      sweepPartState({ part: 'bypasses', run: { atMs, failed } }, NOW);
    expect(at(NOW - SWEEP_LATE_MS)).toBe('ok');
    expect(at(NOW - SWEEP_LATE_MS - 1)).toBe('late');
    expect(at(NOW, true)).toBe('failed');
    expect(sweepPartState({ part: 'bypasses', run: null }, NOW)).toBe('never');
  });

  it('a lockdown part that has not been needed is not a warning', () => {
    expect(sweepPartState({ part: 'lockdown_raise', run: null }, NOW)).toBe('idle');
    expect(sweepPartState({ part: 'lockdown_raise', run: { atMs: 0, failed: false } }, NOW)).toBe(
      'ok',
    );
  });

  it('names the parts that failed, and says nothing when all are fine', () => {
    const ok = SWEEP_PARTS.map((part) => ({ part, run: { atMs: NOW, failed: false } }));
    expect(sweepWarning(ok, NOW)).toBeNull();
    const bad = ok.map((v) =>
      v.part === 'open_requests' ? { ...v, run: { atMs: NOW, failed: true } } : v,
    );
    expect(sweepWarning(bad, NOW)).toContain(SWEEP_PART_LABELS.open_requests.toLowerCase());
  });

  it('never says "none found" about a check that has not run or that failed', () => {
    expect(noBypassesText(null, time)).toContain('not checked yet');
    expect(noBypassesText({ atMs: 5, failed: true }, time)).toContain("isn't known");
    expect(noBypassesText({ atMs: 5, failed: false }, time)).toContain(
      'none found. Last checked t5',
    );
  });
});

describe('switching Enforce on', () => {
  const base = { mappedTypes: 2, openRequests: 4, capped: false, unseen: [] as string[] };

  it('counts the open requests and names the types whose gate was never seen', () => {
    const lines = enforceSwitchLines({ ...base, unseen: ['Password reset (ITH)'] });
    expect(lines[0]).toContain('4 open sensitive requests');
    expect(lines[1]).toContain('Password reset (ITH)');
    expect(enforceSwitchLines(base)).toHaveLength(1);
    expect(enforceSwitchLines({ ...base, openRequests: 1 })[0]).toContain(
      '1 open sensitive request ',
    );
    expect(enforceSwitchLines({ ...base, capped: true })[0]).toContain('At least 4');
  });

  it('says so when nothing would be blocked', () => {
    expect(enforceSwitchLines({ ...base, mappedTypes: 0 })[0]).toContain('nothing will be blocked');
  });

  it('words when the gate was seen', () => {
    expect(gateSeenText({ name: 'A', seenAtMs: null }, time)).toBe('A: gate never seen.');
    expect(gateSeenText({ name: 'A', seenAtMs: 9 }, time)).toBe('A: gate last seen t9.');
  });
});
