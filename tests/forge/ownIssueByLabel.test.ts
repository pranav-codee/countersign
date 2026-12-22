// Audit C5: anyone who can edit an issue can put Countersign's label on it, so a security request
// found by label counts only when this app created it in the security project. Audit C3 (D78): a
// help center account is told apart from an Atlassian one, and a failed read throws. @forge/api is
// mocked; no network. Mutation-checked.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ app: vi.fn(), appId: vi.fn() }));

vi.mock('@forge/api', () => ({
  asUser: () => ({ requestJira: vi.fn() }),
  asApp: () => ({ requestJira: m.app }),
  route: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((out, s, i) => out + s + (i < values.length ? String(values[i]) : ''), ''),
}));
vi.mock('../../src/forge/kvs/store', () => ({
  getCachedAppAccountId: m.appId,
  getCachedTypeFieldId: vi.fn(),
  setCachedAppAccountId: vi.fn(),
  setCachedTypeFieldId: vi.fn(),
}));

const jira = await import('../../src/forge/jira');

const APP = '712020:app';
const PROJECT = '10400';
const LABEL = 'countersign-sec-c1';

const reply = (status: number, body: unknown = '') => ({
  status,
  text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
});
const issue = (key: string, creator: string, project = PROJECT) => ({
  key,
  fields: { creator: { accountId: creator }, project: { id: project } },
});
const answers = (...issues: object[]) => m.app.mockResolvedValue(reply(200, { issues }));

beforeEach(() => {
  vi.clearAllMocks();
  m.appId.mockResolvedValue(APP);
});

describe('findOwnIssueByLabel', () => {
  it("asks only for this app's issues in the security project, and returns the key", async () => {
    answers(issue('SEC-3', APP));
    expect(await jira.findOwnIssueByLabel(LABEL, PROJECT)).toBe('SEC-3');
    const url = String(m.app.mock.calls[0]?.[0]);
    expect(url).toContain(`project = ${PROJECT}`);
    expect(url).toContain(`creator = "${APP}"`);
    expect(url).toContain(`labels = "${LABEL}"`);
  });

  it("never accepts an issue someone else created, even if Jira's filter let it through (M)", async () => {
    answers(issue('ITH-9', '712020:mallory'));
    expect(await jira.findOwnIssueByLabel(LABEL, PROJECT)).toBeNull();
  });

  it("never accepts the app's own issue in another project (M)", async () => {
    answers(issue('ITH-60', APP, '10000'));
    expect(await jira.findOwnIssueByLabel(LABEL, PROJECT)).toBeNull();
  });

  it('a planted issue listed first does not hide the real one', async () => {
    answers(issue('ITH-9', '712020:mallory'), issue('SEC-3', APP));
    expect(await jira.findOwnIssueByLabel(LABEL, PROJECT)).toBe('SEC-3');
  });

  it('throws when its own account is unknown, rather than trusting or ignoring what it finds (M)', async () => {
    m.appId.mockResolvedValue(null);
    m.app.mockResolvedValue(reply(200, {}));
    await expect(jira.findOwnIssueByLabel(LABEL, PROJECT)).rejects.toThrow("account can't be read");
  });

  it('puts nothing unexpected into the search', async () => {
    await expect(jira.findOwnIssueByLabel('x" OR 1=1', PROJECT)).rejects.toThrow();
    await expect(jira.findOwnIssueByLabel(LABEL, '1 OR 1=1')).rejects.toThrow();
    expect(m.app).not.toHaveBeenCalled();
  });
});

describe('isHelpCenterAccount (D78)', () => {
  it.each([
    ['atlassian', false],
    ['customer', true],
    ['app', true],
  ])('accountType %s is %s', async (accountType, expected) => {
    m.app.mockResolvedValue(reply(200, { accountType }));
    expect(await jira.isHelpCenterAccount('someone')).toBe(expected);
  });

  it('an account Jira does not know counts as one', async () => {
    m.app.mockResolvedValue(reply(404));
    expect(await jira.isHelpCenterAccount('someone')).toBe(true);
  });

  it.each([401, 403, 429, 500])(
    'a failed read (%s) throws, so scoring is retried (M)',
    async (s) => {
      m.app.mockResolvedValue(reply(s));
      await expect(jira.isHelpCenterAccount('someone')).rejects.toThrow();
    },
  );
});
