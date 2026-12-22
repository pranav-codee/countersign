// D76 (DS-1, 15 Dec): the demo raise reads the type's fields as the admin and sends the
// description only when the type lists it; a failed read sends summary only; a refusal logs
// JSM's i18n key, never its text. The raise itself goes as the app (19 Dec). The description edit, and the owner-check raise that now
// shares the field rule, are covered here too. @forge/api is mocked; no network.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  user: vi.fn(),
  app: vi.fn(),
  NeedsAuthenticationError: class extends Error {},
}));

vi.mock('@forge/api', () => ({
  asUser: () => ({ requestJira: m.user }),
  asApp: () => ({ requestJira: m.app }),
  NeedsAuthenticationError: m.NeedsAuthenticationError,
  route: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((out, s, i) => out + s + (i < values.length ? String(values[i]) : ''), ''),
}));
vi.mock('../../src/forge/kvs/store', () => ({
  getCachedAppAccountId: vi.fn(),
  getCachedTypeFieldId: vi.fn(),
  setCachedAppAccountId: vi.fn(),
  setCachedTypeFieldId: vi.fn(),
}));

const jira = await import('../../src/forge/jira');

const FIELDS_PATH = '/rest/servicedeskapi/servicedesk/14/requesttype/330/field';
const RAISE_PATH = '/rest/servicedeskapi/request';
const NEUTRAL = 'Raised by the Countersign demo setup.';
const CREATED = { issueId: '10500', issueKey: 'ITH-50' };

const reply = (status: number, body: unknown = '') => ({
  status,
  text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
});

const field = (fieldId: string, required: boolean, type = 'string') => ({
  fieldId,
  required,
  jiraSchema: { type },
});

/** Answers the admin's field read with `fields` (or a status) and the app's raise with `raise`. */
function site(
  fields: ReturnType<typeof reply> | Error,
  raise: ReturnType<typeof reply> = reply(201, CREATED),
) {
  m.user.mockImplementation((path: string) => {
    if (path === FIELDS_PATH)
      return fields instanceof Error ? Promise.reject(fields) : Promise.resolve(fields);
    return Promise.resolve(reply(404));
  });
  m.app.mockImplementation((path: string) =>
    Promise.resolve(path === RAISE_PATH ? raise : reply(404)),
  );
}

const input = {
  serviceDeskId: '14',
  requestTypeId: '330',
  onBehalfOf: 'person-1',
  summary: 'Lost my phone, need my MFA reset',
  description: 'My phone was stolen on the train this morning.',
  field: NEUTRAL,
};

function raisedValues(): Record<string, string> {
  const call = m.app.mock.calls.find((c) => c[0] === RAISE_PATH);
  const body = JSON.parse(String((call?.[1] as { body: string }).body)) as {
    requestFieldValues: Record<string, string>;
    raiseOnBehalfOf: string;
  };
  expect(body.raiseOnBehalfOf).toBe('person-1');
  return body.requestFieldValues;
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('raiseDemoRequest (D76)', () => {
  it('a type that lists description: the description goes into the raise', async () => {
    site(
      reply(200, {
        requestTypeFields: [field('summary', true), field('description', false)],
      }),
    );
    const r = await jira.raiseDemoRequest(input);
    expect(r).toMatchObject({ ...CREATED, descriptionSent: true });
    expect(raisedValues()).toEqual({ summary: input.summary, description: input.description });
    // The field read as the admin who clicks; only the raise as the app.
    expect(m.user.mock.calls.map((c) => c[0])).toEqual([FIELDS_PATH]);
    expect(m.app.mock.calls.map((c) => c[0])).toEqual([RAISE_PATH]);
  });

  it("a type without description (ITH's type 330): summary only, and required text fields get the neutral sentence", async () => {
    site(
      reply(200, {
        requestTypeFields: [
          field('summary', true),
          field('customfield_10100', true),
          field('customfield_10101', true, 'user'),
          field('customfield_10102', false),
        ],
      }),
    );
    const r = await jira.raiseDemoRequest(input);
    expect(r).toMatchObject({ descriptionSent: false });
    expect(raisedValues()).toEqual({ summary: input.summary, customfield_10100: NEUTRAL });
  });

  it('a field read that fails sends summary only, and logs the status only', async () => {
    for (const failure of [
      reply(403, { errorMessage: 'Olivia Owner cannot view this desk' }),
      reply(200, '<html>not json</html>'),
      reply(200, { unexpected: true }),
      new Error('network down'),
    ]) {
      m.user.mockReset();
      m.app.mockReset();
      site(failure);
      const r = await jira.raiseDemoRequest(input);
      expect(r).toMatchObject({ descriptionSent: false });
      expect(raisedValues()).toEqual({ summary: input.summary });
    }
    const logged = warn.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(logged).toEqual([
      'Request type fields not read status=403; raising with summary only',
      'Request type fields not read status=error; raising with summary only',
      'Request type fields not read status=unreadable; raising with summary only',
      'Request type fields not read status=error; raising with summary only',
    ]);
    expect(logged.join(' ')).not.toMatch(/Olivia|network|stolen/);
  });

  it("a refused raise returns Jira's reason, and logs only the status and JSM's key", async () => {
    const key = 'sd.request.create.error.permission.requestor';
    site(
      reply(200, { requestTypeFields: [field('summary', true)] }),
      reply(401, {
        errorMessage: "You can't raise for olivia@example.com: they need the customer role.",
        i18nErrorMessage: { i18nKey: key, parameters: [] },
      }),
    );
    const r = await jira.raiseDemoRequest(input);
    expect(r).toMatchObject({ refused: { status: 401, i18nKey: key } });
    const message = 'refused' in r ? r.refused.message : null;
    expect(message).toContain('they need the customer role');
    expect(message).not.toContain('olivia@example.com');
    expect(warn.mock.calls.map((c: unknown[]) => String(c[0]))).toEqual([
      `Demo raise refused: HTTP 401 (1 message; key=${key})`,
    ]);
  });

  it('an unsafe key is dropped, and a body without a reason gives none', async () => {
    site(
      reply(200, { requestTypeFields: [] }),
      reply(400, { i18nErrorMessage: { i18nKey: 'olivia@example.com <b>' } }),
    );
    expect(await jira.raiseDemoRequest(input)).toEqual({
      refused: { status: 400, i18nKey: null, message: null },
    });
  });

  it("Forge's authentication error is a refusal, never an Allow access prompt (M)", async () => {
    site(reply(200, { requestTypeFields: [] }));
    m.app.mockRejectedValue(new m.NeedsAuthenticationError('Authentication Required'));
    expect(await jira.raiseDemoRequest(input)).toEqual({
      refused: { status: 401, i18nKey: null, message: null },
    });
  });

  it('any other failure still throws', async () => {
    site(reply(200, { requestTypeFields: [] }));
    m.app.mockRejectedValue(new Error('network down'));
    await expect(jira.raiseDemoRequest(input)).rejects.toThrow('network down');
  });
});

describe('setDescriptionAsUser (D76)', () => {
  it('edits the issue as the admin with an ADF description and returns the status', async () => {
    m.user.mockResolvedValue(reply(204));
    expect(await jira.setDescriptionAsUser('ITH-50', [input.description])).toBe(204);
    const [path, init] = m.user.mock.calls[0] as [string, { method: string; body: string }];
    expect(path).toBe('/rest/api/3/issue/ITH-50');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({
      fields: {
        description: {
          type: 'doc',
          version: 1,
          content: [{ type: 'paragraph', content: [{ type: 'text', text: input.description }] }],
        },
      },
    });
    m.user.mockResolvedValue(reply(400, { errors: { description: 'x' } }));
    expect(await jira.setDescriptionAsUser('ITH-50', [input.description])).toBe(400);
    expect(m.app).not.toHaveBeenCalled();
  });
});

describe('postConfirmationRequest (shares the field rule)', () => {
  it('as the app: summary, and the neutral sentence in each required text field only', async () => {
    m.app.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith('/field')
          ? reply(200, {
              requestTypeFields: [
                field('summary', true),
                field('description', true),
                field('customfield_10200', false),
                field('customfield_10201', true, 'option'),
              ],
            })
          : reply(201, CREATED),
      ),
    );
    await jira.postConfirmationRequest({
      serviceDeskId: '14',
      requestTypeId: '331',
      onBehalfOf: 'owner-1',
      text: { summary: 'Confirm ITH-50', field: 'Open this request to answer.' },
    });
    const raise = m.app.mock.calls.find((c) => c[0] === RAISE_PATH);
    expect(
      (JSON.parse((raise?.[1] as { body: string }).body) as { requestFieldValues: unknown })
        .requestFieldValues,
    ).toEqual({ summary: 'Confirm ITH-50', description: 'Open this request to answer.' });
    expect(m.user).not.toHaveBeenCalled();
  });
});
