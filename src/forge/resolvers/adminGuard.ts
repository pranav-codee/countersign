// The Jira-admin guard shared by the admin page and the dashboard (Q4): every function checks on
// the server that the caller holds global ADMINISTER, whatever the module's display conditions.
import { UPGRADE_PENDING_ADMIN_TEXT } from '../../core/panelView';
import { rethrowIfConsentNeeded } from '../context';
import { isJiraAdmin } from '../jira';
import { isUpgradePending } from '../schema';
import { describeError } from '../sql/db';

export const NOT_ADMIN = 'Only Jira admins can change Countersign settings.';
export const NOT_ADMIN_DASHBOARD = 'Only Jira admins can see the Countersign dashboard.';

export async function asAdmin<T>(
  name: string,
  run: () => Promise<T | { error: string }>,
  notAdmin: string = NOT_ADMIN,
): Promise<T | { error: string }> {
  try {
    if (!(await isJiraAdmin())) return { error: notAdmin };
    return await run();
  } catch (error) {
    rethrowIfConsentNeeded(error);
    const message = describeError(error);
    if (await isUpgradePending(error)) {
      console.warn(`${name} refused: database upgrade pending: ${message}`);
      return { error: UPGRADE_PENDING_ADMIN_TEXT };
    }
    console.error(`${name} failed: ${message}`);
    return { error: `Something went wrong: ${message}` };
  }
}
