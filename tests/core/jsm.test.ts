// Reading JSM's create-request responses: the created request (D1, with its help center link),
// a refusal's key and text, with personal data removed from the text, and D53's refusal.
import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_ROLE_REFUSAL_KEY,
  isCustomerRoleRefusal,
  readCreatedRequest,
  readJsmError,
  readRequestTypeFields,
  requestFieldValues,
} from '../../src/core/jsm';

describe('readCreatedRequest', () => {
  it('reads the id, key and help center link', () => {
    expect(
      readCreatedRequest({
        issueId: '107001',
        issueKey: 'ITH-40',
        _links: { web: 'https://site.atlassian.net/servicedesk/customer/portal/1/ITH-40' },
      }),
    ).toEqual({
      issueId: '107001',
      issueKey: 'ITH-40',
      webUrl: 'https://site.atlassian.net/servicedesk/customer/portal/1/ITH-40',
    });
  });

  it('accepts a numeric id, and no link', () => {
    expect(readCreatedRequest({ issueId: 107001, issueKey: 'ITH-40' })).toEqual({
      issueId: '107001',
      issueKey: 'ITH-40',
      webUrl: null,
    });
  });

  it('drops a link that is not https', () => {
    for (const web of ['http://site/ITH-40', 'javascript:alert(1)', 42]) {
      expect(readCreatedRequest({ issueId: '1', issueKey: 'ITH-1', _links: { web } })?.webUrl).toBe(
        null,
      );
    }
  });

  it('is null without an id or a key', () => {
    expect(readCreatedRequest({ issueKey: 'ITH-40' })).toBeNull();
    expect(readCreatedRequest({ issueId: '1' })).toBeNull();
    expect(readCreatedRequest(null)).toBeNull();
    expect(readCreatedRequest('ITH-40')).toBeNull();
  });
});

describe('readJsmError', () => {
  it('reads the i18n key and the message', () => {
    expect(
      readJsmError(
        JSON.stringify({
          errorMessage: 'The customer is not allowed to raise requests.',
          i18nErrorMessage: { i18nKey: 'sd.request.create.error.customer', parameters: [] },
        }),
      ),
    ).toEqual({
      i18nKey: 'sd.request.create.error.customer',
      message: 'The customer is not allowed to raise requests.',
    });
  });

  it('removes account ids and emails from the message', () => {
    const r = readJsmError(
      JSON.stringify({
        errorMessage:
          'User 5be24ad8b1653240376955d2 (max@example.com) or 712020:0b1f2c3d-4e5f-6071-8293-a4b5c6d7e8f9 is not a customer',
      }),
    );
    expect(r.message).toBe('User [account] ([email]) or [account] is not a customer');
    expect(r.i18nKey).toBeNull();
  });

  it('clips a long message and collapses whitespace', () => {
    const r = readJsmError(JSON.stringify({ errorMessage: `a  \n b ${'x'.repeat(400)}` }));
    expect(r.message?.startsWith('a b x')).toBe(true);
    expect(r.message?.length).toBe(200);
  });

  it('refuses an i18n key with anything odd in it', () => {
    for (const i18nKey of ['has space', 'a'.repeat(121), 'max@example.com', 7]) {
      expect(readJsmError(JSON.stringify({ i18nErrorMessage: { i18nKey } })).i18nKey).toBeNull();
    }
  });

  it("reads P8's real refusal (9 Dec), which names no one", () => {
    const r = readJsmError(
      JSON.stringify({
        errorMessage:
          "You can't raise a request on behalf of this user because they need the customer role on your site managed by your organization admins.",
        i18nErrorMessage: {
          i18nKey: 'sd.request.create.error.permission.requestor',
          parameters: [],
        },
      }),
    );
    expect(r).toEqual({
      i18nKey: CUSTOMER_ROLE_REFUSAL_KEY,
      message:
        "You can't raise a request on behalf of this user because they need the customer role on your site managed by your organization admins.",
    });
  });

  it('P8b: reads an Add customers refusal, with the person removed', () => {
    const r = readJsmError(
      JSON.stringify({
        errorMessage:
          'Could not add 712020:0b1f2c3d-4e5f-6071-8293-a4b5c6d7e8f9 (max.manager@example.co.uk) to the service desk.',
        i18nErrorMessage: {
          i18nKey: 'sd.customer.add.error',
          parameters: ['max.manager@example.co.uk'],
        },
      }),
    );
    expect(r).toEqual({
      i18nKey: 'sd.customer.add.error',
      message: 'Could not add [account] ([email]) to the service desk.',
    });
    // Add customers answers 204 with an empty body when it worked.
    expect(readJsmError('')).toEqual({ i18nKey: null, message: null });
  });

  it('gives nulls for a body that is not JSON, or empty', () => {
    expect(readJsmError('<html>Bad gateway</html>')).toEqual({ i18nKey: null, message: null });
    expect(readJsmError('')).toEqual({ i18nKey: null, message: null });
    expect(readJsmError('{"errorMessage":"   "}')).toEqual({ i18nKey: null, message: null });
  });
});

describe('isCustomerRoleRefusal (D53)', () => {
  it('is the key P8 and P8b recorded (9 Dec)', () => {
    expect(CUSTOMER_ROLE_REFUSAL_KEY).toBe('sd.request.create.error.permission.requestor');
  });

  it('needs HTTP 401 and that key together', () => {
    expect(isCustomerRoleRefusal(401, CUSTOMER_ROLE_REFUSAL_KEY)).toBe(true);
    expect(isCustomerRoleRefusal(403, CUSTOMER_ROLE_REFUSAL_KEY)).toBe(false);
    expect(isCustomerRoleRefusal(400, CUSTOMER_ROLE_REFUSAL_KEY)).toBe(false);
    expect(isCustomerRoleRefusal(null, CUSTOMER_ROLE_REFUSAL_KEY)).toBe(false);
    expect(isCustomerRoleRefusal(401, 'sd.request.create.error.other')).toBe(false);
    expect(isCustomerRoleRefusal(401, null)).toBe(false);
  });
});

describe('readRequestTypeFields and requestFieldValues (D76)', () => {
  const NEUTRAL = 'Raised by the Countersign demo setup.';
  const given = { summary: 'Reset my MFA', description: 'My phone was stolen.' };

  it('reads id, required and type, skipping entries without an id', () => {
    expect(
      readRequestTypeFields({
        requestTypeFields: [
          { fieldId: 'summary', required: true, jiraSchema: { type: 'string' } },
          { fieldId: 'customfield_1', jiraSchema: {} },
          { required: true },
          'junk',
        ],
      }),
    ).toEqual([
      { fieldId: 'summary', required: true, type: 'string' },
      { fieldId: 'customfield_1', required: false, type: null },
    ]);
    expect(readRequestTypeFields({})).toBeNull();
    expect(readRequestTypeFields(null)).toBeNull();
  });

  it('sends a given value only when the type lists its field', () => {
    const listed = [
      { fieldId: 'summary', required: true, type: 'string' },
      { fieldId: 'description', required: false, type: 'string' },
    ];
    expect(requestFieldValues(listed, given, NEUTRAL)).toEqual(given);
    expect(requestFieldValues(listed.slice(0, 1), given, NEUTRAL)).toEqual({
      summary: 'Reset my MFA',
    });
  });

  it('fills other required text fields with the neutral sentence, and nothing else', () => {
    const fields = [
      { fieldId: 'customfield_1', required: true, type: 'string' },
      { fieldId: 'customfield_2', required: true, type: 'user' },
      { fieldId: 'customfield_3', required: false, type: 'string' },
      { fieldId: 'toString', required: false, type: 'string' },
    ];
    expect(requestFieldValues(fields, given, NEUTRAL)).toEqual({
      summary: 'Reset my MFA',
      customfield_1: NEUTRAL,
    });
  });

  it('summary is always sent, and only summary when the fields are unknown', () => {
    expect(requestFieldValues(null, given, NEUTRAL)).toEqual({ summary: 'Reset my MFA' });
    expect(requestFieldValues([], given, NEUTRAL)).toEqual({ summary: 'Reset my MFA' });
  });
});
