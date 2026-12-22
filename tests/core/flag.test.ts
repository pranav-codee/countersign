// Flagging unmapped requests for review (audit B, F7, D51). Only a sensitive ask flags a request;
// cues never flag on their own. No score and no gate: that is checked in tests/forge/assess.
import { describe, expect, it } from 'vitest';
import {
  FLAG_LABEL,
  flagEventId,
  flagReasons,
  flagText,
  INTENT_PHRASES,
} from '../../src/core/flag';

const read = (summary: string, description = '') => flagReasons({ summary, description });

describe('flagReasons', () => {
  it('names each kind of sensitive ask it finds', () => {
    expect(read('Reset my password')).toEqual(['mentions a password']);
    expect(read('New phone, need my MFA moved to the authenticator app')).toEqual(['mentions MFA']);
    expect(read('I lost my recovery codes')).toEqual(['mentions account recovery']);
    expect(read('Update my bank details', 'for payroll')).toEqual([
      'mentions bank details',
      'mentions payroll',
    ]);
    expect(read('Please give me admin access to Okta')).toEqual(['mentions admin access']);
  });

  it('adds the cues in the same words, first one of each type, digits masked', () => {
    expect(
      read('URGENT reset my 2FA', "I'm at the airport, call me back on my new number 0412 555 019"),
    ).toEqual([
      'mentions MFA',
      'urgency "URGENT"',
      'travel or new device "at the airport"',
      'asks to bypass the process "call me back on my new number"',
    ]);
  });

  it('cues alone never flag a request', () => {
    expect(read('URGENT: printer jammed', "Don't tell my manager, it's my fault")).toEqual([]);
  });

  it('ordinary requests are not flagged', () => {
    for (const text of [
      'Laptop will not turn on',
      'Access to the marketing shared drive',
      'My bank holiday leave request',
      'Passport photo for the badge',
    ]) {
      expect(read(text)).toEqual([]);
    }
  });

  it('reads the summary and the description, case-insensitively', () => {
    expect(read('Help', 'I am LOCKED OUT')).toEqual(['mentions account recovery']);
  });

  it('every intent has a label a person can read', () => {
    for (const p of INTENT_PHRASES) expect(p.label.length).toBeGreaterThan(2);
  });
});

describe('the flag itself', () => {
  it('is one entry per request, one label, and one line on the panel', () => {
    expect(flagEventId('1001')).toBe('request.flagged:1001');
    expect(FLAG_LABEL).toBe('countersign-review');
    expect(flagText(['mentions MFA', 'urgency "asap"'])).toBe(
      'Flagged for review: mentions MFA; urgency "asap".',
    );
  });
});
