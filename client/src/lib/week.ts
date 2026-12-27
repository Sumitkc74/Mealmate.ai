import type { DayName } from '@/types';

export const DAYS_OF_WEEK: DayName[] = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

/**
 * Returns the Monday of the week containing `date` in the user's LOCAL
 * timezone, encoded as 00:00 UTC on that calendar date (so toIsoDate
 * yields the local Monday the server stores as weekStartDate).
 * Using the UTC date jumped to next week on Sunday afternoon in the
 * Americas (already Monday in UTC).
 */
export function startOfWeekMondayUTC(date: Date = new Date()): Date {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dow = d.getUTCDay(); // 0 = Sun ... 6 = Sat
  const diff = (dow + 6) % 7; // days since Monday
  d.setUTCDate(d.getUTCDate() - diff);
  return d;
}

export function addDays(date: Date, days: number): Date {
  const d = new Date(date.getTime());
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

/** ISO date `YYYY-MM-DD` (no time component) — what the server expects. */
export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Today as an ISO date in the user's LOCAL timezone. Using the UTC date
 * (toIsoDate(new Date())) marks today as past on Monday evening in the
 * Americas, when UTC has already rolled to Tuesday.
 */
export function todayIsoLocal(date: Date = new Date()): string {
  return toIsoDate(new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())));
}

/** "Apr 26 – May 2, 2026"; across New Year both years show. */
export function formatWeekRange(weekStart: Date): string {
  const end = addDays(weekStart, 6);
  const fmt = (d: Date) =>
    d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const startYear = weekStart.getUTCFullYear();
  const endYear = end.getUTCFullYear();
  return startYear === endYear
    ? `${fmt(weekStart)} – ${fmt(end)}, ${endYear}`
    : `${fmt(weekStart)}, ${startYear} – ${fmt(end)}, ${endYear}`;
}

export function isSameWeek(a: Date, b: Date): boolean {
  return startOfWeekMondayUTC(a).getTime() === startOfWeekMondayUTC(b).getTime();
}
