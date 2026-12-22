import { describe, expect, it } from 'vitest';
import { chooseZone, isOutsideWorkingHours, isValidTimeZone, localTime } from '../../src/core/time';

// Wednesday 3 Dec 2025 in UTC.
const wed = (h: number, m = 0) => Date.UTC(2025, 11, 3, h, m);

describe('isOutsideWorkingHours', () => {
  it.each([
    [7, 59, true],
    [8, 0, false],
    [12, 0, false],
    [17, 59, false],
    [18, 0, true],
    [23, 30, true],
  ])('Wednesday %i:%i UTC is outside: %s', (h, m, outside) => {
    expect(isOutsideWorkingHours(wed(h, m), 'UTC')).toBe(outside);
  });

  it('treats Saturday and Sunday as outside all day', () => {
    expect(isOutsideWorkingHours(Date.UTC(2025, 11, 6, 12, 0), 'UTC')).toBe(true);
    expect(isOutsideWorkingHours(Date.UTC(2025, 11, 7, 12, 0), 'UTC')).toBe(true);
  });

  it('judges the instant in the given zone, including the weekday', () => {
    // Friday 5 Dec 2025 23:00 UTC is Saturday 10:00 in Sydney (UTC+11 in summer).
    const instant = Date.UTC(2025, 11, 5, 23, 0);
    expect(isOutsideWorkingHours(instant, 'UTC')).toBe(true);
    expect(localTime(instant, 'Australia/Sydney')).toEqual({ weekday: 6, hour: 10, minute: 0 });
    // Wednesday 14:00 UTC is 09:00 in New York in winter (UTC-5).
    expect(isOutsideWorkingHours(wed(14), 'America/New_York')).toBe(false);
    expect(isOutsideWorkingHours(wed(12, 30), 'America/New_York')).toBe(true);
  });

  it('follows daylight saving time', () => {
    // Monday 30 Mar 2026, after the switch to BST (UTC+1): 07:30 UTC is 08:30 in London.
    const afterSwitch = Date.UTC(2026, 2, 30, 7, 30);
    expect(isOutsideWorkingHours(afterSwitch, 'Europe/London')).toBe(false);
    // Monday 23 Mar 2026, still GMT: 07:30 UTC is 07:30 in London.
    const beforeSwitch = Date.UTC(2026, 2, 23, 7, 30);
    expect(isOutsideWorkingHours(beforeSwitch, 'Europe/London')).toBe(true);
  });
});

describe('chooseZone', () => {
  it("prefers the subject's zone", () => {
    expect(chooseZone('Asia/Kolkata', 'UTC')).toEqual({ zone: 'Asia/Kolkata', source: 'subject' });
  });

  it('falls back to the admin zone when the subject has none or an unknown one', () => {
    expect(chooseZone(null, 'Europe/Paris')).toEqual({ zone: 'Europe/Paris', source: 'fallback' });
    expect(chooseZone('Mars/Olympus', 'Europe/Paris').source).toBe('fallback');
  });

  it('uses UTC when neither zone is usable', () => {
    expect(chooseZone(null, 'nowhere')).toEqual({ zone: 'UTC', source: 'utc' });
  });

  it('validates zone names', () => {
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone('Not/AZone')).toBe(false);
  });
});
