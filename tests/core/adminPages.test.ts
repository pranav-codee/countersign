// D77: setup is Countersign's Configure page and the Apps sidebar item is the ledger export. The
// links are built from the app id and the environment id, so the app id here must match the
// manifest's, and the manifest must keep that layout (one plain entry, one useAsConfig entry).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { adminPagePaths, APP_UUID, SETUP_PAGE_NAME } from '../../src/core/adminPages';

const manifest = readFileSync(join(__dirname, '..', '..', 'manifest.yml'), 'utf8');

/** The jira:adminPage entries, as "key: property, property" lines. */
function adminPages(): Record<string, string> {
  const block = /^ {2}jira:adminPage:\n((?: {4}.*\n|\s*\n)+)/m.exec(manifest)?.[1] ?? '';
  const entries: Record<string, string> = {};
  for (const part of block.split(/^ {4}- /m).slice(1)) {
    const key = /^key:\s*(\S+)/.exec(part)?.[1] ?? '';
    entries[key] = part;
  }
  return entries;
}

describe('the admin pages (D77)', () => {
  it("APP_UUID is the manifest's app id", () => {
    expect(manifest).toMatch(new RegExp(`^ {2}id: ari:cloud:ecosystem::app/${APP_UUID}\\s*$`, 'm'));
  });

  it('setup is the Configure page and the ledger export is the one sidebar entry', () => {
    const pages = adminPages();
    expect(Object.keys(pages)).toEqual(['setup', 'ledger-export']);
    expect(pages.setup).toMatch(/^ {6}useAsConfig: true$/m);
    expect(pages.setup).toMatch(/^ {6}render: native$/m);
    expect(pages['ledger-export']).not.toMatch(/useAsConfig|useAsGetStarted|render:/);
    expect(pages['ledger-export']).toMatch(/^ {6}title: Countersign ledger export$/m);
    expect(pages['ledger-export']).toMatch(/^ {8}function: dashboard-resolver$/m);
    expect(pages['ledger-export']).toMatch(/^ {8}hasGlobalPermission: ADMINISTER$/m);
    expect(manifest).toMatch(
      /^ {2}- key: ledger-export\n(?: {4}#.*\n)* {4}path: static\/ledger-export\/build$/m,
    );
  });

  it('builds the Configure and sidebar addresses from the jira:adminPage doc', () => {
    expect(adminPagePaths('9d1c-env')).toEqual({
      configure: `/jira/settings/apps/configure/${APP_UUID}/9d1c-env`,
      ledgerExport: `/jira/settings/apps/${APP_UUID}/9d1c-env`,
    });
    expect(adminPagePaths(undefined)).toBeNull();
    expect(adminPagePaths('')).toBeNull();
  });

  it('messages name the setup page by where it now is', () => {
    expect(SETUP_PAGE_NAME).toBe("Countersign's Configure page (Administration, Connected apps)");
  });
});
