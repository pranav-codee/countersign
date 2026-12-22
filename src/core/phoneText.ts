// Phone wording with no crypto, so a UI Kit resource can import it (tests/core/uiBundle.test.ts).
export const PHONE_FORMAT_HINT =
  'Use the international format with the country code, like +1 202 555 0143.';

/** Country codes of one and two digits (E.164); every other code here has three. */
const TWO_DIGIT_CODES = new Set(
  (
    '20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 ' +
    '65 66 81 82 84 86 90 91 92 93 94 95 98'
  ).split(' '),
);

function countryCodeLength(digits: string): number {
  if (digits.startsWith('1') || digits.startsWith('7')) return 1;
  return TWO_DIGIT_CODES.has(digits.slice(0, 2)) ? 2 : 3;
}

/** Threes from the left, never leaving one digit alone: 4445556 is 444 5556. */
function groupsOfThree(digits: string): string[] {
  const groups: string[] = [];
  let rest = digits;
  while (rest.length > 4) {
    groups.push(rest.slice(0, 3));
    rest = rest.slice(3);
  }
  return rest ? [...groups, rest] : groups;
}

/**
 * A stored number spaced for reading aloud or dialling: +12025550101 is +1 202 555 0101. Only
 * spaces are added. Outside +1 the groups are for the eye, not the country's own convention.
 * Anything that isn't + and digits is returned as it is.
 */
export function readablePhone(e164: string): string {
  if (!/^\+\d{4,15}$/.test(e164)) return e164;
  const digits = e164.slice(1);
  const n = countryCodeLength(digits);
  return [`+${digits.slice(0, n)}`, ...groupsOfThree(digits.slice(n))].join(' ');
}
