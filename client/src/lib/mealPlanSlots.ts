import type { DayName, MealPlan, MealPlanDay, Recipe, Slot } from '@/types';
import { DAYS_OF_WEEK } from '@/lib/week';

/**
 * Multi-item meal-plan boxes. Every slot of a day (breakfast, lunch,
 * dinner, drinks, snacks) holds an ARRAY of recipes, capped at
 * MAX_ITEMS_PER_SLOT. The server returns arrays, but older data may
 * still carry a single recipe / id / null per slot (old guest
 * localStorage, cached plans), so every read goes through the
 * normalizers here.
 */
export const MEAL_SLOTS: Slot[] = ['breakfast', 'lunch', 'dinner', 'drinks', 'snacks'];

export const MAX_ITEMS_PER_SLOT = 6;

export type SlotItem = Recipe | string;

/** Id of a slot item, whether it is a bare id or a populated recipe. */
export function slotItemId(item: unknown): string | null {
  if (!item) return null;
  if (typeof item === 'string') return item;
  const recipe = item as { id?: unknown; _id?: unknown };
  const id = recipe.id ?? recipe._id;
  return id ? String(id) : null;
}

/**
 * Normalize one slot value to an array: legacy single recipe/id becomes
 * a one-item array, null/undefined becomes empty, arrays pass through
 * (empties dropped, capped at MAX_ITEMS_PER_SLOT).
 */
export function slotItems(value: unknown): SlotItem[] {
  if (!value) return [];
  const items = Array.isArray(value) ? value : [value];
  return items
    .filter((item): item is SlotItem => Boolean(item))
    .slice(0, MAX_ITEMS_PER_SLOT);
}

/** Populated recipes in a slot value (bare ids are skipped). */
export function slotRecipes(value: unknown): Recipe[] {
  return slotItems(value).flatMap((item) => {
    if (typeof item === 'string') return [];
    const recipe = item as Recipe & { _id?: string };
    if (!recipe.id && recipe._id) return [{ ...recipe, id: String(recipe._id) }];
    return recipe.id ? [recipe] : [];
  });
}

export function emptyMealPlanDay(day: DayName): MealPlanDay {
  return { day, breakfast: [], lunch: [], dinner: [], drinks: [], snacks: [] };
}

/** Normalize one day (any legacy shape) to all-array slots. */
export function normalizeMealPlanDay(day: Partial<MealPlanDay> & { day: DayName }): MealPlanDay {
  const raw = day as Record<string, unknown>;
  return {
    day: day.day,
    breakfast: slotItems(raw.breakfast),
    lunch: slotItems(raw.lunch),
    dinner: slotItems(raw.dinner),
    drinks: slotItems(raw.drinks),
    snacks: slotItems(raw.snacks),
  };
}

/** Normalize a plan's days, filling any missing days of the week. */
export function normalizeMealPlan(plan: MealPlan): MealPlan {
  if (!plan || !Array.isArray(plan.days)) return plan;
  const byDay = new Map(plan.days.map((d) => [d.day, d]));
  return {
    ...plan,
    days: DAYS_OF_WEEK.map((day) => {
      const existing = byDay.get(day);
      return existing ? normalizeMealPlanDay(existing) : emptyMealPlanDay(day);
    }),
  };
}

export function normalizeMealPlans(plans: MealPlan[]): MealPlan[] {
  return (plans ?? []).map(normalizeMealPlan);
}

/** All populated recipes planned on one day, across every box. */
export function dayRecipes(day: MealPlanDay): Recipe[] {
  return MEAL_SLOTS.flatMap((slot) => slotRecipes(day[slot]));
}

/** Total planned items (recipes + bare ids) across the whole plan. */
export function planItemCount(plan: MealPlan | undefined | null): number {
  if (!plan) return 0;
  return plan.days.reduce(
    (count, day) =>
      count + MEAL_SLOTS.reduce((n, slot) => n + slotItems(day[slot]).length, 0),
    0
  );
}

export interface PlanDayPayload {
  day: DayName;
  breakfast: string[];
  lunch: string[];
  dinner: string[];
  drinks: string[];
  snacks: string[];
}

/** Full-week payload of recipe-id arrays, for the plan update endpoint. */
export function planDaysPayload(days: MealPlanDay[]): PlanDayPayload[] {
  const normalized = normalizeMealPlan({ days } as MealPlan).days;
  return normalized.map((day) => ({
    day: day.day,
    breakfast: slotItems(day.breakfast).flatMap((i) => slotItemId(i) ?? []),
    lunch: slotItems(day.lunch).flatMap((i) => slotItemId(i) ?? []),
    dinner: slotItems(day.dinner).flatMap((i) => slotItemId(i) ?? []),
    drinks: slotItems(day.drinks).flatMap((i) => slotItemId(i) ?? []),
    snacks: slotItems(day.snacks).flatMap((i) => slotItemId(i) ?? []),
  }));
}

/**
 * Days with one recipe appended to a box. Returns null when the recipe
 * is already in that box or the box is full (caller shows the message).
 */
export function addItemToDays(
  days: MealPlanDay[],
  day: DayName,
  slot: Slot,
  item: SlotItem
): MealPlanDay[] | null {
  const id = slotItemId(item);
  let changed = false;
  const next = normalizeMealPlan({ days } as MealPlan).days.map((d) => {
    if (d.day !== day) return d;
    const items = slotItems(d[slot]);
    if (id && items.some((i) => slotItemId(i) === id)) return d;
    if (items.length >= MAX_ITEMS_PER_SLOT) return d;
    changed = true;
    return { ...d, [slot]: [...items, item] };
  });
  return changed ? next : null;
}

/** Days with one recipe removed from a box (other items stay). */
export function removeItemFromDays(
  days: MealPlanDay[],
  day: DayName,
  slot: Slot,
  recipeId: string
): MealPlanDay[] {
  return normalizeMealPlan({ days } as MealPlan).days.map((d) =>
    d.day === day
      ? { ...d, [slot]: slotItems(d[slot]).filter((i) => slotItemId(i) !== recipeId) }
      : d
  );
}
