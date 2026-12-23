import { addDays, toIsoDate } from '@/lib/week';

/**
 * The three 7-day ranges the nutrition page can show. All ranges are
 * seven consecutive days; only the start day moves.
 */
export type NutritionRangeKind = 'next7' | 'thisWeek' | 'last7';

export const NUTRITION_RANGES: Array<{
  value: NutritionRangeKind;
  label: string;
  description: string;
}> = [
  {
    value: 'next7',
    label: 'Next 7 days',
    description: 'The next seven days, like the planner.',
  },
  {
    value: 'thisWeek',
    label: 'This week',
    description: 'This week, Monday to Sunday.',
  },
  {
    value: 'last7',
    label: 'Last 7 days',
    description: 'The last seven days, ending today.',
  },
];

/**
 * First day of the range, as a UTC-midnight date. `today` is the local
 * calendar today encoded the same way (see todayIsoLocal), so weekday
 * math here matches the planner's.
 */
export function nutritionRangeStart(kind: NutritionRangeKind, today: Date): Date {
  if (kind === 'last7') return addDays(today, -6);
  if (kind === 'thisWeek') {
    // Days since Monday (getUTCDay: 0 = Sunday ... 6 = Saturday).
    return addDays(today, -((today.getUTCDay() + 6) % 7));
  }
  return today;
}

export function nutritionRangeStartIso(kind: NutritionRangeKind, todayIso: string): string {
  return toIsoDate(nutritionRangeStart(kind, new Date(`${todayIso}T00:00:00Z`)));
}
