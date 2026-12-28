import type { Recipe } from '@/types';
import { findAllergyConflict } from '@/lib/allergens';
import {
  combineTimeCaps,
  findDietaryConflict,
  hardDietaryTerms,
  hasRequiredIngredients,
  parseSearchIntent,
  withinMaxTotalMinutes,
} from '@/lib/dietary';
import {
  MEAL_TYPES,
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
 * "meatless" / "gluten-free"), and ingredients named in the search
 * words ("chicken dinner" must offer chicken, however long it takes;
 * a quick salmon or beef-taco dinner is not an alternative to it)
 * always screen a recipe out. Everything
 * else the user picked — cuisine, tag, difficulty, meal type, time
 * limits, favorites, cookable-from-pantry, soft diets such as keto —
 * is a preference: a recipe that misses one can still be offered, but
 * it is ranked lower and the miss is returned in `relaxed` so the UI
 * can say in plain English exactly what was relaxed for that recipe.
 *
 * Screening (never offered at all): a recipe with no search-word or
 * synonym match in its title, tags, cuisine or ingredients (a
 * description-only mention is not enough), a recipe containing an
 * ingredient the search words excluded ("no mushroom", "without
 * peanut", "mushroom-free"), and a recipe explicitly tagged as a
 * different meal type than the one selected or named in the search
 * ("breakfast pancakes" must not offer a dinner-tagged pancake; an
 * untagged recipe is only a labelled preference miss).
 *
 * Ranking is by degree of violation, not just count: each relaxed
 * preference costs its base penalty times how badly it is missed
 * (180 minutes against a 30-minute cap costs far more than 35
 * minutes; missing most pantry ingredients costs more than missing
 * one; hard against an easy pick costs more than medium). The total
 * is returned as `violation` and each miss carries its `degree`.
 */

export interface RelaxedConstraint {
  key: string;
  /** Plain-English label, e.g. "Takes about 60 minutes in total (over your 30-minute limit)". */
  label: string;
  /** How badly this preference is missed: 1 = just missed, more = worse. */
  degree: number;
}

export interface RankedAlternative {
  recipe: Recipe;
  /** Final ranking score (relevance minus relaxed-constraint penalties). */
  score: number;
  /** Weighted match against the search words alone. */
  relevance: number;
  /** Total degree-weighted cost of every relaxed preference (0 = none). */
  violation: number;
  /** Preferences this recipe does not meet; empty when it meets them all. */
  relaxed: RelaxedConstraint[];
  /** Essential asks this recipe keeps, in plain English ("Has chicken"). */
  kept: string[];
}

export interface AlternativeOptions {
  query: string;
  savedAllergies?: string[];
  savedDietaryPreferences?: string[];
  /** Selected diet filter id, or 'saved' for all saved preferences. */
  diet?: string;
  mealType?: string;
  maxTotalMinutes?: number | null;
  /** True when maxTotalMinutes is exclusive ("under 20"): exactly
   * that many minutes misses it. The query's own phrasing is
   * combined in too. */
  maxTotalMinutesExclusive?: boolean;
  maxPrepMinutes?: number | null;
  cuisine?: string;
  tag?: string;
  difficulty?: string;
  favoritesOnly?: boolean;
  favoriteIds?: string[];
  cookableOnly?: boolean;
  /** True when every ingredient is in the pantry (page supplies this). */
  isCookable?: (recipe: Recipe) => boolean;
  /** Fraction (0–1) of ingredients missing/partial in the pantry. */
  pantryMissingFraction?: (recipe: Recipe) => number | null;
  limit?: number;
  /**
   * Which non-safety constraints the user allows relaxing, chosen in
   * the search UI: 'time' (prep/total time limits), 'cuisine', and
   * 'main-ingredient' (an ingredient named in the search words).
   * When given, a listed constraint may be relaxed and labelled as
   * before, and an unlisted one is kept strictly — a recipe that
   * misses it is not offered at all. When omitted, the previous
   * behaviour holds: time and cuisine may relax, a named ingredient
   * never does. Allergies and hard dietary rules are safety rules
   * and are never relaxable, whatever this list contains.
   */
  relaxable?: string[];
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

function relevanceFor(
  recipe: Recipe,
  words: string[]
): { score: number; strongMatch: boolean } {
  if (!words.length) return { score: 0, strongMatch: true };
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
  // A match in title/tags/cuisine/ingredients is a real connection to
  // the search; a description-only mention ("serve with rice" on a
  // stew) is not, and must not put an unrelated recipe in the list.
  let strongMatch = false;
  const strongFields = fields.slice(0, 4);
  for (const word of words) {
    for (const field of fields) {
      if (fieldHas(field.tokens, word)) score += field.weight;
    }
    if (strongFields.some((f) => fieldHas(f.tokens, word))) strongMatch = true;
    // Synonyms count for less than the word the user actually typed.
    for (const synonym of SYNONYMS[word] ?? []) {
      for (const field of fields) {
        if (fieldHas(field.tokens, synonym)) score += field.weight / 2;
      }
      if (strongFields.some((f) => fieldHas(f.tokens, synonym))) {
        strongMatch = true;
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
  return { score, strongMatch };
}

/**
 * Ingredients the search words explicitly excluded: "no mushroom",
 * "without peanuts", "avoid cilantro", "mushroom-free soup". These
 * are screened out, and the excluded word must not count as relevance
 * (previously "no mushroom rice" boosted mushroom recipes).
 */
const NEGATORS = new Set([
  'no', 'not', 'without', 'avoid', 'omit', 'skip', 'exclude', 'excluding',
]);

function negatedTerms(query: string): string[] {
  const raw = tokens(query);
  const excluded = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const word = raw[i]!;
    // "mushroom-free" / "mushroom free": the word before "free".
    if (word === 'free' && i > 0 && !STOPWORDS.has(raw[i - 1]!)) {
      excluded.add(raw[i - 1]!);
    }
    if (!NEGATORS.has(word)) continue;
    // Collect the content words that follow ("no mushroom or onion"),
    // stopping at the first ordinary stopword that is not a joiner.
    for (let j = i + 1; j < Math.min(raw.length, i + 5); j += 1) {
      const next = raw[j]!;
      if (next === 'or' || next === 'and') continue;
      if (STOPWORDS.has(next) || /^\d+$/.test(next)) break;
      excluded.add(next);
    }
  }
  return [...excluded];
}

/** Meal type named in the search words, if any ("breakfast pancakes"). */
function mealTypeInQuery(query: string): string | null {
  const words = new Set(tokens(query));
  for (const meal of MEAL_TYPES) {
    if (meal.tags.some((t) => words.has(stem(t)))) return meal.value;
  }
  return null;
}

/** True when the recipe is explicitly tagged as some other meal type. */
function taggedAsOtherMealType(recipe: Recipe, mealType: string): boolean {
  if (matchesMealType(recipe, mealType)) return false;
  const tags = new Set((recipe.tags ?? []).map((t) => t.trim().toLowerCase()));
  return MEAL_TYPES.some(
    (meal) => meal.value !== mealType && meal.tags.some((t) => tags.has(t))
  );
}

interface SoftConstraint {
  key: string;
  label: string | ((recipe: Recipe) => string);
  /** Base ranking cost of relaxing it; bigger = kept longer. */
  penalty: number;
  /**
   * Degree of violation: 0 when met, 1 when just missed, more the
   * worse the miss (time overage ratio, pantry-missing fraction,
   * difficulty distance). Cost charged is penalty × degree.
   */
  violation: (recipe: Recipe) => number;
}

const binary = (meets: (recipe: Recipe) => boolean) => (recipe: Recipe) =>
  meets(recipe) ? 0 : 1;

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
      violation: binary((r) => ids.has(r.id)),
    });
  }
  if (options.tag) {
    const tag = options.tag.trim().toLowerCase();
    soft.push({
      key: 'tag',
      label: `Not tagged “${options.tag}”`,
      penalty: 6,
      violation: binary((r) => (r.tags ?? []).some((t) => t.trim().toLowerCase() === tag)),
    });
  }
  if (options.difficulty) {
    const levels = ['easy', 'medium', 'hard'];
    const wanted = levels.indexOf(options.difficulty.toLowerCase());
    soft.push({
      key: 'difficulty',
      label: (r) =>
        r.difficulty
          ? `${r.difficulty[0]!.toUpperCase()}${r.difficulty.slice(1)} difficulty, not ${options.difficulty}`
          : `Not ${options.difficulty} difficulty`,
      penalty: 6,
      // Degree = distance on the easy–medium–hard scale, so hard
      // against an easy pick misses twice as badly as medium does.
      violation: (r) => {
        const actual = levels.indexOf((r.difficulty ?? '').toLowerCase());
        if (wanted < 0 || actual < 0) return r.difficulty === options.difficulty ? 0 : 1;
        return Math.abs(actual - wanted);
      },
    });
  }
  if (options.cookableOnly) {
    soft.push({
      key: 'cookable',
      label: (r) => {
        const missing = options.pantryMissingFraction?.(r);
        return missing != null && missing > 0
          ? `You may be missing about ${Math.round(missing * 100)}% of the ingredients in your pantry`
          : 'You may not have every ingredient in your pantry';
      },
      penalty: 9,
      // Degree grows with the share missing: one missing ingredient
      // is a small miss, most of the recipe missing is a big one.
      violation: (r) => {
        if (options.isCookable?.(r)) return 0;
        const missing = options.pantryMissingFraction?.(r);
        return missing == null ? 1 : 0.5 + Math.min(1, Math.max(0, missing)) * 1.5;
      },
    });
  }
  if (options.cuisine) {
    const cuisine = options.cuisine.trim().toLowerCase();
    soft.push({
      key: 'cuisine',
      label: `Not ${options.cuisine} cuisine`,
      penalty: 12,
      violation: binary((r) => (r.cuisine ?? '').trim().toLowerCase() === cuisine),
    });
  }
  // Meal type selected in the filters or named in the search words.
  // Explicitly other-meal-tagged recipes are screened out below; an
  // untagged recipe is a labelled preference miss here.
  const wantedMealType = options.mealType || mealTypeInQuery(options.query);
  if (wantedMealType) {
    soft.push({
      key: 'meal-type',
      label: `Not tagged as ${wantedMealType}`,
      penalty: 15,
      violation: binary((r) => matchesMealType(r, wantedMealType)),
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
        violation: binary((r) => matchesDietary(r, pref)),
      });
    }
  } else if (selectedDiet && !selectedIsHard) {
    soft.push({
      key: 'diet',
      label: `Not marked ${selectedDiet}`,
      penalty: 18,
      violation: binary((r) => matchesDietary(r, selectedDiet)),
    });
  }
  if (options.maxPrepMinutes != null) {
    const cap = options.maxPrepMinutes;
    soft.push({
      key: 'max-prep-time',
      label: (r) =>
        (r.prepTime ?? 0) > cap
          ? `Prep takes about ${r.prepTime} minutes (over your ${cap}-minute limit)`
          : `Prep may take longer than ${cap} minutes`,
      penalty: 21,
      // Degree = how far over the cap, as a ratio (unknown prep = 1).
      violation: (r) => {
        const prep = r.prepTime ?? 0;
        if (prep > 0 && prep <= cap) return 0;
        return prep > cap && cap > 0 ? prep / cap : 1;
      },
    });
  }
  // The stricter of the filter cap and the time named in the search
  // words ("quick", "under 20 minutes") is the preference to label.
  // "Under 20" is exclusive: exactly 20 minutes misses it and is
  // labelled, never counted as meeting the limit.
  const timeCap = combineTimeCaps(
    options.maxTotalMinutes != null
      ? { minutes: options.maxTotalMinutes, exclusive: options.maxTotalMinutesExclusive ?? false }
      : null,
    intent.maxTotalMinutes != null
      ? { minutes: intent.maxTotalMinutes, exclusive: intent.maxTotalMinutesExclusive }
      : null
  );
  if (timeCap) {
    const cap = timeCap.minutes;
    const exclusive = timeCap.exclusive;
    soft.push({
      key: 'max-total-time',
      label: (r) => {
        const total = recipeTotalMinutes(r);
        if (total > cap)
          return `Takes about ${total} minutes in total (over your ${cap}-minute limit)`;
        if (total === cap && exclusive)
          return `Takes about ${total} minutes in total (not under your ${cap}-minute limit)`;
        return `May take longer than ${cap} minutes in total`;
      },
      penalty: 24,
      // Degree = how far over the cap, as a ratio: 35 minutes against
      // a 30 cap is a near miss, 180 minutes is six times over.
      // Unknown time (no minutes, no quick tag) counts as 1.
      violation: (r) => {
        if (withinMaxTotalMinutes(r, cap, exclusive)) return 0;
        const total = recipeTotalMinutes(r);
        return total >= cap && cap > 0 ? total / cap : 1;
      },
    });
  }

  const excluded = negatedTerms(options.query);
  const words = queryTokens(options.query).filter((w) => !excluded.includes(w));
  const seen = new Set<string>();
  const ranked: RankedAlternative[] = [];
  for (const recipe of recipes) {
    if (!recipe?.id || seen.has(recipe.id)) continue;
    seen.add(recipe.id);
    const names = [recipe.title, ...(recipe.ingredients ?? []).map((i) => i.name)];
    // Essential constraints: never relaxed, whatever the relevance.
    if (findAllergyConflict(names, savedAllergies)) continue;
    if (findDietaryConflict(names, hardPrefs)) continue;
    // An ingredient named in the search words is mandatory unless
    // the user explicitly allowed relaxing the main ingredient:
    // by default relax the time limit (labelled below), never the
    // ingredient itself.
    const relaxMainIngredient = (options.relaxable ?? []).includes(
      'main-ingredient'
    );
    const missingMainIngredients = intent.requiredIngredients.filter(
      (group) =>
        !hasRequiredIngredients([...names, ...(recipe.tags ?? [])], [group])
    );
    if (missingMainIngredients.length > 0 && !relaxMainIngredient) {
      continue;
    }
    // Ingredients the search words excluded are never offered back.
    const nameTokens = tokens(names.join(' '));
    const tagTokens = tokens((recipe.tags ?? []).join(' '));
    if (
      excluded.some((term) => fieldHas(nameTokens, term) || fieldHas(tagTokens, term))
    ) {
      continue;
    }
    // A recipe tagged as a different meal type is unrelated to the
    // meal asked for, however relevant its ingredients are.
    if (wantedMealType && taggedAsOtherMealType(recipe, wantedMealType)) continue;

    const { score: relevance, strongMatch } = relevanceFor(recipe, words);
    // No real connection to the search words: not an alternative.
    if (words.length > 0 && !strongMatch) continue;

    const relaxed: RelaxedConstraint[] = [];
    let violation = 0;
    // Constraints the user did not allow relaxing are kept strictly:
    // missing one screens the recipe out instead of labelling it.
    const relaxGroup = (key: string): string | null =>
      key === 'cuisine'
        ? 'cuisine'
        : key === 'max-total-time' || key === 'max-prep-time'
          ? 'time'
          : null;
    let keptStrictly = false;
    for (const constraint of soft) {
      const degree = constraint.violation(recipe);
      if (degree > 0) {
        const group = relaxGroup(constraint.key);
        if (
          group &&
          options.relaxable !== undefined &&
          !options.relaxable.includes(group)
        ) {
          keptStrictly = true;
          break;
        }
        relaxed.push({
          key: constraint.key,
          label:
            typeof constraint.label === 'function'
              ? constraint.label(recipe)
              : constraint.label,
          degree: Math.round(degree * 100) / 100,
        });
        violation += constraint.penalty * degree;
      }
    }
    if (keptStrictly) continue;
    for (const group of missingMainIngredients) {
      relaxed.push({
        key: 'main-ingredient',
        label: `Does not have the main ingredient you named (${group[0]})`,
        degree: 1,
      });
      violation += 30;
    }
    const kept: string[] = [
      ...intent.requiredIngredients
        .filter((group) => !missingMainIngredients.includes(group))
        .map((group) => `Has ${group[0]}`),
      ...[...new Map(hardPrefs.map((pref) => [pref.toLowerCase(), pref])).values()].map(
        (pref) => `Keeps ${pref}`
      ),
      ...(savedAllergies.length ? ['Avoids your saved allergies'] : []),
    ];
    ranked.push({
      recipe,
      relevance,
      violation: Math.round(violation * 100) / 100,
      score: relevance - violation,
      relaxed,
      kept,
    });
  }

  ranked.sort(
    (a, b) =>
      b.score - a.score ||
      a.violation - b.violation ||
      a.relaxed.length - b.relaxed.length ||
      b.relevance - a.relevance ||
      (recipeTotalMinutes(a.recipe) || Number.MAX_SAFE_INTEGER) -
        (recipeTotalMinutes(b.recipe) || Number.MAX_SAFE_INTEGER) ||
      a.recipe.title.localeCompare(b.recipe.title)
  );
  return ranked.slice(0, options.limit ?? 6);
}
