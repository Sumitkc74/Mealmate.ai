/**
 * Keyword ranking for "search by meaning" when the AI service is
 * unreachable, so search degrades to ordinary search instead of
 * failing.
 *
 * Matching is whole-word after light stemming (pastas -> pasta,
 * comforting -> comfort), never substring, so "egg" does not surface
 * eggplant. A small synonym map adds related terms at lower weight
 * than the words actually typed: pasta and noodles are related, not
 * identical, so a noodle dish ranks below a pasta dish for "pastas"
 * but above unrelated recipes. Concept words ("healthy", "warm",
 * "comforting") expand to the tag/ingredient words recipes actually
 * carry. Mirrors the expansion in ai-service/app/_text.py.
 */
import { stemWord, stemmedTokens } from './ingredientMatch';
import { findAllergyConflict } from './allergens';
import {
  combineTimeCaps,
  findDietaryConflict,
  hasRequiredIngredients,
  parseSearchIntent,
  withinMaxTotalMinutes,
} from './dietary';

export const SEARCH_SYNONYMS: Record<string, string[]> = {
  pasta: ['noodle', 'spaghetti'],
  noodle: ['pasta', 'ramen'],
  healthy: ['light', 'nutritious', 'salad', 'vegetable', 'high fiber', 'low carb'],
  health: ['light', 'nutritious', 'salad', 'vegetable', 'high fiber', 'low carb'],
  warm: ['soup', 'stew', 'comfort', 'hearty', 'cozy'],
  comfort: ['comfort', 'soup', 'stew', 'hearty', 'cozy', 'casserole'],
  cozy: ['comfort', 'soup', 'stew', 'hearty'],
  hearty: ['comfort', 'soup', 'stew', 'filling'],
  spicy: ['chili', 'hot', 'curry'],
  quick: ['fast', 'easy'],
  easy: ['quick', 'simple'],
  creamy: ['cream', 'cheese'],
  cream: ['creamy', 'cheese'],
  cheesy: ['cheese'],
  sweet: ['dessert'],
  veggie: ['vegetable'],
  vegetable: ['veggie'],
  eggplant: ['aubergine'],
  aubergine: ['eggplant'],
  zucchini: ['courgette'],
  courgette: ['zucchini'],
  cilantro: ['coriander'],
  shrimp: ['prawn'],
  prawn: ['shrimp'],
  chickpea: ['garbanzo'],
};

const STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'with',
  'for',
  'me',
  'please',
  'something',
  'anything',
  'recipe',
  'recipes',
  'dish',
  'dishes',
  'food',
  'meal',
  'meals',
  'idea',
  'ideas',
  'i',
  'want',
  'make',
]);

export interface SearchableRecipeLike {
  title: string;
  description?: string;
  cuisine?: string;
  tags?: string[];
  ingredients?: Array<string | { name: string }>;
  prepTime?: number | null;
  cookTime?: number | null;
  totalTime?: number | null;
}

export interface KeywordRankConstraints {
  allergies?: string[];
  dietaryPreferences?: string[];
  maxTotalMinutes?: number | null;
  /** True when maxTotalMinutes is exclusive ("under 20"): exactly
   * that many minutes does not fit. The query's own phrasing is
   * combined in too, so "under 20" stays exclusive even when the
   * caller passes an inclusive cap. */
  maxTotalMinutesExclusive?: boolean;
  /**
   * Caller explicitly allowed the time preference to relax (search
   * alternatives): the query's own "quick / under N minutes" cap then
   * stops screening, so slower matches can be offered labelled.
   * Allergies, dietary rules and named ingredients are unaffected —
   * they are never relaxable.
   */
  relaxTime?: boolean;
  /**
   * Caller explicitly allowed the named main ingredient to relax
   * (`relax: ['main-ingredient']`): recipes without it may be
   * offered labelled. Allergies and dietary rules still screen.
   */
  relaxMainIngredient?: boolean;
}

interface QueryConcept {
  /** Stemmed terms that count as an exact match for this query word. */
  exact: Set<string>;
  /** Stemmed related terms, worth less than an exact match. */
  related: Set<string>;
}

function queryConcepts(query: string): QueryConcept[] {
  const tokens = query
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  return tokens.map((token) => {
    const stem = stemWord(token);
    const related = new Set<string>();
    for (const synonym of SEARCH_SYNONYMS[token] ?? SEARCH_SYNONYMS[stem] ?? []) {
      for (const t of stemmedTokens(synonym)) related.add(t);
    }
    related.delete(stem);
    return { exact: new Set([token, stem]), related };
  });
}

const FIELD_WEIGHTS = { title: 3, tagsCuisine: 2.5, ingredients: 1.5, description: 1 };
const RELATED_FACTOR = 0.55;

export function keywordRank<T extends SearchableRecipeLike>(
  recipes: T[],
  query: string,
  topK: number,
  constraints: KeywordRankConstraints = {}
): Array<{ recipe: T; score: number }> {
  // Hard filters BEFORE ranking, exactly like meaning search: saved
  // allergies/diets plus constraints named in the query itself
  // ("quick meatless dinner" excludes beef/chicken/fish and anything
  // over 30 minutes total). Title counts as a screening name, so a
  // "Chicken ..." title cannot slip past on generic ingredients.
  const intent = parseSearchIntent(query);
  const prefs = [...(constraints.dietaryPreferences ?? []), ...intent.dietaryPreferences];
  const cap = constraints.relaxTime
    ? null
    : combineTimeCaps(
        constraints.maxTotalMinutes != null
          ? {
              minutes: constraints.maxTotalMinutes,
              exclusive: constraints.maxTotalMinutesExclusive ?? false,
            }
          : null,
        intent.maxTotalMinutes != null
          ? { minutes: intent.maxTotalMinutes, exclusive: intent.maxTotalMinutesExclusive }
          : null
      );
  recipes = recipes.filter((recipe) => {
    const names = [
      recipe.title,
      ...(recipe.ingredients ?? []).map((i) => (typeof i === 'string' ? i : i.name)),
    ];
    return (
      !findAllergyConflict(names, constraints.allergies ?? []) &&
      !findDietaryConflict(names, prefs) &&
      // An ingredient named in the query ("chicken dinner") is
      // mandatory unless the caller explicitly relaxed the main
      // ingredient, exactly as in meaning search and alternatives.
      (constraints.relaxMainIngredient ||
        hasRequiredIngredients([...names, ...(recipe.tags ?? [])], intent.requiredIngredients)) &&
      withinMaxTotalMinutes(recipe, cap?.minutes ?? null, cap?.exclusive ?? false)
    );
  });
  const concepts = queryConcepts(query);
  if (concepts.length === 0) return [];
  const phrase = query.toLowerCase().replace(/\s+/g, ' ').trim();

  const scored = recipes.map((recipe) => {
    const fields: Array<[Set<string>, number]> = [
      [new Set(stemmedTokens(recipe.title)), FIELD_WEIGHTS.title],
      [
        new Set(stemmedTokens(`${recipe.cuisine ?? ''} ${(recipe.tags ?? []).join(' ')}`)),
        FIELD_WEIGHTS.tagsCuisine,
      ],
      [
        new Set(
          stemmedTokens(
            (recipe.ingredients ?? []).map((i) => (typeof i === 'string' ? i : i.name)).join(' ')
          )
        ),
        FIELD_WEIGHTS.ingredients,
      ],
      [new Set(stemmedTokens(recipe.description ?? '')), FIELD_WEIGHTS.description],
    ];

    let score = 0;
    let matchedConcepts = 0;
    for (const concept of concepts) {
      let conceptScore = 0;
      for (const [tokens, weight] of fields) {
        if ([...concept.exact].some((t) => tokens.has(t))) {
          conceptScore += weight;
        } else if ([...concept.related].some((t) => tokens.has(t))) {
          conceptScore += weight * RELATED_FACTOR;
        }
      }
      if (conceptScore > 0) matchedConcepts += 1;
      score += conceptScore;
    }
    if (score === 0) return { recipe, score: 0 };
    // Coverage: matching every query word beats matching one word in
    // many fields. A single weak related hit in a description only is
    // below the threshold and dropped as noise.
    score *= 0.5 + 0.5 * (matchedConcepts / concepts.length);
    if (phrase.length >= 3 && recipe.title.toLowerCase().includes(phrase)) score += 2;
    return { recipe, score: Number(score.toFixed(3)) };
  });

  return scored
    .filter((entry) => entry.score >= 0.75)
    .sort((a, b) => b.score - a.score || a.recipe.title.localeCompare(b.recipe.title))
    .slice(0, topK);
}
