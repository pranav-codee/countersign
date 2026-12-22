// The Jira calls an override adds (D89, D90), with @forge/api mocked: the owner's notice is public,
// the security comment falls back from JSM's internal comment to Jira's own, and only a status in
// the Done category counts as Done. No network.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ app: vi.fn() }));

vi.mock('@forge/api', () => ({
  asUser: () => ({ requestJira: vi.fn() }),
  asApp: () => ({ requestJira: m.app }),
  route: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((out, s, i) => out + s + (i < values.length ? String(values[i]) : ''), ''),
}));
vi.mock('../../src/forge/kvs/store', () => ({}));

const jira = await import('../../src/forge/jira');

const reply = (status: number, body: unknown = {}) => ({
  status,
  text: () => Promise.resolve(JSON.stringify(body)),
});
const call = (i: number) => {
  const [url, init] = m.app.mock.calls[i] as [string, { body: string }];
  return { url, body: JSON.parse(init.body) as Record<string, unknown> };
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the account owner's notice", () => {
  it('is a comment the customer sees, and a failure is an error', async () => {
    m.app.mockResolvedValueOnce(reply(201));
    await jira.addPublicComment('ITH-9', 'hello');
    expect(call(0)).toEqual({
      url: '/rest/servicedeskapi/request/ITH-9/comment',
      body: { body: 'hello', public: true },
    });
    m.app.mockResolvedValueOnce(reply(403));
    await expect(jira.addPublicComment('ITH-9', 'hello')).rejects.toThrow();
  });
});

describe('the comment on a security request', () => {
  it('stays internal in a service project', async () => {
    m.app.mockResolvedValueOnce(reply(201));
    await jira.commentOnSecurityIssue('SEC-1', 'used');
    expect(m.app).toHaveBeenCalledTimes(1);
    expect(call(0).body).toMatchObject({ public: false });
  });

  it("uses Jira's own comment in any other project", async () => {
    m.app.mockResolvedValueOnce(reply(404)).mockResolvedValueOnce(reply(201));
    await jira.commentOnSecurityIssue('SEC-1', 'used');
    expect(call(1).url).toBe('/rest/api/3/issue/SEC-1/comment');
    expect(JSON.stringify(call(1).body)).toContain('used');
  });

  it('does not try twice when Jira is down, and says when both failed', async () => {
    m.app.mockResolvedValueOnce(reply(503));
    await expect(jira.commentOnSecurityIssue('SEC-1', 'used')).rejects.toThrow();
    expect(m.app).toHaveBeenCalledTimes(1);
    m.app.mockResolvedValue(reply(403));
    await expect(jira.commentOnSecurityIssue('SEC-1', 'used')).rejects.toThrow();
    expect(m.app).toHaveBeenCalledTimes(3);
  });
});

describe('a status in Done', () => {
  it('is read from its category; a deleted one is not Done, and a failure is an error', async () => {
    m.app.mockResolvedValueOnce(reply(200, { name: 'Resolved', statusCategory: { key: 'done' } }));
    expect(await jira.isDoneStatusId('5')).toBe(true);
    m.app.mockResolvedValueOnce(reply(200, { name: 'Open', statusCategory: { key: 'new' } }));
    expect(await jira.isDoneStatusId('1')).toBe(false);
    m.app.mockResolvedValueOnce(reply(404));
    expect(await jira.isDoneStatusId('9')).toBe(false);
    m.app.mockResolvedValueOnce(reply(500));
    await expect(jira.isDoneStatusId('5')).rejects.toThrow();
  });
});
