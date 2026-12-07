/**
 * Week identity, server-side.
 *
 * A meal plan's week is identified by the Monday of that week encoded
 * as 00:00 UTC on the Monday's calendar date — the same encoding the
 * client produces from its LOCAL Monday (client/src/lib/week.ts
 * startOfWeekMondayUTC + toIsoDate). Every server entry point that
 * accepts or derives a weekStartDate normalizes through here, so
 * "2026-01-07" (Wednesday), "2026-01-05T15:00:00Z" and "2026-01-05"
 * are one week, not three distinct (user, weekStartDate) rows.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Monday 00:00 UTC of the week containing the date's UTC calendar day. */
export function mondayOfWeekUTC(date: Date): Date {
  const monday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const diff = (monday.getUTCDay() + 6) % 7; // days since Monday
  monday.setUTCDate(monday.getUTCDate() - diff);
  return monday;
}

/** Normalize any weekStartDate input to its Monday 00:00 UTC. */
export function normalizeWeekStartDate(input: Date | string): Date {
  const date = input instanceof Date ? input : new Date(input);
  return mondayOfWeekUTC(date);
}

/**
 * Parse a client-supplied week start (`YYYY-MM-DD`, the client's local
 * Monday). Returns the normalized Monday, or null when unparsable so
 * callers can fall back instead of writing an Invalid Date.
 */
export function parseWeekStartDate(input: unknown): Date | null {
  if (typeof input !== 'string') return null;
  const match = input.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  // Reject rolled-over dates like 2026-02-31.
  if (
    date.getUTCFullYear() !== Number(match[1]) ||
    date.getUTCMonth() !== Number(match[2]) - 1 ||
    date.getUTCDate() !== Number(match[3])
  ) {
    return null;
  }
  return mondayOfWeekUTC(date);
}

/**
 * The calendar date (as UTC midnight) that `now` falls on in `timeZone`,
 * or null for an unknown zone. This is what lets chat resolve "today" /
 * "this week" in the user's local timezone instead of UTC — on Sunday
 * afternoon in the Americas it is already Monday in UTC, and a UTC
 * Monday would write next week's plan.
 */
export function calendarDateInTimezone(now: Date, timeZone: string | undefined): Date | null {
  if (!timeZone) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const [year, month, day] = [get('year'), get('month'), get('day')];
    if (!year || !month || !day) return null;
    return new Date(Date.UTC(year, month - 1, day));
  } catch {
    return null; // unknown IANA zone: caller falls back to UTC
  }
}

/**
 * Monday of the current week for a chat request. Priority: the
 * client's explicit weekStartDate (its local Monday), then the
 * client's timezone, then UTC (the previous behaviour).
 */
export function currentWeekStart(options: {
  weekStartDate?: string;
  timezone?: string;
  now?: Date;
}): Date {
  const fromClient = parseWeekStartDate(options.weekStartDate);
  if (fromClient) return fromClient;
  const now = options.now ?? new Date();
  const localToday = calendarDateInTimezone(now, options.timezone);
  return mondayOfWeekUTC(localToday ?? now);
}

export function addWeeks(date: Date, weeks: number): Date {
  return new Date(date.getTime() + weeks * 7 * DAY_MS);
}
