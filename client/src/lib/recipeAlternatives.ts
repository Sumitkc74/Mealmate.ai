import type { Recipe } from '@/types';
import { findAllergyConflict } from '@/lib/allergens';
import {
  findDietaryConflict,
  hardDietaryTerms,
  parseSearchIntent,
  withinMaxTotalMinutes,
} from '@/lib/dietary';
import {
  matchesDietary,
  matchesMealType,
  recipeTotalMinutes,
} from '@/lib/recipeFilters';

/**
 * Ranking for the "closest alternatives" shown when a meaning search
 * finds nothing.
 *
 * Essential constraints are never relaxed: saved allergies, hard
 * dietary rules (saved, selected, or named in the search words, e.g.
 * "meatless" / "gluten-free") always screen a recipe out. Everything
 * else the user picked — cuisine, tag, difficulty, meal type, time
 * limits, favorites, cookable-from-pantry, soft diets such as keto —
 * is a preference: a recipe that misses one can still be offered, but
 * it is ranked lower and the miss is returned in `relaxed` so the UI
 * can say in plain English exactly what was relaxed for that recipe.
 * Nothing is silently dropped.
 */

export interface RelaxedConstraint {
  key: string;
  /** Plain-English label, e.g. "May take longer than 30 minutes in total". */
  label: string;
}

export interface RankedAlternative {
  recipe: Recipe;
  /** Final ranking score (relevance minus relaxed-constraint penalties). */
  score: number;
  /** Weighted match against the search words alone. */
  relevance: number;
  /** Preferences this recipe does not meet; empty when it meets them all. */
  relaxed: RelaxedConstraint[];
}

export interface AlternativeOptions {
  query: string;
  savedAllergies?: string[];
  savedDietaryPreferences?: string[];
  /** Selected diet filter id, or 'saved' for all saved preferences. */
  diet?: string;
  mealType?: string;
  maxTotalMinutes?: number | null;
  maxPrepMinutes?: number | null;
  cuisine?: string;
  tag?: string;
  difficulty?: string;
  favoritesOnly?: boolean;
  favoriteIds?: string[];
  cookableOnly?: boolean;
  /** True when every ingredient is in the pantry (page supplies this). */
  isCookable?: (recipe: Recipe) => boolean;
  limit?: number;
}

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'with', 'without', 'for', 'me', 'please',
  'something', 'anything', 'recipe', 'recipes', 'dish', 'dishes', 'food',
  'meal', 'meals', 'idea', 'ideas', 'i', 'want', 'make', 'cook', 'cooking',
  'easy', 'quick', 'fast', 'speedy', 'under', 'within', 'less', 'than',
  'min', 'mins', 'minute', 'minutes', 'no', 'not', 'free',
  // Diet words are hard constraints (parseSearchIntent), not relevance.
  'meatless', 'vegetarian', 'vegan', 'pescatarian', 'pescetarian',
  'gluten', 'dairy', 'nut', 'nuts', 'peanut', 'peanuts', 'egg', 'eggs',
  'soy', 'shellfish', 'sesame', 'wheat', 'sugar', 'pork', 'meat', 'fish',
  'lactose', 'celiac', 'coeliac', 'veggie', 'plant', 'based',
]);

/** Small, obvious synonym groups so "creamy" can find a coconut-milk soup. */
const SYNONYMS: Record<string, string[]> = {
  creamy: ['cream', 'coconut milk', 'yogurt'],
  spicy: ['chili', 'chilli', 'pepper', 'jalapeno', 'sriracha'],
  crispy: ['crisp', 'fried', 'roasted'],
  sweet: ['honey', 'sugar', 'maple'],
  tangy: ['lemon', 'lime', 'vinegar', 'tamarind'],
  smoky: ['smoked', 'paprika', 'chipotle'],
  hearty: ['stew', 'bean', 'lentil', 'potato'],
  fresh: ['salad', 'herb', 'cucumber', 'mint'],
};

function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.endsWith('oes')) return word.slice(0, -2);
  if (/(?:ses|xes|zes|ches|shes)$/.test(word)) return word.slice(0, -2);
  if (word.length > 2 && word.endsWith('s') && !/(?:ss|us|is)$/.test(word)) {
    return word.slice(0, -1);
  }
  return word;
}

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map(stem);
}

function queryTokens(query: string): string[] {
  return [...new Set(tokens(query).filter((w) => !STOPWORDS.has(w) && !/^\d+$/.test(w)))];
}

/** Whole-word/phrase presence in a field (never substring: rice ≠ price). */
function fieldHas(fieldTokens: string[], term: string): boolean {
  const termTokens = tokens(term);
  if (!termTokens.length) return false;
  for (let i = 0; i + termTokens.length <= fieldTokens.length; i += 1) {
    if (termTokens.every((t, j) => fieldTokens[i + j] === t)) return true;
  }
  return false;
}

function relevanceFor(recipe: Recipe, words: string[]): number {
  if (!words.length) return 0;
  const fields: Array<{ tokens: string[]; weight: number }> = [
    { tokens: tokens(recipe.title), weight: 10 },
    { tokens: tokens((recipe.tags ?? []).join(' ')), weight: 6 },
    { tokens: tokens(recipe.cuisine ?? ''), weight: 5 },
    {
      tokens: tokens((recipe.ingredients ?? []).map((i) => i.name).join(' ')),
      weight: 4,
    },
    { tokens: tokens(recipe.description ?? ''), weight: 2 },
  ];
  let score = 0;
  for (const word of words) {
    for (const field of fields) {
      if (fieldHas(field.tokens, word)) score += field.weight;
    }
    // Synonyms count for less than the word the user actually typed.
    for (const synonym of SYNONYMS[word] ?? []) {
      for (const field of fields) {
        if (fieldHas(field.tokens, synonym)) score += field.weight / 2;
      }
    }
  }
  // The whole phrase in the title/tags is a stronger signal than its
  // words scattered across fields.
  const phrase = words.join(' ');
  if (words.length > 1) {
    if (fieldHas(fields[0]!.tokens, phrase)) score += 15;
    else if (fieldHas(fields[1]!.tokens, phrase) || fieldHas(fields[2]!.tokens, phrase)) {
      score += 8;
    }
  }
  return score;
}

interface SoftConstraint {
  key: string;
  label: string;
  /** Ranking cost of relaxing it; bigger = kept longer. */
  penalty: number;
  meets: (recipe: Recipe) => boolean;
}

export function rankRecipeAlternatives(
  recipes: Recipe[],
  options: AlternativeOptions
): RankedAlternative[] {
  const intent = parseSearchIntent(options.query);
  const savedAllergies = options.savedAllergies ?? [];
  const savedDietary = options.savedDietaryPreferences ?? [];

  // Hard dietary rules: saved + named in the query + a selected hard
  // diet. A selected soft diet (keto, halal, …) is a preference below.
  const hardPrefs = [...savedDietary, ...intent.dietaryPreferences];
  const selectedDiet = (options.diet ?? '').trim();
  const selectedIsHard =
    selectedDiet !== '' &&
    selectedDiet !== 'saved' &&
    hardDietaryTerms([selectedDiet]).size > 0;
  if (selectedIsHard) hardPrefs.push(selectedDiet);

  const soft: SoftConstraint[] = [];
  if (options.favoritesOnly) {
    const ids = new Set(options.favoriteIds ?? []);
    soft.push({
      key: 'favorites',
      label: 'Not in your favorites',
      penalty: 3,
      meets: (r) => ids.has(r.id),
    });
  }
  if (options.tag) {
    const tag = options.tag.trim().toLowerCase();
    soft.push({
      key: 'tag',
      label: `Not tagged “${options.tag}”`,
      penalty: 6,
      meets: (r) => (r.tags ?? []).some((t) => t.trim().toLowerCase() === tag),
    });
  }
  if (options.difficulty) {
    soft.push({
      key: 'difficulty',
      label: `Not ${options.difficulty} difficulty`,
      penalty: 6,
      meets: (r) => r.difficulty === options.difficulty,
    });
  }
  if (options.cookableOnly) {
    soft.push({
      key: 'cookable',
      label: 'You may not have every ingredient in your pantry',
      penalty: 9,
      meets: (r) => Boolean(options.isCookable?.(r)),
    });
  }
  if (options.cuisine) {
    const cuisine = options.cuisine.trim().toLowerCase();
    soft.push({
      key: 'cuisine',
      label: `Not ${options.cuisine} cuisine`,
      penalty: 12,
      meets: (r) => (r.cuisine ?? '').trim().toLowerCase() === cuisine,
    });
  }
  if (options.mealType) {
    soft.push({
      key: 'meal-type',
      label: `Not tagged as ${options.mealType}`,
      penalty: 15,
      meets: (r) => matchesMealType(r, options.mealType ?? ''),
    });
  }
  if (selectedDiet === 'saved') {
    // Hard saved rules already screened above; soft saved preferences
    // (keto, mediterranean, …) are preferences here, labelled by name.
    for (const pref of savedDietary) {
      if (hardDietaryTerms([pref]).size > 0) continue;
      soft.push({
        key: `diet-${pref}`,
        label: `Not marked ${pref}`,
        penalty: 18,
        meets: (r) => matchesDietary(r, pref),
      });
    }
  } else if (selectedDiet && !selectedIsHard) {
    soft.push({
      key: 'diet',
      label: `Not marked ${selectedDiet}`,
      penalty: 18,
      meets: (r) => matchesDietary(r, selectedDiet),
    });
  }
  if (options.maxPrepMinutes != null) {
    const cap = options.maxPrepMinutes;
    soft.push({
      key: 'max-prep-time',
      label: `Prep may take longer than ${cap} minutes`,
      penalty: 21,
      meets: (r) => (r.prepTime ?? 0) > 0 && (r.prepTime ?? 0) <= cap,
    });
  }
  // The stricter of the filter cap and the time named in the search
  // words ("quick", "under 20 minutes") is the preference to label.
  const totalCaps = [options.maxTotalMinutes, intent.maxTotalMinutes].filter(
    (v): v is number => v != null
  );
  if (totalCaps.length) {
    const cap = Math.min(...totalCaps);
    soft.push({
      key: 'max-total-time',
      label: `May take longer than ${cap} minutes in total`,
      penalty: 24,
      meets: (r) => withinMaxTotalMinutes(r, cap),
    });
  }

  const words = queryTokens(options.query);
  const seen = new Set<string>();
  const ranked: RankedAlternative[] = [];
  for (const recipe of recipes) {
    if (!recipe?.id || seen.has(recipe.id)) continue;
    seen.add(recipe.id);
    const names = [recipe.title, ...(recipe.ingredients ?? []).map((i) => i.name)];
    // Essential constraints: never relaxed, whatever the relevance.
    if (findAllergyConflict(names, savedAllergies)) continue;
    if (findDietaryConflict(names, hardPrefs)) continue;

    const relaxed: RelaxedConstraint[] = [];
    let penalty = 0;
    for (const constraint of soft) {
      if (!constraint.meets(recipe)) {
        relaxed.push({ key: constraint.key, label: constraint.label });
        penalty += constraint.penalty;
      }
    }
    const relevance = relevanceFor(recipe, words);
    ranked.push({ recipe, relevance, score: relevance - penalty, relaxed });
  }

  ranked.sort(
    (a, b) =>
      b.score - a.score ||
      a.relaxed.length - b.relaxed.length ||
      b.relevance - a.relevance ||
      (recipeTotalMinutes(a.recipe) || Number.MAX_SAFE_INTEGER) -
        (recipeTotalMinutes(b.recipe) || Number.MAX_SAFE_INTEGER) ||
      a.recipe.title.localeCompare(b.recipe.title)
  );
  return ranked.slice(0, options.limit ?? 6);
}
