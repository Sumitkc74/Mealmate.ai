import type { DayName, MealPlanDay, MealPlanPortions, Slot } from '@/types';
import {
  MEAL_SLOTS,
  isValidPortions,
  normalizeDayPortions,
  slotItemId,
  slotItems,
} from '@/lib/mealPlanSlots';
import { DAYS_OF_WEEK } from '@/lib/week';

/**
 * Weekly planner template, kept in this browser only (localStorage).
 * A template is the displayed 7 days reduced to recipe ids per weekday
 * and box, so it can be applied to any other displayed week: each
 * weekday's meals go into the same weekday's boxes. Applying only adds
 * what is missing (see copyDayIntoDays); it never removes meals.
 */

export interface WeekTemplateDay {
  day: DayName;
  slots: Record<Slot, string[]>;
  /** Explicit servings to cook, same sparse shape as a plan day. */
  portions?: MealPlanPortions;
}

export interface WeekTemplate {
  savedAt: string;
  days: WeekTemplateDay[];
}

const KEY_PREFIX = 'mealmate.weekTemplate.';

/** Scoped per account (or guest) so one account's template is never
 *  offered to another account sharing this browser. */
export function weekTemplateKey(scope: string | null | undefined): string {
  return `${KEY_PREFIX}${scope ?? 'guest'}`;
}

function emptySlots(): Record<Slot, string[]> {
  return { breakfast: [], lunch: [], dinner: [], drinks: [], snacks: [] };
}

/** Build a template from the displayed 7 days (one entry per weekday). */
export function buildWeekTemplate(
  displayed: Array<{ day: DayName; dayDoc?: MealPlanDay }>,
  savedAt: string = new Date().toISOString()
): WeekTemplate {
  const byDay = new Map<DayName, WeekTemplateDay>();
  for (const { day, dayDoc } of displayed) {
    const slots = emptySlots();
    for (const slot of MEAL_SLOTS) {
      slots[slot] = slotItems(dayDoc?.[slot]).flatMap((item) => slotItemId(item) ?? []);
    }
    const portions = normalizeDayPortions(dayDoc?.portions, slots);
    byDay.set(day, { day, slots, ...(portions ? { portions } : {}) });
  }
  return {
    savedAt,
    days: DAYS_OF_WEEK.map((day) => byDay.get(day) ?? { day, slots: emptySlots() }),
  };
}

export function templateMealCount(template: WeekTemplate | null): number {
  if (!template) return 0;
  return template.days.reduce(
    (n, d) => n + MEAL_SLOTS.reduce((m, slot) => m + d.slots[slot].length, 0),
    0
  );
}

/** One template weekday as a plan day of recipe ids, for copyDayIntoDays. */
export function templateDayAsMealPlanDay(
  template: WeekTemplate,
  day: DayName
): MealPlanDay {
  const found = template.days.find((d) => d.day === day);
  const slots = found?.slots ?? emptySlots();
  const portions = normalizeDayPortions(found?.portions, slots);
  return {
    day,
    breakfast: [...slots.breakfast],
    lunch: [...slots.lunch],
    dinner: [...slots.dinner],
    drinks: [],
    snacks: [...slots.snacks],
    ...(portions ? { portions } : {}),
  };
}

function isValidTemplate(value: unknown): value is WeekTemplate {
  if (!value || typeof value !== 'object') return false;
  const t = value as { savedAt?: unknown; days?: unknown };
  if (typeof t.savedAt !== 'string' || !Array.isArray(t.days)) return false;
  return t.days.every((d) => {
    if (!d || typeof d !== 'object') return false;
    const day = d as { day?: unknown; slots?: unknown; portions?: unknown };
    if (!DAYS_OF_WEEK.includes(day.day as DayName)) return false;
    if (!day.slots || typeof day.slots !== 'object') return false;
    const slots = day.slots as Record<string, unknown>;
    if (
      !MEAL_SLOTS.every(
        (slot) =>
          Array.isArray(slots[slot]) &&
          (slots[slot] as unknown[]).every((id) => typeof id === 'string' && id !== '')
      )
    ) {
      return false;
    }
    if (day.portions === undefined) return true;
    if (!day.portions || typeof day.portions !== 'object' || Array.isArray(day.portions)) {
      return false;
    }
    return Object.entries(day.portions as Record<string, unknown>).every(
      ([slot, entries]) =>
        (MEAL_SLOTS as string[]).includes(slot) &&
        entries !== null &&
        typeof entries === 'object' &&
        !Array.isArray(entries) &&
        Object.values(entries as Record<string, unknown>).every(isValidPortions)
    );
  });
}

export function loadWeekTemplate(scope: string | null | undefined): WeekTemplate | null {
  try {
    const raw = localStorage.getItem(weekTemplateKey(scope));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isValidTemplate(parsed)) return null;
    // Normalize to all seven weekdays, drinks always empty.
    return {
      savedAt: parsed.savedAt,
      days: DAYS_OF_WEEK.map((day) => {
        const found = parsed.days.find((d) => d.day === day);
        const slots = emptySlots();
        for (const slot of MEAL_SLOTS) slots[slot] = [...(found?.slots[slot] ?? [])];
        const portions = normalizeDayPortions(found?.portions, slots);
        return { day, slots, ...(portions ? { portions } : {}) };
      }),
    };
  } catch {
    return null;
  }
}

/** Returns false when storage is unavailable (private mode, quota). */
export function saveWeekTemplate(
  scope: string | null | undefined,
  template: WeekTemplate
): boolean {
  try {
    localStorage.setItem(weekTemplateKey(scope), JSON.stringify(template));
    return true;
  } catch {
    return false;
  }
}
