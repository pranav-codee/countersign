import { describe, expect, it } from 'vitest';
import {
  asId,
  clamp,
  formatRejection,
  isHiddenRequestType,
  pick,
  redactPersonalData,
  summariseHttp,
  type RejectionParts,
} from '../../src/core/util';

describe('redactPersonalData', () => {
  it('removes account ids in both formats and email addresses', () => {
    const text =
      'user 557058:0a1b2c3d-1111-2222-3333-444455556666 and 5b10a2844c20165700ede21g ' +
      '5b10a2844c20165700ede21f mail olivia@example.com';
    const out = redactPersonalData(text);
    expect(out).not.toContain('557058:');
    expect(out).not.toContain('5b10a2844c20165700ede21f');
    expect(out).not.toContain('olivia@example.com');
    expect(out).toContain('[account]');
    expect(out).toContain('[email]');
  });
});

describe('summariseHttp (finding 19: no Jira message text)', () => {
  it('keeps the status, the field names and a message count, never the text', () => {
    const body = JSON.stringify({
      errorMessages: ["User 'Olivia Owner' cannot be assigned"],
      errors: { summary: 'Field is required', reporter: 'Olivia Owner is not valid' },
    });
    const out = summariseHttp(400, body);
    expect(out).toBe('HTTP 400 (fields: reporter, summary; 1 message)');
    expect(out).not.toContain('Olivia');
  });

  it('counts the JSM errorMessage form', () => {
    expect(summariseHttp(403, JSON.stringify({ errorMessage: 'No permission' }))).toBe(
      'HTTP 403 (1 message)',
    );
  });

  it('handles an empty body', () => {
    expect(summariseHttp(204, '')).toBe('HTTP 204');
  });

  it('never echoes a non-JSON body', () => {
    expect(summariseHttp(500, 'oops for bob@example.com')).toBe('HTTP 500 (non-JSON body)');
  });

  it('appends parts the caller made safe, such as the JSM key (D76)', () => {
    const body = JSON.stringify({ errorMessage: 'Olivia Owner cannot raise this' });
    expect(summariseHttp(400, body, 400, ['key=sd.test.key'])).toBe(
      'HTTP 400 (1 message; key=sd.test.key)',
    );
    expect(summariseHttp(400, '', 400, ['key=sd.test.key'])).toBe('HTTP 400 (key=sd.test.key)');
  });

  it('drops odd field names and clamps', () => {
    const body = JSON.stringify({ errors: { 'Olivia Owner <x>': 'x', ok_field: 'y' } });
    expect(summariseHttp(400, body)).toBe('HTTP 400 (fields: ok_field)');
    expect(summariseHttp(400, body, 12)).toHaveLength(12);
  });
});

describe('clamp', () => {
  it('leaves short text alone and truncates long text', () => {
    expect(clamp('abc', 5)).toBe('abc');
    expect(clamp('abcdefgh', 5)).toBe('ab...');
  });
});

describe('isHiddenRequestType', () => {
  it('treats a type with no portal groups as hidden', () => {
    expect(isHiddenRequestType([])).toBe(true);
    expect(isHiddenRequestType(undefined)).toBe(true);
  });
  it('treats a type in a portal group as visible', () => {
    expect(isHiddenRequestType(['12'])).toBe(false);
  });
});

describe('pick and asId', () => {
  it('reads nested values safely', () => {
    expect(pick({ a: { b: { c: 1 } } }, 'a', 'b', 'c')).toBe(1);
    expect(pick({ a: null }, 'a', 'b')).toBeUndefined();
    expect(pick('text', 'length')).toBeUndefined();
  });

  it('turns strings and numbers into ids', () => {
    expect(asId('329')).toBe('329');
    expect(asId(329)).toBe('329');
    expect(asId('')).toBeNull();
    expect(asId(undefined)).toBeNull();
    expect(asId(Number.NaN)).toBeNull();
  });
});

describe('formatRejection (1.1.3, P7)', () => {
  const base: RejectionParts = {
    kind: 'Response',
    name: null,
    code: null,
    message: null,
    status: 403,
    statusText: 'Forbidden',
    headers: {},
    body: null,
  };

  it('names the class, the status, safe headers and the body', () => {
    expect(
      formatRejection({
        ...base,
        headers: { 'www-authenticate': 'Bearer error="insufficient_scope"', 'atl-traceid': 't1' },
        body: '{"errorType":"x","errorMessage":"no"}',
      }),
    ).toBe(
      'Response: HTTP 403 Forbidden; www-authenticate=Bearer error="insufficient_scope"; atl-traceid=t1; body={"errorType":"x","errorMessage":"no"}',
    );
  });

  it('redacts account ids and emails, even in a body cut short', () => {
    const id = '5be24ba3f91c106033269289';
    const line = formatRejection({
      ...base,
      body: `{"accountId":"${id}","email":"olivia@example.com"}${' '.repeat(5)}${'x'.repeat(400)}`,
    });
    expect(line).not.toContain(id);
    expect(line).not.toContain('olivia@');
    expect(line).toContain('[account]');
    expect(line).toContain('[email]');
    const body = line.split('body=')[1] ?? '';
    expect(body.length).toBeLessThanOrEqual(300);
    expect(body.endsWith('...')).toBe(true);
  });

  it('reads an Error with no status, and says when a body was empty', () => {
    expect(
      formatRejection({
        ...base,
        kind: 'Error',
        name: 'Error',
        message: 'socket hang up',
        status: null,
        statusText: null,
      }),
    ).toBe('Error; message=socket hang up');
    expect(formatRejection({ ...base, body: '' })).toBe('Response: HTTP 403 Forbidden; body empty');
    expect(formatRejection({ ...base, kind: null, status: null })).toBe('Unknown');
  });

  it('keeps the whole line to 600 characters', () => {
    const long = 'y'.repeat(190);
    const line = formatRejection({
      ...base,
      message: long,
      headers: {
        'forge-proxy-error': long,
        'www-authenticate': long,
        'retry-after': long,
        'x-failure-category': long,
        'atl-traceid': long,
      },
      body: long,
    });
    expect(line.length).toBe(600);
  });
});
