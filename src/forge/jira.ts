// Jira and JSM REST calls. Account ids returned here are used in memory and stored in
// Countersign's own tables; they are never written to the logs.
import { asApp, asUser, NeedsAuthenticationError, route } from '@forge/api';
import { adfToText, paragraphsToAdf } from '../core/adf';
import type { FoundUser } from '../core/directory';
import {
  readCreatedRequest,
  readJsmError,
  readRequestTypeFields,
  requestFieldValues,
  type CreatedRequestData,
  type RequestTypeField,
} from '../core/jsm';
import { originalReporter, type ChangelogEntry, type SubjectSource } from '../core/subject';
import {
  chooseCloseTransition,
  type TransitionChoice,
  type TransitionOption,
} from '../core/transitions';
import { asId, isHiddenRequestType, pick, summariseHttp } from '../core/util';
import {
  getCachedAppAccountId,
  getCachedTypeFieldId,
  setCachedAppAccountId,
  setCachedTypeFieldId,
} from './kvs/store';

export interface HttpResult {
  status: number;
  body: string;
}

async function toResult(response: {
  status: number;
  text(): Promise<string>;
}): Promise<HttpResult> {
  return { status: response.status, body: await response.text() };
}

export class JiraError extends Error {
  constructor(
    what: string,
    readonly status: number,
    body: string,
  ) {
    super(`${what} failed: ${summariseHttp(status, body, 300)}`);
    this.name = 'JiraError';
  }
}

/** Audit B, F6: Jira answered 404 (for the request lookup: the issue isn't a JSM request). */
export function isNotFound(error: unknown): boolean {
  return error instanceof JiraError && error.status === 404;
}

function parseJson<T>(result: HttpResult, what: string): T {
  if (result.status < 200 || result.status >= 300) {
    throw new JiraError(what, result.status, result.body);
  }
  return JSON.parse(result.body) as T;
}

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

// ---------- the app itself ----------

/** Countersign's own account id (D2), read once with asApp and cached in KVS. */
export async function getAppAccountId(): Promise<string | null> {
  const cached = await getCachedAppAccountId();
  if (cached) return cached;
  const result = await toResult(await asApp().requestJira(route`/rest/api/3/myself`));
  const id = asId(pick(parseJson<unknown>(result, 'Get app account'), 'accountId'));
  if (id) await setCachedAppAccountId(id);
  return id;
}

const REQUEST_TYPE_FIELD_SCHEMA = 'com.atlassian.servicedesk:vp-origin';

/** The JSM "Request Type" field id (customfield_10010 on the dev site, per P4). Cached. */
export async function getRequestTypeFieldId(): Promise<string | null> {
  const cached = await getCachedTypeFieldId();
  if (cached) return cached;
  const result = await toResult(await asApp().requestJira(route`/rest/api/3/field`));
  const fields = parseJson<{ id: string; schema?: { custom?: string } }[]>(result, 'Get fields');
  const id = fields.find((f) => f.schema?.custom === REQUEST_TYPE_FIELD_SCHEMA)?.id ?? null;
  if (id) await setCachedTypeFieldId(id);
  return id;
}

// ---------- reading a request ----------

export interface RequestInfo {
  requestTypeId: string | null;
  serviceDeskId: string | null;
  reporterId: string | null;
}

/** The request type and service desk of a request, as the app (D10/D14's one lookup). */
export async function getRequestInfo(issueKey: string): Promise<RequestInfo> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/servicedeskapi/request/${issueKey}`),
  );
  const data = parseJson<unknown>(result, 'Get request');
  return {
    requestTypeId: asId(pick(data, 'requestTypeId')),
    serviceDeskId: asId(pick(data, 'serviceDeskId')),
    reporterId: asId(pick(data, 'reporter', 'accountId')),
  };
}

/**
 * Audit B, F6: whether an issue the request lookup answered 404 for really has no request type.
 * Null when the issue itself doesn't exist (deleted). A failed read throws.
 */
export async function getIssueRequestType(
  issueKey: string,
  typeFieldId: string,
): Promise<{ projectId: string | null; requestTypeId: string | null } | null> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=project,${typeFieldId}`),
  );
  if (result.status === 404) return null;
  const data = parseJson<unknown>(result, 'Get issue request type');
  return {
    projectId: asId(pick(data, 'fields', 'project', 'id')),
    requestTypeId: asId(pick(data, 'fields', typeFieldId, 'requestType', 'id')),
  };
}

export interface IssueFacts {
  issueId: string;
  issueKey: string;
  projectId: string | null;
  creatorId: string | null;
  reporterId: string | null;
  createdAtMs: number | null;
  /** The request's own words, for the cue reader. Never logged. */
  summary: string;
  description: string;
}

export async function getIssueFacts(issueKeyOrId: string): Promise<IssueFacts> {
  const result = await toResult(
    await asApp().requestJira(
      route`/rest/api/3/issue/${issueKeyOrId}?fields=creator,reporter,created,project,summary,description`,
    ),
  );
  const data = parseJson<unknown>(result, 'Get issue');
  const created = pick(data, 'fields', 'created');
  const createdAtMs = typeof created === 'string' ? Date.parse(created) : Number.NaN;
  const summary = pick(data, 'fields', 'summary');
  return {
    issueId: asId(pick(data, 'id')) ?? issueKeyOrId,
    issueKey: asId(pick(data, 'key')) ?? issueKeyOrId,
    projectId: asId(pick(data, 'fields', 'project', 'id')),
    creatorId: asId(pick(data, 'fields', 'creator', 'accountId')),
    reporterId: asId(pick(data, 'fields', 'reporter', 'accountId')),
    createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : null,
    summary: typeof summary === 'string' ? summary : '',
    description: adfToText(pick(data, 'fields', 'description')),
  };
}

export interface IssueStatus {
  name: string | null;
  /** In Jira's Done status category: Resolved, Canceled, Closed and the like. */
  done: boolean;
}

function statusOf(status: unknown): IssueStatus {
  const name = pick(status, 'name');
  return {
    name: typeof name === 'string' && name.length > 0 ? name : null,
    done: pick(status, 'statusCategory', 'key') === 'done',
  };
}

/** The request's current status, as the app (1.1.3: a done request makes the panel read-only). */
export async function getIssueStatus(issueKeyOrId: string): Promise<IssueStatus> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/api/3/issue/${issueKeyOrId}?fields=status`),
  );
  return statusOf(pick(parseJson<unknown>(result, 'Get issue status'), 'fields', 'status'));
}

/** A workflow status's name from its id, for the gate's ledger entries (1.1.3). */
export async function getStatusName(statusId: string): Promise<string | null> {
  const result = await toResult(await asApp().requestJira(route`/rest/api/3/status/${statusId}`));
  return statusOf(parseJson<unknown>(result, 'Get status')).name;
}

/** Whether a workflow status is in the Done category, for what an override excuses (D89). */
export async function isDoneStatusId(statusId: string): Promise<boolean> {
  const result = await toResult(await asApp().requestJira(route`/rest/api/3/status/${statusId}`));
  // A status deleted since can't be read; Jira answers 404, and it isn't counted as Done.
  if (result.status === 404) return false;
  return statusOf(parseJson<unknown>(result, 'Get status')).done;
}

const CHANNEL_PROPERTY = 'request.channel.type';

/** JSM's request channel (D19): portal, email, jira, api or anonymousportal; null if missing. */
export async function getRequestChannel(issueKey: string): Promise<string | null> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${CHANNEL_PROPERTY}`),
  );
  if (result.status === 404) return null;
  const value = pick(parseJson<unknown>(result, 'Get request channel'), 'value', 'value');
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Whether the account is a help center one (portal-only) rather than an Atlassian account. Used
 * only to add risk (D78), never to decide who someone is (D3). An account Jira doesn't know counts
 * as one. A failed read throws, so the queue tries again instead of scoring 0 for good (D44).
 */
export async function isHelpCenterAccount(accountId: string): Promise<boolean> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/api/3/user?accountId=${accountId}`),
  );
  if (result.status === 404) return true;
  return pick(parseJson<unknown>(result, 'Get requester'), 'accountType') !== 'atlassian';
}

/** The person's Jira time zone, or null. Never logged. */
export async function getUserTimeZone(accountId: string): Promise<string | null> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/api/3/user?accountId=${accountId}`),
  );
  if (result.status !== 200) return null;
  const zone = pick(JSON.parse(result.body), 'timeZone');
  return typeof zone === 'string' && zone.length > 0 ? zone : null;
}

const CHANGELOG_PAGE = 100;
const CHANGELOG_MAX_PAGES = 5;

/**
 * D27: the reporter when the request was created, from the issue's change history (oldest
 * first). Up to five pages are read; a longer or unreadable history falls back to the current
 * reporter, and the source says so.
 */
export async function getOriginalReporter(
  issueKey: string,
  currentReporter: string | null,
): Promise<{ accountId: string | null; source: SubjectSource }> {
  const histories: ChangelogEntry[] = [];
  let startAt = 0;
  try {
    for (let page = 0; page < CHANGELOG_MAX_PAGES; page += 1) {
      const result = await toResult(
        await asApp().requestJira(
          route`/rest/api/3/issue/${issueKey}/changelog?startAt=${startAt}&maxResults=${CHANGELOG_PAGE}`,
        ),
      );
      const data = parseJson<{ values?: ChangelogEntry[]; isLast?: boolean }>(
        result,
        'Get changelog',
      );
      const values = data.values ?? [];
      histories.push(...values);
      if (data.isLast !== false || values.length === 0) {
        return originalReporter(histories, currentReporter, true);
      }
      startAt += values.length;
    }
  } catch (error) {
    console.warn(
      `Changelog unavailable for ${issueKey}: ${error instanceof Error ? error.name : 'error'}`,
    );
    return originalReporter(null, currentReporter, false);
  }
  return originalReporter(histories, currentReporter, false);
}

/**
 * Audit finding 1: the issue's change history, oldest first, up to the same five pages as the
 * reporter read. Unlike that read, a failure throws, so the queue retries the assessment: an
 * unreadable history must never be taken as "the type never changed". `complete` is false when
 * there were more pages than were read (audit B, F13).
 */
export async function getChangeHistory(
  issueKey: string,
): Promise<{ histories: ChangelogEntry[]; complete: boolean }> {
  const histories: ChangelogEntry[] = [];
  let startAt = 0;
  for (let page = 0; page < CHANGELOG_MAX_PAGES; page += 1) {
    const result = await toResult(
      await asApp().requestJira(
        route`/rest/api/3/issue/${issueKey}/changelog?startAt=${startAt}&maxResults=${CHANGELOG_PAGE}`,
      ),
    );
    const data = parseJson<{ values?: ChangelogEntry[]; isLast?: boolean }>(
      result,
      'Get changelog',
    );
    const values = data.values ?? [];
    histories.push(...values);
    if (data.isLast !== false || values.length === 0) return { histories, complete: true };
    startAt += values.length;
  }
  return { histories, complete: false };
}

// ---------- the confirmation request (D1, D4) ----------

export const CONFIRMATION_PROPERTY = 'countersign-confirmation';

export type CreatedRequest = CreatedRequestData;

/**
 * A request type's fields (Get request type fields: read:servicedesk-request), as the app or as
 * the signed-in user. Null when the read fails, so the raise sends summary only; the status is
 * logged, nothing else.
 */
async function readTypeFields(
  as: typeof asApp | typeof asUser,
  serviceDeskId: string,
  requestTypeId: string,
): Promise<RequestTypeField[] | null> {
  let status: number | string;
  try {
    const result = await toResult(
      await as().requestJira(
        route`/rest/servicedeskapi/servicedesk/${serviceDeskId}/requesttype/${requestTypeId}/field`,
      ),
    );
    status = result.status;
    if (result.status === 200) {
      const fields = readRequestTypeFields(JSON.parse(result.body));
      if (fields) return fields;
      status = 'unreadable';
    }
  } catch {
    status = 'error';
  }
  console.warn(`Request type fields not read status=${status}; raising with summary only`);
  return null;
}

export interface ConfirmationRequestInput {
  serviceDeskId: string;
  requestTypeId: string;
  onBehalfOf: string;
  /** The summary, and the sentence put in any other required text field. */
  text: { summary: string; field: string };
}

/**
 * Posts the confirmation request as the app, on someone's behalf (D1), and returns Jira's answer
 * as it is. Required text fields are filled with a neutral sentence. Manager approval reads a
 * refusal from this (D53); owner checks use raiseConfirmationRequest.
 */
export async function postConfirmationRequest(
  input: ConfirmationRequestInput,
): Promise<HttpResult> {
  const fields = await readTypeFields(asApp, input.serviceDeskId, input.requestTypeId);
  const values = requestFieldValues(fields, { summary: input.text.summary }, input.text.field);
  return toResult(
    await asApp().requestJira(route`/rest/servicedeskapi/request`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        serviceDeskId: input.serviceDeskId,
        requestTypeId: input.requestTypeId,
        raiseOnBehalfOf: input.onBehalfOf,
        requestFieldValues: values,
      }),
    }),
  );
}

/**
 * Adds one person as a customer of a service desk, as the app, and returns Jira's answer as it is
 * (Add customers: 204 when added or already a customer; needs manage:servicedesk-customer and the
 * Service desk administrator permission). D53: manager approval calls it before each raise.
 * P8b found that it doesn't give the site's JSM customer role, which only org admins can grant.
 */
export async function postAddCustomer(
  serviceDeskId: string,
  accountId: string,
): Promise<HttpResult> {
  return toResult(
    await asApp().requestJira(route`/rest/servicedeskapi/servicedesk/${serviceDeskId}/customer`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ accountIds: [accountId] }),
    }),
  );
}

/** Raises the confirmation request as the app, on the owner's behalf (D1). */
export async function raiseConfirmationRequest(
  input: ConfirmationRequestInput,
): Promise<CreatedRequest> {
  const result = await postConfirmationRequest(input);
  const created = readCreatedRequest(parseJson<unknown>(result, 'Raise confirmation request'));
  if (!created) throw new Error('Raise confirmation request: no issue in the response');
  return created;
}

/**
 * The value of the confirmation property: the check and factor it belongs to. A display switch
 * only (D4): the portal resolver finds the factor by the request key, never from this value.
 * Requests raised by the removed probe P8 still carry `{ v: 1, probe: 'P8' }`; they have no
 * factor, so the panel shows its neutral "no active check" view there.
 */
export interface ConfirmationPropertyValue {
  v: number;
  checkId: string;
  factorId: string;
}

/** Sets the property the portal panel's display condition tests (D4). Display only. */
export async function setConfirmationProperty(
  issueKey: string,
  value: ConfirmationPropertyValue,
): Promise<void> {
  const result = await toResult(
    await asApp().requestJira(
      route`/rest/api/3/issue/${issueKey}/properties/${CONFIRMATION_PROPERTY}`,
      { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(value) },
    ),
  );
  if (result.status !== 200 && result.status !== 201) {
    throw new JiraError('Set confirmation property', result.status, result.body);
  }
}

/** Adds an internal note (not visible to the customer) to a request, as the app. */
export async function addInternalComment(issueKey: string, body: string): Promise<void> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/servicedeskapi/request/${issueKey}/comment`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ body, public: false }),
    }),
  );
  if (result.status !== 201 && result.status !== 200) {
    throw new JiraError('Add internal comment', result.status, result.body);
  }
}

/** Adds a comment the customer sees, as the app: the account owner's notice of an override (D90). */
export async function addPublicComment(issueKey: string, body: string): Promise<void> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/servicedeskapi/request/${issueKey}/comment`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ body, public: true }),
    }),
  );
  if (result.status !== 201 && result.status !== 200) {
    throw new JiraError('Add public comment', result.status, result.body);
  }
}

/**
 * Adds a comment to a security request, as the app (D90). The security project may be a service
 * project, where the JSM call keeps the comment internal, or any other Jira project, where that
 * call fails and Add comment (POST /rest/api/3/issue/{key}/comment, write:jira-work, held) is used.
 */
export async function commentOnSecurityIssue(issueKey: string, text: string): Promise<void> {
  try {
    await addInternalComment(issueKey, text);
    return;
  } catch (error) {
    if (!(error instanceof JiraError) || error.status >= 500) throw error;
  }
  const result = await toResult(
    await asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ body: paragraphsToAdf([text]) }),
    }),
  );
  if (result.status !== 201 && result.status !== 200) {
    throw new JiraError('Add security comment', result.status, result.body);
  }
}

/**
 * D84 (audit C15): a reason typed by an agent goes on the request as an internal comment, where
 * Jira's own deletion reaches it. The ledger keeps only its length. Returns what to add to the
 * agent's message: nothing, or that the comment failed. Never throws: the action has happened.
 */
export async function noteReason(issueKey: string, what: string, reason: string): Promise<string> {
  try {
    await addInternalComment(issueKey, `Countersign: ${what}. Reason given: ${reason}`);
    return '';
  } catch (error) {
    const status = error instanceof JiraError ? error.status : '-';
    console.warn(`Reason comment not added status=${status}`);
    return " Your reason couldn't be saved on the request: add it as an internal comment.";
  }
}

/**
 * Audit B, F7: adds a label to an issue, as the app. Edit issue (PUT /rest/api/3/issue/{key},
 * write:jira-work, held). Adding a label that is already there changes nothing. Watchers aren't
 * notified where the app may turn that off; elsewhere Jira ignores the flag.
 */
export async function addIssueLabel(issueKey: string, label: string): Promise<void> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/api/3/issue/${issueKey}?notifyUsers=false`, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify({ update: { labels: [{ add: label }] } }),
    }),
  );
  if (result.status !== 204 && result.status !== 200) {
    throw new JiraError('Add label', result.status, result.body);
  }
}

// ---------- the impersonation response (step 6, D56; as the app) ----------

/**
 * The priority to raise a reported request to: the first of editmeta's allowed values. Jira lists
 * them in the priority scheme's order, highest first, so the first is taken as the highest. Null
 * when priority isn't editable on this request (not on its screen, or no permission), which the
 * response records as not_available. Edit metadata: read:jira-work (held).
 */
export async function getHighestPriorityId(issueKey: string): Promise<string | null> {
  const data = parseJson<unknown>(
    await toResult(await asApp().requestJira(route`/rest/api/3/issue/${issueKey}/editmeta`)),
    'Read edit metadata',
  );
  const allowed = pick(data, 'fields', 'priority', 'allowedValues');
  if (!Array.isArray(allowed) || allowed.length === 0) return null;
  return asId(pick(allowed[0], 'id'));
}

/** Edit issue (PUT /rest/api/3/issue/{key}, write:jira-work, held). */
export async function setIssuePriority(issueKey: string, priorityId: string): Promise<void> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/api/3/issue/${issueKey}?notifyUsers=false`, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify({ fields: { priority: { id: priorityId } } }),
    }),
  );
  if (result.status !== 204 && result.status !== 200) {
    throw new JiraError('Set priority', result.status, result.body);
  }
}

/** A few results are read, so one Jira returns by mistake can't hide the real one. */
const OWN_ISSUE_RESULTS = 10;

/**
 * The security request this app already made for a label, or null. Used before creating one, so a
 * retry finds it. Anyone who can edit an issue can put a label on it, so only an issue this app
 * created in the security project counts (audit C5), and both are checked again on the answer: a
 * search filter Jira ignored can't let a planted issue through. Throws when the app's own account
 * can't be read, because then nothing can be told apart.
 */
export async function findOwnIssueByLabel(
  label: string,
  projectId: string,
): Promise<string | null> {
  if (!/^[a-z0-9-]+$/.test(label) || !/^\d+$/.test(projectId)) {
    throw new Error('Unexpected characters in a label or project');
  }
  const appId = await getAppAccountId();
  if (!appId) throw new Error("Countersign's own account can't be read");
  const jql = `project = ${projectId} AND creator = "${appId}" AND labels = "${label}" ORDER BY created ASC`;
  const data = parseJson<{ issues?: unknown[] }>(
    await toResult(
      await asApp().requestJira(
        route`/rest/api/3/search/jql?jql=${jql}&fields=creator,project&maxResults=${OWN_ISSUE_RESULTS}`,
      ),
    ),
    'Search by label',
  );
  const own = (data.issues ?? []).find(
    (i) =>
      asId(pick(i, 'fields', 'creator', 'accountId')) === appId &&
      asId(pick(i, 'fields', 'project', 'id')) === projectId,
  );
  return own ? asId(pick(own, 'key')) : null;
}

export interface NewIssue {
  projectId: string;
  issueTypeId: string;
  summary: string;
  /** Atlassian Document Format. */
  description: object;
  labels: string[];
}

/** Create issue (POST /rest/api/3/issue, write:jira-work, held), as the app. */
export async function createIssue(input: NewIssue): Promise<{ id: string; key: string }> {
  const data = parseJson<unknown>(
    await toResult(
      await asApp().requestJira(route`/rest/api/3/issue`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({
          fields: {
            project: { id: input.projectId },
            issuetype: { id: input.issueTypeId },
            summary: input.summary,
            description: input.description,
            labels: input.labels,
          },
        }),
      }),
    ),
    'Create issue',
  );
  const id = asId(pick(data, 'id'));
  const key = asId(pick(data, 'key'));
  if (!id || !key) throw new Error('Create issue returned no key');
  return { id, key };
}

/** A "Relates" link between two issues (POST /rest/api/3/issueLink, write:jira-work, held). */
export async function linkRelates(fromKey: string, toKey: string): Promise<void> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/api/3/issueLink`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        type: { name: 'Relates' },
        inwardIssue: { key: fromKey },
        outwardIssue: { key: toKey },
      }),
    }),
  );
  if (result.status !== 201 && result.status !== 200) {
    throw new JiraError('Link issues', result.status, result.body);
  }
}

export interface ProjectInfo {
  id: string;
  key: string;
  name: string;
  issueTypes: { id: string; name: string }[];
}

/**
 * Projects with their issue types, as the admin (like the mappings), for the Security
 * destination picker. Get projects paginated, read:jira-work (held). Sub-task types are left out:
 * they can't be created on their own.
 */
export async function listProjectsWithIssueTypes(): Promise<ProjectInfo[]> {
  const projects: ProjectInfo[] = [];
  let startAt = 0;
  for (let page = 0; page < 20; page += 1) {
    const data = parseJson<{ isLast?: boolean; values?: unknown[] }>(
      await toResult(
        await asUser().requestJira(
          route`/rest/api/3/project/search?expand=issueTypes&startAt=${startAt}&maxResults=50`,
        ),
      ),
      'List projects',
    );
    const values = data.values ?? [];
    for (const v of values) {
      const id = asId(pick(v, 'id'));
      if (!id) continue;
      const types = pick(v, 'issueTypes');
      projects.push({
        id,
        key: asId(pick(v, 'key')) ?? '',
        name: asId(pick(v, 'name')) ?? '',
        issueTypes: (Array.isArray(types) ? types : [])
          .filter((t) => pick(t, 'subtask') !== true)
          .map((t) => ({ id: asId(pick(t, 'id')) ?? '', name: asId(pick(t, 'name')) ?? '' }))
          .filter((t) => t.id !== ''),
      });
    }
    if (data.isLast !== false || values.length === 0) break;
    startAt += values.length;
  }
  return projects;
}

function toTransitionOptions(data: unknown): TransitionOption[] {
  const list = pick(data, 'transitions');
  if (!Array.isArray(list)) return [];
  const options: TransitionOption[] = [];
  for (const t of list) {
    const id = asId(pick(t, 'id'));
    if (!id) continue;
    const fields = pick(t, 'fields');
    const required: TransitionOption['requiredFields'] = [];
    if (typeof fields === 'object' && fields !== null) {
      for (const [key, meta] of Object.entries(fields as Record<string, unknown>)) {
        if (pick(meta, 'required') !== true) continue;
        const allowed = pick(meta, 'allowedValues');
        required.push({
          key,
          allowedValues: Array.isArray(allowed)
            ? allowed
                .map((v) => ({
                  id: asId(pick(v, 'id')) ?? '',
                  name: String(pick(v, 'name') ?? ''),
                }))
                .filter((v) => v.id.length > 0)
            : [],
        });
      }
    }
    const category = pick(t, 'to', 'statusCategory', 'key');
    options.push({
      id,
      name: String(pick(t, 'name') ?? ''),
      toCategory: typeof category === 'string' ? category : null,
      requiredFields: required,
    });
  }
  return options;
}

export type CloseResult =
  | { ok: true; transitionId: string }
  | { ok: false; reason: 'no_transition' | 'http'; status: number | null };

/**
 * Closes a confirmation request as the app once its factor is finished (findings 7 and 22).
 * Best effort: the caller records the outcome in the ledger, and a failure changes nothing
 * else. The request's own gates pass, because its type is never mapped as sensitive.
 */
export async function closeConfirmationRequest(
  issueKey: string,
  outcome: 'passed' | 'other',
): Promise<CloseResult> {
  const listed = await toResult(
    await asApp().requestJira(
      route`/rest/api/3/issue/${issueKey}/transitions?expand=transitions.fields`,
    ),
  );
  if (listed.status !== 200) return { ok: false, reason: 'http', status: listed.status };
  const choice: TransitionChoice | null = chooseCloseTransition(
    toTransitionOptions(JSON.parse(listed.body)),
    outcome,
  );
  if (!choice) return { ok: false, reason: 'no_transition', status: null };
  const result = await toResult(
    await asApp().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        transition: { id: choice.id },
        ...(choice.fields ? { fields: choice.fields } : {}),
      }),
    }),
  );
  if (result.status !== 204 && result.status !== 200) {
    return { ok: false, reason: 'http', status: result.status };
  }
  return { ok: true, transitionId: choice.id };
}

// ---------- permissions, as the signed-in user ----------

async function myPermission(permission: string, issueKey?: string): Promise<boolean> {
  const response = issueKey
    ? await asUser().requestJira(
        route`/rest/api/3/mypermissions?permissions=${permission}&issueKey=${issueKey}`,
      )
    : await asUser().requestJira(route`/rest/api/3/mypermissions?permissions=${permission}`);
  const data = parseJson<unknown>(await toResult(response), 'Check permissions');
  return pick(data, 'permissions', permission, 'havePermission') === true;
}

/** Jira admin (global ADMINISTER), checked on the server for every admin-page call. */
export function isJiraAdmin(): Promise<boolean> {
  return myPermission('ADMINISTER');
}

/** The caller may transition this issue: the agent actions need it. */
export function canTransitionIssue(issueKey: string): Promise<boolean> {
  return myPermission('TRANSITION_ISSUES', issueKey);
}

// ---------- D58: the agent tools' caller check ----------

export interface RawAnswer {
  status: number;
  body: unknown;
}

function jsonOrNull(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}

/** mypermissions as the user, for one permission on one issue. Throws when asUser can't run. */
export async function myPermissionRaw(permission: string, issueKey: string): Promise<RawAnswer> {
  const result = await toResult(
    await asUser().requestJira(
      route`/rest/api/3/mypermissions?permissions=${permission}&issueKey=${issueKey}`,
    ),
  );
  return { status: result.status, body: jsonOrNull(result.body) };
}

/**
 * Get bulk permissions as the app, for another account (the person chatting, from context). The
 * page says checking another user needs Administer Jira; probe P9 tells whether the app has it.
 */
export async function bulkPermissionAsApp(
  accountId: string,
  issueId: string,
  permission: string,
): Promise<RawAnswer> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/api/3/permissions/check`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        accountId,
        projectPermissions: [{ permissions: [permission], issues: [Number(issueId)] }],
      }),
    }),
  );
  return { status: result.status, body: jsonOrNull(result.body) };
}

/**
 * The issue a tool names, read as the app; null when Jira says it doesn't exist. Nothing about
 * it is returned to the caller until the caller check passes.
 */
export async function lookupIssueAsApp(
  issueKey: string,
): Promise<{ id: string; key: string } | null> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=project`),
  );
  if (result.status === 404) return null;
  const data = parseJson<unknown>(result, 'Get issue');
  const id = asId(pick(data, 'id'));
  const key = asId(pick(data, 'key'));
  return id && key ? { id, key } : null;
}

// ---------- people, for the directory import (as the admin) ----------

function toFoundUser(u: unknown): FoundUser | null {
  const accountId = asId(pick(u, 'accountId'));
  if (!accountId || accountId === 'unknown') return null;
  const type = pick(u, 'accountType');
  const email = pick(u, 'emailAddress');
  return {
    accountId,
    accountType: typeof type === 'string' ? type : null,
    active: pick(u, 'active') === true,
    emailAddress: typeof email === 'string' && email.length > 0 ? email : null,
  };
}

/**
 * Jira's user search (prefix match on name and email), as the admin running the import, so the
 * emails they may see are visible. The caller decides which result, if any, is an exact match.
 */
export async function searchUsers(text: string): Promise<FoundUser[]> {
  const result = await toResult(
    await asUser().requestJira(route`/rest/api/3/user/search?query=${text}&maxResults=20`),
  );
  const data = parseJson<unknown>(result, 'Search users');
  return Array.isArray(data) ? data.map(toFoundUser).filter((u): u is FoundUser => u !== null) : [];
}

/** One account by id, or null when Jira doesn't know it. */
export async function getUser(accountId: string): Promise<FoundUser | null> {
  const result = await toResult(
    await asUser().requestJira(route`/rest/api/3/user?accountId=${accountId}`),
  );
  if (result.status === 404) return null;
  return toFoundUser(parseJson<unknown>(result, 'Get user'));
}

/**
 * A person's display name, as the app, for the manager's approval question (D34). Null when Jira
 * doesn't know the account or hides the name. Shown to the approver only; never stored or logged.
 */
export async function getDisplayName(accountId: string): Promise<string | null> {
  const result = await toResult(
    await asApp().requestJira(route`/rest/api/3/user?accountId=${accountId}`),
  );
  if (result.status !== 200) return null;
  const name = pick(JSON.parse(result.body) as unknown, 'displayName');
  return typeof name === 'string' && name.trim().length > 0 ? name.trim() : null;
}

// ---------- service desks and request types (admin page) ----------

export interface ServiceDeskInfo {
  id: string;
  projectId: string;
  projectKey: string;
  projectName: string;
}

export async function listServiceDesks(): Promise<ServiceDeskInfo[]> {
  const desks: ServiceDeskInfo[] = [];
  let start = 0;
  for (let page = 0; page < 20; page += 1) {
    const result = await toResult(
      await asUser().requestJira(route`/rest/servicedeskapi/servicedesk?start=${start}&limit=50`),
    );
    const data = parseJson<{ isLastPage?: boolean; values?: Record<string, unknown>[] }>(
      result,
      'List service desks',
    );
    const values = data.values ?? [];
    for (const v of values) {
      const id = asId(v.id);
      const projectId = asId(v.projectId);
      if (!id || !projectId) continue;
      desks.push({
        id,
        projectId,
        projectKey: asId(v.projectKey) ?? '',
        projectName: asId(v.projectName) ?? '',
      });
    }
    if (data.isLastPage !== false || values.length === 0) break;
    start += values.length;
  }
  return desks;
}

export interface RequestTypeInfo {
  id: string;
  name: string;
  hidden: boolean;
}

export async function listRequestTypes(serviceDeskId: string): Promise<RequestTypeInfo[]> {
  const types: RequestTypeInfo[] = [];
  let start = 0;
  for (let page = 0; page < 20; page += 1) {
    const result = await toResult(
      await asUser().requestJira(
        route`/rest/servicedeskapi/servicedesk/${serviceDeskId}/requesttype?start=${start}&limit=50`,
      ),
    );
    const data = parseJson<{
      isLastPage?: boolean;
      values?: { id: string; name: string; groupIds?: string[] }[];
    }>(result, 'List request types');
    const values = data.values ?? [];
    for (const v of values) {
      types.push({ id: String(v.id), name: v.name, hidden: isHiddenRequestType(v.groupIds) });
    }
    if (data.isLastPage !== false || values.length === 0) break;
    start += values.length;
  }
  return types;
}

// ---------- open requests in covered spaces (backfill, mapping preview) ----------

export interface OpenRequest {
  issueId: string;
  issueKey: string;
  projectId: string | null;
  requestTypeId: string | null;
  /** D82: the reporter now, as the search index has it; null when the result has none. */
  reporterId: string | null;
}

export interface OpenRequestPage {
  issues: OpenRequest[];
  nextPageToken: string | null;
}

/** One page of open requests in the given projects, as the app. JQL is bounded by project. */
export async function searchOpenRequests(
  projectIds: readonly string[],
  typeFieldId: string,
  nextPageToken: string | null,
  pageSize = 100,
  createdWithinDays: number | null = null,
): Promise<OpenRequestPage> {
  const ids = projectIds.filter((id) => /^\d+$/.test(id));
  if (ids.length === 0) return { issues: [], nextPageToken: null };
  const recent =
    createdWithinDays !== null && Number.isInteger(createdWithinDays) && createdWithinDays > 0
      ? ` AND created >= -${createdWithinDays}d`
      : '';
  const jql = `project in (${ids.join(', ')}) AND statusCategory != Done${recent} ORDER BY created ASC`;
  const fields = `project,reporter,${typeFieldId}`;
  const response = nextPageToken
    ? await asApp().requestJira(
        route`/rest/api/3/search/jql?jql=${jql}&fields=${fields}&maxResults=${pageSize}&nextPageToken=${nextPageToken}`,
      )
    : await asApp().requestJira(
        route`/rest/api/3/search/jql?jql=${jql}&fields=${fields}&maxResults=${pageSize}`,
      );
  const data = parseJson<{ issues?: unknown[]; nextPageToken?: string; isLast?: boolean }>(
    await toResult(response),
    'Search open requests',
  );
  const issues: OpenRequest[] = [];
  for (const issue of data.issues ?? []) {
    const issueId = asId(pick(issue, 'id'));
    const issueKey = asId(pick(issue, 'key'));
    if (!issueId || !issueKey) continue;
    issues.push({
      issueId,
      issueKey,
      projectId: asId(pick(issue, 'fields', 'project', 'id')),
      requestTypeId: asId(pick(issue, 'fields', typeFieldId, 'requestType', 'id')),
      reporterId: asId(pick(issue, 'fields', 'reporter', 'accountId')),
    });
  }
  const more = data.isLast === false && typeof data.nextPageToken === 'string';
  return { issues, nextPageToken: more ? (data.nextPageToken ?? null) : null };
}

export interface DoneIssue {
  issueId: string;
  statusId: string | null;
  statusName: string | null;
}

/** At most this many ids in one search, so the JQL stays short. */
export const DONE_SEARCH_BATCH = 50;

/**
 * D43: which of these requests are in a Done status, with that status. Ids that aren't numbers
 * are dropped before the JQL is built. A failed search throws; the sweep logs it and moves on.
 */
export async function searchDoneIssues(issueIds: readonly string[]): Promise<DoneIssue[]> {
  const ids = issueIds.filter((id) => /^\d+$/.test(id)).slice(0, DONE_SEARCH_BATCH);
  if (ids.length === 0) return [];
  const jql = `id in (${ids.join(', ')}) AND statusCategory = Done`;
  const data = parseJson<{ issues?: unknown[] }>(
    await toResult(
      await asApp().requestJira(
        route`/rest/api/3/search/jql?jql=${jql}&fields=status&maxResults=${DONE_SEARCH_BATCH}`,
      ),
    ),
    'Search done requests',
  );
  const done: DoneIssue[] = [];
  for (const issue of data.issues ?? []) {
    const issueId = asId(pick(issue, 'id'));
    if (!issueId) continue;
    const name = pick(issue, 'fields', 'status', 'name');
    done.push({
      issueId,
      statusId: asId(pick(issue, 'fields', 'status', 'id')),
      statusName: typeof name === 'string' ? name : null,
    });
  }
  return done;
}

// ---------- step 12's demo data (D68): as the admin who clicks, but the raise as the app ----------

/**
 * Creates a JSM customer as the signed-in admin (Create customer needs the Jira Administrator
 * global permission, which the app account doesn't have). 201: the new account id. 409 (with
 * strictConflictStatusCode): the address already has an account; Jira doesn't say whose.
 */
export async function createCustomerAsUser(
  email: string,
  displayName: string,
): Promise<{ kind: 'created'; accountId: string } | { kind: 'exists' }> {
  const result = await toResult(
    await asUser().requestJira(route`/rest/servicedeskapi/customer?strictConflictStatusCode=true`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ email, displayName }),
    }),
  );
  if (result.status === 409) return { kind: 'exists' };
  const id = asId(pick(parseJson<unknown>(result, 'Create customer'), 'accountId'));
  if (!id) throw new Error('Create customer: no account id in the response');
  return { kind: 'created', accountId: id };
}

export interface RaisedDemoRequest extends CreatedRequest {
  /** False when the type has no description field, or its fields couldn't be read (D76). */
  descriptionSent: boolean;
}

/** Why a demo request wasn't raised, for the admin's eyes: `message` is never logged (D76). */
export interface DemoRaiseRefused {
  refused: { status: number; i18nKey: string | null; message: string | null };
}

/**
 * Raises a demo scenario's request as the app, on someone's behalf. Raising it as the admin ended
 * in NEEDS_AUTHENTICATION_ERR on a fresh production site (19 Dec) although they had allowed access
 * and could raise it themselves. The type's fields are read first, as the admin: the description
 * goes in only when the type lists it, because JSM refuses a field the type doesn't have (D76,
 * seen on the 15 Dec site run). A refusal is returned with Jira's reason, and logged with JSM's i18n
 * key only. It never throws NeedsAuthenticationError: the raise is the app's, so asking the admin to
 * allow access couldn't help.
 */
export async function raiseDemoRequest(input: {
  serviceDeskId: string;
  requestTypeId: string;
  onBehalfOf: string;
  summary: string;
  description: string;
  /** The neutral sentence for any other required text field. */
  field: string;
}): Promise<RaisedDemoRequest | DemoRaiseRefused> {
  const fields = await readTypeFields(asUser, input.serviceDeskId, input.requestTypeId);
  const values = requestFieldValues(
    fields,
    { summary: input.summary, description: input.description },
    input.field,
  );
  let result: HttpResult;
  try {
    result = await toResult(
      await asApp().requestJira(route`/rest/servicedeskapi/request`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({
          serviceDeskId: input.serviceDeskId,
          requestTypeId: input.requestTypeId,
          raiseOnBehalfOf: input.onBehalfOf,
          requestFieldValues: values,
        }),
      }),
    );
  } catch (error) {
    if (!(error instanceof NeedsAuthenticationError)) throw error;
    // Forge reports this without Jira's answer, so there is no reason to pass on.
    result = { status: 401, body: '' };
  }
  if (result.status < 200 || result.status >= 300) {
    const { i18nKey, message } = readJsmError(result.body);
    const key = i18nKey ? [`key=${i18nKey}`] : [];
    console.warn(`Demo raise refused: ${summariseHttp(result.status, result.body, 300, key)}`);
    return { refused: { status: result.status, i18nKey, message } };
  }
  const created = readCreatedRequest(parseJson<unknown>(result, 'Raise demo request'));
  if (!created) throw new Error('Raise demo request: no issue in the response');
  return { ...created, descriptionSent: Object.hasOwn(values, 'description') };
}

/**
 * Sets an issue's description as the signed-in admin (Edit issue: write:jira-work; the
 * description takes ADF), for a demo request whose type has no description field (D76).
 * Returns Jira's status: 204 when set. Edit issue doesn't check screens, so the field only
 * has to be on the issue type's field configuration.
 */
export async function setDescriptionAsUser(
  issueIdOrKey: string,
  paragraphs: readonly string[],
): Promise<number> {
  const result = await toResult(
    await asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify({ fields: { description: paragraphsToAdf(paragraphs) } }),
    }),
  );
  return result.status;
}

/** Deletes an issue as the signed-in admin. True when deleted or already gone. */
export async function deleteIssueAsUser(issueIdOrKey: string): Promise<boolean> {
  const result = await toResult(
    await asUser().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, { method: 'DELETE' }),
  );
  return result.status === 204 || result.status === 404;
}
