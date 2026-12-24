import type { DayName, MealPlan, MealPlanDay, MealPlanPortions, Recipe, Slot } from '@/types';
import { DAYS_OF_WEEK } from '@/lib/week';

/**
 * Multi-item meal-plan boxes. Every visible slot of a day (breakfast,
 * lunch, dinner, snacks) holds an ARRAY of recipes, capped at
 * MAX_ITEMS_PER_SLOT. The server returns arrays, but older data may
 * still carry a single recipe / id / null per slot (old guest
 * localStorage, cached plans), so every read goes through the
 * normalizers here.
 */
export const MEAL_SLOTS: Slot[] = ['breakfast', 'lunch', 'dinner', 'snacks'];

/** Legacy drinks box: drinks now live in a meal box (dinner first). */
export function visibleSlot(slot: Slot): Slot {
  return slot === 'drinks' ? 'dinner' : slot;
}

export const MAX_ITEMS_PER_SLOT = 6;

/**
 * Portions per planned meal: servings to COOK of a planned recipe,
 * stored sparsely as day.portions[slot][recipeId]. Missing = default,
 * the recipe's own servings (groceries unchanged, full quantities).
 * Nutrition counts per-serving values x portions — the household
 * total for the servings cooked. Explicit values are 1-8.
 */
export const MIN_PORTIONS = 1;
export const MAX_PORTIONS = 8;

export function isValidPortions(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_PORTIONS &&
    value <= MAX_PORTIONS
  );
}

/**
 * Clean a raw portions map against the recipes in each box: unknown
 * slots, invalid values, and entries for absent recipes are dropped.
 * Undefined when nothing explicit remains (all default).
 */
export function normalizeDayPortions(
  raw: unknown,
  slotIds: Partial<Record<Slot, Iterable<string>>>
): MealPlanPortions | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: MealPlanPortions = {};
  for (const slot of [...MEAL_SLOTS, 'drinks'] as Slot[]) {
    const entries = (raw as Record<string, unknown>)[slot];
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
    const present = new Set(slotIds[slot] ?? []);
    const kept: Record<string, number> = {};
    for (const [recipeId, value] of Object.entries(entries as Record<string, unknown>)) {
      if (present.has(recipeId) && isValidPortions(value)) kept[recipeId] = value;
    }
    if (Object.keys(kept).length > 0) out[slot] = kept;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Servings to cook for one planned item: explicit portions, else the
 *  household size when set, else the recipe's own servings. */
export function effectivePortions(
  day: MealPlanDay | undefined,
  slot: Slot,
  item: SlotItem,
  householdSize?: number | null
): number {
  const id = slotItemId(item);
  const explicit = id ? day?.portions?.[slot]?.[id] : undefined;
  if (isValidPortions(explicit)) return explicit;
  if (isValidPortions(householdSize)) return householdSize;
  const servings = typeof item === 'string' ? undefined : item.servings;
  return servings && servings > 0 ? servings : 1;
}

/** Day with portions pruned to the recipes still in its boxes. */
export function pruneDayPortions(day: MealPlanDay): MealPlanDay {
  const slotIds = Object.fromEntries(
    ([...MEAL_SLOTS, 'drinks'] as Slot[]).map((slot) => [
      slot,
      slotItems(day[slot]).flatMap((item) => slotItemId(item) ?? []),
    ])
  ) as Partial<Record<Slot, string[]>>;
  const portions = normalizeDayPortions(day.portions, slotIds);
  const next = { ...day };
  if (portions) next.portions = portions;
  else delete next.portions;
  return next;
}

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

/**
 * Normalize one day (any legacy shape) to all-array slots. The old
 * drinks box merges into dinner (deduped); overflow when dinner is
 * full goes to lunch, then breakfast, then snacks, so nothing is
 * lost and every box stays within the cap.
 */
export function normalizeMealPlanDay(day: Partial<MealPlanDay> & { day: DayName }): MealPlanDay {
  const raw = day as Record<string, unknown>;
  const normalized: MealPlanDay = {
    day: day.day,
    breakfast: slotItems(raw.breakfast),
    lunch: slotItems(raw.lunch),
    dinner: slotItems(raw.dinner),
    drinks: [],
    snacks: slotItems(raw.snacks),
  };
  // Portions follow a drinks item into the box it lands in; a box
  // that already holds the recipe keeps its own explicit value.
  const portions: MealPlanPortions = {};
  const rawPortions =
    raw.portions && typeof raw.portions === 'object'
      ? (raw.portions as Record<string, Record<string, number> | undefined>)
      : {};
  for (const slot of [...MEAL_SLOTS, 'drinks'] as Slot[]) {
    if (rawPortions[slot]) portions[slot] = { ...rawPortions[slot] };
  }
  for (const item of slotItems(raw.drinks)) {
    const id = slotItemId(item);
    for (const slot of ['dinner', 'lunch', 'breakfast', 'snacks'] as Slot[]) {
      const items = normalized[slot];
      if (id && items.some((i) => slotItemId(i) === id)) {
        if (portions.drinks?.[id] !== undefined && portions[slot]?.[id] === undefined) {
          portions[slot] = { ...portions[slot], [id]: portions.drinks[id]! };
        }
        break;
      }
      if (items.length < MAX_ITEMS_PER_SLOT) {
        normalized[slot] = [...items, item];
        if (id && portions.drinks?.[id] !== undefined) {
          portions[slot] = { ...portions[slot], [id]: portions.drinks[id]! };
        }
        break;
      }
    }
  }
  normalized.portions = portions;
  return pruneDayPortions(normalized);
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
  portions?: MealPlanPortions;
}

/** Full-week payload of recipe-id arrays, for the plan update endpoint. */
export function planDaysPayload(days: MealPlanDay[]): PlanDayPayload[] {
  const normalized = normalizeMealPlan({ days } as MealPlan).days;
  return normalized.map((day) => ({
    day: day.day,
    breakfast: slotItems(day.breakfast).flatMap((i) => slotItemId(i) ?? []),
    lunch: slotItems(day.lunch).flatMap((i) => slotItemId(i) ?? []),
    dinner: slotItems(day.dinner).flatMap((i) => slotItemId(i) ?? []),
    drinks: [],
    snacks: slotItems(day.snacks).flatMap((i) => slotItemId(i) ?? []),
    // Explicit servings to cook only; omitted entries mean default.
    ...(day.portions ? { portions: day.portions } : {}),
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
  slot = visibleSlot(slot);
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
  slot = visibleSlot(slot);
  return normalizeMealPlan({ days } as MealPlan).days.map((d) =>
    d.day === day
      ? pruneDayPortions({
          ...d,
          [slot]: slotItems(d[slot]).filter((i) => slotItemId(i) !== recipeId),
        })
      : d
  );
}

/**
 * Days with one planned recipe's servings-to-cook set (1-8), or
 * cleared back to the default when portions is null. The recipe must
 * be in that box; otherwise the days come back unchanged.
 */
export function setPortionsInDays(
  days: MealPlanDay[],
  day: DayName,
  slot: Slot,
  recipeId: string,
  portions: number | null
): MealPlanDay[] {
  slot = visibleSlot(slot);
  return normalizeMealPlan({ days } as MealPlan).days.map((d) => {
    if (d.day !== day) return d;
    if (!slotItems(d[slot]).some((i) => slotItemId(i) === recipeId)) return d;
    const next: MealPlanPortions = { ...d.portions };
    const entries = { ...next[slot] };
    if (portions === null) delete entries[recipeId];
    else if (isValidPortions(portions)) entries[recipeId] = portions;
    else return d;
    if (Object.keys(entries).length > 0) next[slot] = entries;
    else delete next[slot];
    return pruneDayPortions({ ...d, portions: next });
  });
}
