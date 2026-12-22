// Working hours (D18): 08:00 to 18:00, Monday to Friday, in the subject's Jira time zone.
// No Forge imports.

export const WORK_START_HOUR = 8;
export const WORK_END_HOUR = 18;
export const DEFAULT_FALLBACK_ZONE = 'UTC';

/** True when the zone is a time zone name the runtime understands. */
export function isValidTimeZone(zone: string | null | undefined): zone is string {
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export interface ZoneChoice {
  zone: string;
  source: 'subject' | 'fallback' | 'utc';
}

/** The subject's zone if valid, else the admin's fallback zone if valid, else UTC. */
export function chooseZone(
  subjectZone: string | null | undefined,
  fallbackZone: string | null | undefined,
): ZoneChoice {
  if (isValidTimeZone(subjectZone)) return { zone: subjectZone, source: 'subject' };
  if (isValidTimeZone(fallbackZone)) return { zone: fallbackZone, source: 'fallback' };
  return { zone: DEFAULT_FALLBACK_ZONE, source: 'utc' };
}

export interface LocalTime {
  weekday: number; // 1 = Monday ... 7 = Sunday
  hour: number;
  minute: number;
}

const WEEKDAYS: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

/** The weekday, hour and minute of an instant in a time zone. */
export function localTime(instantMs: number, zone: string): LocalTime {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instantMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    weekday: WEEKDAYS[get('weekday')] ?? 0,
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
  };
}

/** Outside 08:00 to 18:00 Monday to Friday in the zone. 08:00 is inside, 18:00 is outside. */
export function isOutsideWorkingHours(instantMs: number, zone: string): boolean {
  const t = localTime(instantMs, zone);
  if (t.weekday < 1 || t.weekday > 5) return true;
  return t.hour < WORK_START_HOUR || t.hour >= WORK_END_HOUR;
}
