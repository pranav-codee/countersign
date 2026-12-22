// The setup page's warnings (audit C: C3, C4, C39) and the Request Resolver runbook, which the doc
// and the page must give in the same words.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RESET_ORDER_TEXT,
  RUNBOOK_AUTOMATION,
  RUNBOOK_GATE,
  RUNBOOK_STEPS,
  showEmptyDirectoryWarning,
  SKIPPED_TRANSITIONS_TEXT,
} from '../../src/core/setupText';

const doc = readFileSync(
  join(__dirname, '..', '..', 'docs', 'RUNBOOK-request-resolver.md'),
  'utf8',
).replace(/\s+/g, ' ');

describe('the setup page warnings', () => {
  it('warns about an empty directory only in Enforce, and only when it is known to be empty', () => {
    expect(showEmptyDirectoryWarning({ mode: 'enforce', directoryEmpty: true })).toBe(true);
    expect(showEmptyDirectoryWarning({ mode: 'enforce', directoryEmpty: false })).toBe(false);
    expect(showEmptyDirectoryWarning({ mode: 'enforce', directoryEmpty: null })).toBe(false);
    expect(showEmptyDirectoryWarning({ mode: 'monitor', directoryEmpty: true })).toBe(false);
  });

  it('names each kind of transition that skips the gate, and every workflow (C4)', () => {
    const text = SKIPPED_TRANSITIONS_TEXT.join(' ');
    for (const part of ['customer', 'approval step', 'development trigger', 'every workflow']) {
      expect(text).toContain(part);
    }
  });
});

describe('the runbook', () => {
  it('asks the gate first, and stops when the status cannot change', () => {
    expect(RUNBOOK_STEPS[0]).toContain('Execute reset');
    expect(RUNBOOK_STEPS[1]).toContain('stop');
  });

  it('is in docs/RUNBOOK-request-resolver.md word for word', () => {
    for (const s of [...RUNBOOK_STEPS, RUNBOOK_AUTOMATION, RUNBOOK_GATE, ...RESET_ORDER_TEXT]) {
      expect(doc).toContain(s);
    }
  });
});
