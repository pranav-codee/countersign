// Where the export page's Settings line leads (D77). The bridge is passed in, so tests can fake it.
import { adminPagePaths } from '../../../src/core/adminPages';

/** The setup page's address, or null when the context doesn't name the environment. */
export async function setupPath(
  getContext: () => Promise<{ environmentId?: string }>,
): Promise<string | null> {
  try {
    return adminPagePaths((await getContext()).environmentId)?.configure ?? null;
  } catch {
    return null;
  }
}
