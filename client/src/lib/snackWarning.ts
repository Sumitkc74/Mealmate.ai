import type { Recipe } from '@/types';

/**
 * A snack-box add that looks like a full meal: over 500 kcal per
 * serving, or tagged as a main meal. Light items (snack, drink or
 * dessert tags) do not warn unless they pass the calorie line.
 */
export const HEAVY_SNACK_CALORIES = 500;
const HEAVY_TAGS = ['main', 'main-course', 'meal', 'lunch', 'dinner'];
const LIGHT_TAGS = ['snack', 'snacks', 'drink', 'drinks', 'dessert'];

export function looksLikeFullMeal(
  recipe: Pick<Recipe, 'tags' | 'nutrition'> | null | undefined
): boolean {
  if (!recipe) return false;
  const calories = recipe.nutrition?.calories;
  if (typeof calories === 'number' && calories > HEAVY_SNACK_CALORIES) return true;
  const tags = (recipe.tags ?? []).map((t) => t.toLowerCase());
  if (tags.some((t) => LIGHT_TAGS.includes(t))) return false;
  return tags.some((t) => HEAVY_TAGS.includes(t));
}
