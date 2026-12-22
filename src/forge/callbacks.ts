// D34: agents who recorded a callback on a check may not also approve it. Every
// separation-of-duties check reads them from here, so there is one source (audit finding 12).
// Step 5: every callback row counts, whatever its outcome (decision 6).
import { CALLBACK_TYPE } from '../core/types';
import { listFactors } from './sql/records';

export async function callbackAgentIds(checkId: string): Promise<string[]> {
  const ids = (await listFactors(checkId))
    .filter((f) => f.type === CALLBACK_TYPE)
    .map((f) => f.sentByAccountId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  return [...new Set(ids)];
}
