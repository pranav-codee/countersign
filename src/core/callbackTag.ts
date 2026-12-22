// The reveal token's number tag (step 5, D55). Server only: it uses Node's crypto, which a UI Kit
// bundle can't resolve, so nothing under src/ui may import this module (tests/core/uiBundle.test.ts).
import { createHmac } from 'crypto';

/**
 * Ties a reveal to the number it showed, without storing the number: an HMAC under the phone
 * hash key of the check and the number's keyed hash, cut to 16 hex characters. It is different
 * on every check, so it can't link two checks to one number.
 */
export function numberTag(hashKey: Buffer, checkId: string, phoneHash: string): string {
  return createHmac('sha256', hashKey)
    .update(`countersign/callback/${checkId}/${phoneHash}`, 'utf8')
    .digest('hex')
    .slice(0, 16);
}
