import type { Recipe } from '@/types';
import { findAllergyConflict } from '@/lib/allergens';
import { findDietaryConflict, hardDietaryTerms } from '@/lib/dietary';

/**
 * Client-side recipe filters for the Recipes page. The page loads the
 * full library (every page) when one is on and filters before
 * paginating, so they need no server support.
 *
 * Recipes have no meal-type or dietary field: meal type comes from
 * tags, and dietary checks use tags plus the ingredient list where the
 * rule is clear from ingredients alone. Diets that cannot be checked
 * from ingredients (keto, halal, …) match on tags only, so an untagged
 * recipe is hidden rather than guessed about.
 */

export const MEAL_TYPES = [
  { value: 'breakfast', label: 'Breakfast', tags: ['breakfast'] },
  { value: 'lunch', label: 'Lunch', tags: ['lunch'] },
  { value: 'dinner', label: 'Dinner', tags: ['dinner'] },
  { value: 'snacks', label: 'Snacks', tags: ['snack', 'snacks'] },
  { value: 'drinks', label: 'Drinks', tags: ['drink', 'drinks', 'beverage', 'beverages'] },
  { value: 'dessert', label: 'Dessert', tags: ['dessert', 'desserts'] },
] as const;

export type MealType = (typeof MEAL_TYPES)[number]['value'];

export const MAX_TOTAL_TIME_OPTIONS = [
  { value: 15, label: 'Up to 15 min total' },
  { value: 20, label: 'Up to 20 min total' },
  { value: 30, label: 'Up to 30 min total' },
  { value: 45, label: 'Up to 45 min total' },
  { value: 60, label: 'Up to 1 hour total' },
] as const;

type FilterableRecipe = Pick<
  Recipe,
  'prepTime' | 'cookTime' | 'totalTime' | 'tags' | 'ingredients'
>;

/** Prep + cook minutes; falls back to a stored total when present. */
export function recipeTotalMinutes(
  recipe: Partial<Pick<Recipe, 'prepTime' | 'cookTime' | 'totalTime'>>
): number {
  const total = (recipe.prepTime ?? 0) + (recipe.cookTime ?? 0);
  return total > 0 ? total : (recipe.totalTime ?? 0);
}

function normalizedTags(recipe: Pick<Recipe, 'tags'>): string[] {
  return (recipe.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
}

export function matchesMealType(
  recipe: Pick<Recipe, 'tags'>,
  mealType: string
): boolean {
  const meal = MEAL_TYPES.find((m) => m.value === mealType);
  if (!meal) return true;
  const tags = normalizedTags(recipe);
  return meal.tags.some((t) => tags.includes(t));
}


/**
 * True when the recipe fits one dietary preference id (the ids saved
 * from the pantry diet presets, e.g. 'vegetarian', 'gluten-free').
 * A matching tag always counts. Vegetarian/vegan/pescatarian and the
 * "-free" diets are also checked against the ingredient list, using
 * the same whole-word allergen matching as the allergy warning, so
 * 'eggplant' does not break a vegan check. Other diets are tag-only.
 */
export function matchesDietary(
  recipe: Pick<Recipe, 'tags' | 'ingredients'> & { title?: string },
  dietId: string
): boolean {
  const diet = dietId.trim().toLowerCase();
  if (!diet) return true;
  // Hard diets are checked on title + ingredients and a matching tag
  // never overrides a conflicting ingredient (a "vegetarian"-tagged
  // chicken recipe is not vegetarian). Soft/tag-only diets (keto,
  // halal, ...) still match on tags only.
  if (hardDietaryTerms([diet]).size > 0) {
    const names = [
      ...(recipe.title ? [recipe.title] : []),
      ...(recipe.ingredients ?? []).map((i) => i.name),
    ];
    return findDietaryConflict(names, [diet]) === null;
  }
  return normalizedTags(recipe).includes(diet);
}

/** True when no ingredient clashes with the saved allergies. */
export function hasNoSavedAllergen(
  recipe: Pick<Recipe, 'ingredients'>,
  allergies: string[]
): boolean {
  if (!allergies?.length) return true;
  const names = (recipe.ingredients ?? []).map((i) => i.name);
  return findAllergyConflict(names, allergies) === null;
}

export interface RecipeClientFilters {
  maxTotalMinutes?: number | null;
  /** True for an exclusive cap ("under 20"): exactly that many
   * minutes does not match. The "Up to N min" filter is inclusive. */
  maxTotalMinutesExclusive?: boolean;
  mealType?: string;
  /** One diet preset id, or 'saved' for all saved preferences. */
  diet?: string;
  savedDietaryPreferences?: string[];
  allergenFreeOnly?: boolean;
  savedAllergies?: string[];
}

export function matchesClientFilters(
  recipe: FilterableRecipe,
  filters: RecipeClientFilters
): boolean {
  if (filters.maxTotalMinutes != null) {
    const total = recipeTotalMinutes(recipe);
    if (
      filters.maxTotalMinutesExclusive
        ? total >= filters.maxTotalMinutes
        : total > filters.maxTotalMinutes
    ) {
      return false;
    }
  }
  if (filters.mealType && !matchesMealType(recipe, filters.mealType)) {
    return false;
  }
  if (filters.diet === 'saved') {
    const prefs = filters.savedDietaryPreferences ?? [];
    if (!prefs.every((p) => matchesDietary(recipe, p))) return false;
  } else if (filters.diet && !matchesDietary(recipe, filters.diet)) {
    return false;
  }
  if (
    filters.allergenFreeOnly &&
    !hasNoSavedAllergen(recipe, filters.savedAllergies ?? [])
  ) {
    return false;
  }
  return true;
}

/** Sorted, de-duplicated cuisine values from the given recipes. */
export function collectCuisines(
  recipes: Array<Pick<Recipe, 'cuisine'>>
): string[] {
  const seen = new Map<string, string>();
  for (const r of recipes) {
    const value = (r.cuisine ?? '').trim();
    if (value && !seen.has(value.toLowerCase())) seen.set(value.toLowerCase(), value);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** Sorted, de-duplicated tag values from the given recipes. */
export function collectTags(recipes: Array<Pick<Recipe, 'tags'>>): string[] {
  const seen = new Set<string>();
  for (const r of recipes) {
    for (const t of normalizedTags(r)) seen.add(t);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}
