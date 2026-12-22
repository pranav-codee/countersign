// describeError (1.1.3): a rejection that isn't an Error, such as a raw HTTP response, used to
// read "UNKNOWN: {}". It now names the class and the status. Errors read as before.
import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/sql', () => ({ sql: {} }));

const { describeError } = await import('../../src/forge/sql/db');

class Response {
  constructor(
    readonly status: number,
    readonly statusText: string,
  ) {}
}
class Opaque {
  private readonly secret = 1;
  value() {
    return this.secret;
  }
}

describe('describeError', () => {
  it('names a raw response by its class and status', () => {
    expect(describeError(new Response(403, 'Forbidden'))).toBe('Response: HTTP 403 Forbidden');
    expect(describeError(new Response(500, ''))).toBe('Response: HTTP 500');
  });

  it('names any other class instead of a bare UNKNOWN', () => {
    expect(describeError(new Opaque())).toBe('Opaque UNKNOWN: {"secret":1}');
  });

  it('reads Errors and plain objects exactly as before', () => {
    const e = Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' });
    expect(describeError(e)).toBe('ER_DUP_ENTRY: Duplicate entry');
    expect(describeError({ code: 'X', message: 'boom' })).toBe('X: boom');
    expect(describeError({ a: 1 })).toBe('UNKNOWN: {"a":1}');
  });

  it('still redacts account ids', () => {
    expect(describeError(new Error('user 5be24ba3f91c106033269289 failed'))).toBe(
      'user [account] failed',
    );
  });
});
