// Where Countersign's two Jira admin pages live (D77). Setup is the Configure page, opened from
// admin.atlassian.com (Connected apps, countersign, the ... menu, Configure; Jira's Manage apps moved
// there, seen 16 Dec), and isn't in the Apps sidebar (jira:adminPage useAsConfig). The sidebar item is the
// Countersign ledger export page. No Node or Forge imports: the UI and the validator's messages
// both use this.

/** The app's id from manifest.yml (`app.id` without its ARI prefix); a test keeps them equal. */
export const APP_UUID = 'e82240d4-a608-479f-90a3-601dc676b99a';

/** How messages name the setup page, since it has no sidebar item. */
export const SETUP_PAGE_NAME = "Countersign's Configure page (Administration, Connected apps)";

/** The dashboard's link text for setup: "Settings: open Countersign's Configure page." */
export const SETUP_LINK_TEXT = "Countersign's Configure page";

export const LEDGER_EXPORT_PAGE_NAME = 'Countersign ledger export page';

export interface AdminPagePaths {
  /** Setup: `/jira/settings/apps/configure/{appId}/{envId}`. */
  configure: string;
  /** The ledger export: `/jira/settings/apps/{appId}/{envId}`. */
  ledgerExport: string;
}

/** The jira:adminPage addresses, relative to the site; null until the context has loaded. */
export function adminPagePaths(
  environmentId: string | undefined,
  appId: string = APP_UUID,
): AdminPagePaths | null {
  if (!environmentId) return null;
  const tail = `${encodeURIComponent(appId)}/${encodeURIComponent(environmentId)}`;
  return {
    configure: `/jira/settings/apps/configure/${tail}`,
    ledgerExport: `/jira/settings/apps/${tail}`,
  };
}
