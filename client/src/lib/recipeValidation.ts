import { findAllergyConflict } from '@/lib/allergens';
import type { Nutrition } from '@/types';

/**
 * Save/import-time checks for recipe nutrition and allergen claims.
 *
 * Errors block the save (impossible values, or a "free-from" tag the
 * ingredient list contradicts — a wrong allergen claim is a safety
 * issue, not a style issue). Warnings are shown but do not block:
 * nutrition is an estimate, so a macro/calorie mismatch may be
 * rounding or fibre/alcohol calories rather than a mistake.
 */
export interface RecipeValidation {
  errors: string[];
  warnings: string[];
}

const NUTRITION_CAPS: Array<{
  key: keyof Nutrition;
  label: string;
  unit: string;
  max: number;
}> = [
  { key: 'calories', label: 'Calories', unit: 'kcal', max: 5000 },
  { key: 'protein', label: 'Protein', unit: 'g', max: 500 },
  { key: 'carbs', label: 'Carbs', unit: 'g', max: 500 },
  { key: 'fat', label: 'Fat', unit: 'g', max: 500 },
  { key: 'fiber', label: 'Fiber', unit: 'g', max: 200 },
  { key: 'sugar', label: 'Sugar', unit: 'g', max: 500 },
  { key: 'sodium', label: 'Sodium', unit: 'mg', max: 20000 },
];

export function validateNutrition(
  nutrition: Nutrition | undefined
): RecipeValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!nutrition) return { errors, warnings };

  for (const { key, label, unit, max } of NUTRITION_CAPS) {
    const value = nutrition[key];
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < 0) {
      errors.push(`${label} cannot be negative.`);
    } else if (value > max) {
      errors.push(
        `${label} looks too high for one serving (over ${max} ${unit}). Check the value.`
      );
    }
  }

  const { calories, protein, carbs, fat } = nutrition;
  const macros = [protein, carbs, fat].filter(
    (v): v is number => v !== undefined && Number.isFinite(v) && v >= 0
  );
  if (calories !== undefined && calories > 0 && macros.length >= 2) {
    const estimated =
      4 * (protein ?? 0) + 4 * (carbs ?? 0) + 9 * (fat ?? 0);
    if (
      estimated > 0 &&
      Math.abs(estimated - calories) > 100 &&
      Math.abs(estimated - calories) / calories > 0.5
    ) {
      warnings.push(
        `Calories (${calories}) do not match the protein, carbs and fat (about ${Math.round(estimated)} kcal). Check the nutrition values.`
      );
    }
  }
  return { errors, warnings };
}

/** Tag (normalised) → allergen groups the tag claims to be free of. */
const FREE_FROM_CLAIMS: Record<string, string[]> = {
  'gluten-free': ['gluten'],
  'wheat-free': ['wheat'],
  'dairy-free': ['dairy'],
  'milk-free': ['dairy'],
  'nut-free': ['nuts'],
  'peanut-free': ['peanuts'],
  'egg-free': ['eggs'],
  'soy-free': ['soy'],
  'sesame-free': ['sesame'],
  'fish-free': ['fish'],
  'shellfish-free': ['shellfish'],
  vegan: ['dairy', 'eggs', 'fish', 'shellfish'],
  vegetarian: ['fish', 'shellfish'],
};

const MEAT_TERMS = [
  'beef', 'pork', 'chicken', 'turkey', 'lamb', 'bacon', 'ham',
  'sausage', 'salami', 'pepperoni', 'duck', 'venison', 'goat',
  'gelatin', 'gelatine', 'lard', 'anchovy',
];

function normaliseTag(tag: string): string {
  return tag.trim().toLowerCase().replace(/[\s_]+/g, '-');
}

/**
 * A recipe tagged e.g. "gluten-free" must not list flour. The check
 * only reads ingredient names, so it can catch contradictions but
 * never proves a recipe is safe — the error says to fix the tag or
 * the ingredient, not that removing one makes it allergen-free.
 */
export function validateAllergenClaims(
  tags: string[] | undefined,
  ingredientNames: string[]
): RecipeValidation {
  const errors: string[] = [];
  for (const rawTag of tags ?? []) {
    const tag = normaliseTag(rawTag);
    const groups = FREE_FROM_CLAIMS[tag];
    if (!groups) continue;
    const conflict = findAllergyConflict(ingredientNames, groups);
    const meat =
      tag === 'vegan' || tag === 'vegetarian'
        ? findAllergyConflict(ingredientNames, MEAT_TERMS)
        : null;
    const found = conflict ?? meat;
    if (found) {
      errors.push(
        `Tagged "${tag}" but the ingredients include ${found.ingredient}. Fix the tag or the ingredient before saving.`
      );
    }
  }
  return { errors, warnings: [] };
}

export function validateRecipeData(input: {
  tags?: string[];
  ingredientNames: string[];
  nutrition?: Nutrition;
}): RecipeValidation {
  const nutrition = validateNutrition(input.nutrition);
  const claims = validateAllergenClaims(input.tags, input.ingredientNames);
  return {
    errors: [...claims.errors, ...nutrition.errors],
    warnings: nutrition.warnings,
  };
}
