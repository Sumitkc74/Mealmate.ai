import type { DayName, MealPlanDay, Slot } from '@/types';
import {
  MEAL_SLOTS,
  addItemToDays,
  setPortionsInDays,
  slotItemId,
  slotItems,
} from '@/lib/mealPlanSlots';

/**
 * Planner copy-day and AI-lock helpers. Locks are local UI state: a set
 * of `dateIso|slot` keys the AI fill/replace must leave untouched.
 */

export function lockKey(dateIso: string, slot: Slot): string {
  return `${dateIso}|${slot}`;
}

export function toggleLock(locks: ReadonlySet<string>, dateIso: string, slot: Slot): Set<string> {
  const next = new Set(locks);
  const key = lockKey(dateIso, slot);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/**
 * Copy one day's meals into another day's boxes (same slots), adding
 * only what is missing: duplicates and full boxes are skipped, meals
 * already on the target day stay (with their own portions). Copied
 * meals carry their servings-to-cook. Returns the updated days.
 */
export function copyDayIntoDays(
  sourceDay: MealPlanDay | undefined,
  targetDays: MealPlanDay[],
  targetDay: DayName
): { days: MealPlanDay[]; copied: number; skipped: number } {
  let days = targetDays;
  let copied = 0;
  let skipped = 0;
  if (!sourceDay) return { days, copied, skipped };
  for (const slot of MEAL_SLOTS) {
    for (const item of slotItems(sourceDay[slot])) {
      const next = addItemToDays(days, targetDay, slot, item);
      if (next) {
        days = next;
        copied += 1;
        // Servings to cook copy with the meal; meals already on the
        // target day (skipped above) keep their own portions.
        const id = slotItemId(item);
        const portions = id ? sourceDay.portions?.[slot]?.[id] : undefined;
        if (id && portions !== undefined) {
          days = setPortionsInDays(days, targetDay, slot, id, portions);
        }
      } else {
        skipped += 1;
      }
    }
  }
  return { days, copied, skipped };
}
