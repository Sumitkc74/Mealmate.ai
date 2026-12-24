import type { CookingHistoryEntry } from '@/types';
import { missingNutritionFields } from '@/lib/nutritionCompleteness';

/**
 * Cooked (actually prepared) nutrition for a date range, from cooking
 * history — kept separate from planned nutrition: a plan is an
 * intention, history is what was marked cooked. Entries recorded
 * before nutrition snapshots existed have no per-serving values; they
 * count as incomplete instead of silently counting as zero.
 */
export interface CookedNutritionSummary {
  mealsCooked: number;
  servingsCooked: number;
  /** Entries with a usable snapshot, included in the totals. */
  mealsWithNutrition: number;
  mealsMissingNutrition: number;
  total: { calories: number; protein: number; carbs: number; fat: number };
  entries: CookingHistoryEntry[];
}

export function cookedNutritionForRange(
  history: readonly CookingHistoryEntry[],
  rangeStartIso: string,
  rangeEndIsoExclusive: string
): CookedNutritionSummary {
  const entries = history
    .filter((e) => {
      const day = e.cookedAt?.slice(0, 10);
      return day && day >= rangeStartIso && day < rangeEndIsoExclusive;
    })
    .sort((a, b) => a.cookedAt.localeCompare(b.cookedAt));
  const total = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  let servingsCooked = 0;
  let mealsWithNutrition = 0;
  for (const entry of entries) {
    const servings =
      typeof entry.servingsCooked === 'number' && entry.servingsCooked > 0
        ? entry.servingsCooked
        : 1;
    servingsCooked += servings;
    const n = entry.nutritionPerServing;
    if (!n || missingNutritionFields(n).length > 0) continue;
    mealsWithNutrition += 1;
    total.calories += (n.calories ?? 0) * servings;
    total.protein += (n.protein ?? 0) * servings;
    total.carbs += (n.carbs ?? 0) * servings;
    total.fat += (n.fat ?? 0) * servings;
  }
  return {
    mealsCooked: entries.length,
    servingsCooked,
    mealsWithNutrition,
    mealsMissingNutrition: entries.length - mealsWithNutrition,
    total,
    entries,
  };
}
