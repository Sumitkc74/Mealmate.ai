import type { Nutrition } from '@/types';

/**
 * Which nutrition values count as "the nutrition" for completeness:
 * the four totals shown on the Nutrition page and recipe detail.
 * Extra fields (fiber, sugar, sodium) are shown when present but do
 * not make a recipe "incomplete" on their own.
 */
export const CORE_NUTRITION_FIELDS = ['calories', 'protein', 'carbs', 'fat'] as const;

export type CoreNutritionField = (typeof CORE_NUTRITION_FIELDS)[number];

/** Core fields with no usable value — missing, not zero. */
export function missingNutritionFields(
  nutrition: Partial<Record<CoreNutritionField, number | undefined>> | undefined | null
): CoreNutritionField[] {
  return CORE_NUTRITION_FIELDS.filter(
    (field) => typeof nutrition?.[field] !== 'number' || !Number.isFinite(nutrition[field])
  );
}

export function isNutritionComplete(
  nutrition: Nutrition | undefined | null
): boolean {
  return missingNutritionFields(nutrition).length === 0;
}

/**
 * Plain label for incomplete nutrition, e.g.
 * "Incomplete — missing protein, fat. Totals count missing values as
 * zero, so they may be lower than the real amounts."
 * Returns null when the nutrition is complete.
 */
export function incompleteNutritionLabel(
  nutrition: Partial<Record<CoreNutritionField, number | undefined>> | undefined | null
): string | null {
  const missing = missingNutritionFields(nutrition);
  if (missing.length === 0) return null;
  if (missing.length === CORE_NUTRITION_FIELDS.length) {
    return 'Nutrition information is not available yet, so totals that include this meal are incomplete.';
  }
  return `Incomplete — missing ${missing.join(', ')}. Totals count missing values as zero, so they may be lower than the real amounts.`;
}
