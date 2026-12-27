import { describe, it, expect } from 'vitest';
import { formatWeekRange, startOfWeekMondayUTC, toIsoDate, todayIsoLocal } from '@/lib/week';
import { extractMealsFromPlan, generateIcsString } from '@/lib/calendarExport';
import type { MealPlan } from '@/types';

describe('startOfWeekMondayUTC (local week)', () => {
  it('Sunday afternoon local time still belongs to the week ending that Sunday', () => {
    // 2026-12-06 is a Sunday; 16:00 local is already Monday in UTC for
    // the Americas — the old UTC calculation jumped to the next week.
    const sundayAfternoon = new Date(2026, 11, 6, 16, 0, 0);
    expect(sundayAfternoon.getDay()).toBe(0);
    expect(toIsoDate(startOfWeekMondayUTC(sundayAfternoon))).toBe('2026-11-30');
  });

  it('Monday local time starts a new week', () => {
    const monday = new Date(2026, 11, 7, 0, 30, 0);
    expect(toIsoDate(startOfWeekMondayUTC(monday))).toBe('2026-12-07');
  });

  it('today is the local calendar date, not the UTC date', () => {
    // Monday 19:00 local in the Americas is already Tuesday in UTC; the
    // planner must not treat Monday as a past, view-only day that evening.
    const mondayEvening = new Date(2026, 11, 21, 19, 0, 0);
    expect(todayIsoLocal(mondayEvening)).toBe('2026-12-21');
  });
});

describe('calendar export dates', () => {
  const plan = {
    id: 'p1',
    user: 'u1',
    weekStartDate: '2026-10-12T00:00:00.000Z', // a Monday
    days: [
      {
        day: 'Monday',
        breakfast: { id: 'r1', title: 'Toast' },
        lunch: null,
        dinner: null,
      },
      {
        day: 'Sunday',
        breakfast: null,
        lunch: null,
        dinner: { id: 'r2', title: 'Soup' },
      },
    ],
  } as unknown as MealPlan;

  it('keeps meals on their local calendar day', () => {
    const events = extractMealsFromPlan(plan);
    expect(events[0]?.date.getFullYear()).toBe(2026);
    expect(events[0]?.date.getMonth()).toBe(9);
    expect(events[0]?.date.getDate()).toBe(12);
    expect(events[1]?.date.getDate()).toBe(18);
  });

  it('exports Monday breakfast at 08:00 local time', () => {
    const ics = generateIcsString(plan);
    const expected = new Date(2026, 9, 12, 8, 0, 0)
      .toISOString()
      .replace(/[-:]/g, '')
      .split('.')[0];
    expect(ics).toContain(`DTSTART:${expected}Z`);
  });
});

describe('formatWeekRange', () => {
  it('shows both years across New Year', () => {
    expect(formatWeekRange(new Date(Date.UTC(2026, 11, 27)))).toBe(
      'Dec 27, 2026 – Jan 2, 2027'
    );
  });
  it('shows one year within a year', () => {
    expect(formatWeekRange(new Date(Date.UTC(2026, 3, 26)))).toBe(
      'Apr 26 – May 2, 2026'
    );
  });
});
