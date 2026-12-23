import type { Recipe } from '@/types';
import { findAllergyConflict } from '@/lib/allergens';

/**
 * Client-side recipe filters for the Recipes page. These run over the
 * recipes already loaded in the browser (the page fetches a wide page
 * when one is on), so they need no server support.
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
  { value: 30, label: 'Up to 30 min total' },
  { value: 45, label: 'Up to 45 min total' },
  { value: 60, label: 'Up to 1 hour total' },
] as const;

type FilterableRecipe = Pick<
  Recipe,
  'prepTime' | 'cookTime' | 'totalTime' | 'tags' | 'ingredients'
>;

/** Prep + cook minutes; falls back to a stored total when present. */
export function recipeTotalMinutes(recipe: FilterableRecipe): number {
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

const MEAT_TERMS = [
  'beef', 'pork', 'chicken', 'turkey', 'lamb', 'duck', 'bacon', 'ham',
  'sausage', 'salami', 'pepperoni', 'prosciutto', 'mince', 'meatball',
  'steak', 'veal', 'venison', 'goat',
];
const SEAFOOD_TERMS = ['fish', 'shellfish'];

/**
 * True when the recipe fits one dietary preference id (the ids saved
 * from the pantry diet presets, e.g. 'vegetarian', 'gluten-free').
 * A matching tag always counts. Vegetarian/vegan/pescatarian and the
 * "-free" diets are also checked against the ingredient list, using
 * the same whole-word allergen matching as the allergy warning, so
 * 'eggplant' does not break a vegan check. Other diets are tag-only.
 */
export function matchesDietary(
  recipe: Pick<Recipe, 'tags' | 'ingredients'>,
  dietId: string
): boolean {
  const diet = dietId.trim().toLowerCase();
  if (!diet) return true;
  if (normalizedTags(recipe).includes(diet)) return true;

  const names = (recipe.ingredients ?? []).map((i) => i.name);
  const has = (terms: string[]) => findAllergyConflict(names, terms) !== null;

  switch (diet) {
    case 'vegetarian':
      return !has([...MEAT_TERMS, ...SEAFOOD_TERMS]);
    case 'vegan':
      return !has([...MEAT_TERMS, ...SEAFOOD_TERMS, 'dairy', 'eggs', 'honey']);
    case 'pescatarian':
      return !has(MEAT_TERMS);
    case 'gluten-free':
      return !has(['gluten']);
    case 'dairy-free':
      return !has(['dairy']);
    default:
      return false;
  }
}

/** True when no ingredient clashes with the saved allergies. */
export function isAllergenFree(
  recipe: Pick<Recipe, 'ingredients'>,
  allergies: string[]
): boolean {
  if (!allergies?.length) return true;
  const names = (recipe.ingredients ?? []).map((i) => i.name);
  return findAllergyConflict(names, allergies) === null;
}

export interface RecipeClientFilters {
  maxTotalMinutes?: number | null;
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
  if (
    filters.maxTotalMinutes != null &&
    recipeTotalMinutes(recipe) > filters.maxTotalMinutes
  ) {
    return false;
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
    !isAllergenFree(recipe, filters.savedAllergies ?? [])
  ) {
    return false;
  }
  return true;
}

/** Sorted, de-duplicated cuisine values from the loaded recipes. */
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

/** Sorted, de-duplicated tag values from the loaded recipes. */
export function collectTags(recipes: Array<Pick<Recipe, 'tags'>>): string[] {
  const seen = new Set<string>();
  for (const r of recipes) {
    for (const t of normalizedTags(r)) seen.add(t);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}
