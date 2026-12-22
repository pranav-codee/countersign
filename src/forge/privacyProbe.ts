// Probe P7: does privacy.reportPersonalData work with the scopes the app holds? It runs only in
// the development environment, from a button on the admin page, and only with the two test
// accounts Atlassian publishes for this purpose (user privacy guide, "Testing"). The Forge
// scopes page lists report:personal-data for the privacy API. The app holds it from D52 (9 Dec),
// so a pass is expected once the upgrade's consent is approved; a 401 or 403 means it hasn't been.
// Logs carry statuses, counts and the redacted rejection only, never an account id.
import { getAppContext, privacy } from '@forge/api';
import type { ActionResponse } from './contracts';
import { describeRejection } from './errorDetail';

/** Atlassian's published test accounts, not people. */
const CLOSED_TEST_ACCOUNT = '5be24ba3f91c106033269289';
const ACTIVE_TEST_ACCOUNT = '5be24ad8b1653240376955d2';
const SINCE = '2020-01-01T00:00:00.000Z';

/** The development environment. Unreadable (outside the Forge runtime) is not development. */
export function isDevelopment(): boolean {
  try {
    return getAppContext().environmentType === 'DEVELOPMENT';
  } catch {
    return false;
  }
}

export async function runPrivacyProbe(): Promise<ActionResponse> {
  if (!isDevelopment()) {
    return {
      ok: false,
      tone: 'error',
      message: 'Probes run only in the development environment.',
    };
  }
  const started = Date.now();
  try {
    const updates = await privacy.reportPersonalData([
      { accountId: CLOSED_TEST_ACCOUNT, updatedAt: SINCE },
      { accountId: ACTIVE_TEST_ACCOUNT, updatedAt: SINCE },
    ]);
    const statusOf = (id: string) => updates.find((u) => u.accountId === id)?.status ?? 'none';
    const closed = statusOf(CLOSED_TEST_ACCOUNT);
    const active = statusOf(ACTIVE_TEST_ACCOUNT);
    console.log(
      `P7 privacy probe ok closedTest=${closed} activeTest=${active} updates=${updates.length} ms=${Date.now() - started}`,
    );
    const pass = closed === 'closed';
    return {
      ok: pass,
      tone: pass ? 'success' : 'warning',
      message: pass
        ? `P7 passed: the closed test account was reported closed (active test account: ${active}).`
        : `P7 ran without an error, but the closed test account came back "${closed}". Send me the forge logs.`,
    };
  } catch (error) {
    // reportPersonalData rejects with the raw HTTP response on anything but 200 or 204, so read
    // its status, safe headers and body (1.1.3); "UNKNOWN: {}" told us nothing.
    const { status, statusLine, detail } = await describeRejection(error);
    console.warn(
      `P7 privacy probe failed ms=${Date.now() - started} status=${status ?? '-'} detail=${detail}`,
    );
    const refused = status === 401 || status === 403;
    return {
      ok: false,
      tone: 'error',
      message: refused
        ? `P7 failed: ${statusLine ?? `HTTP ${status}`}. The app declares the report:personal-data scope from this version, so the upgrade's consent may not have been approved yet. Check that forge install --upgrade ran and was approved, then send me the forge logs.`
        : `P7 failed: ${detail}. Send me the forge logs.`,
    };
  }
}
