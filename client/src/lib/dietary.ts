/**
 * Hard dietary constraints vs soft preferences (server mirror of
 * `ai-service/app/dietary.py` / `server/src/utils/dietary.ts` — keep in sync).
 *
 * Allergies are always a hard exclusion. Among dietary preferences,
 * vegan / vegetarian / pescatarian / gluten-free / dairy-free name a
 * diet with unambiguous ingredient rules, so they are enforced as hard
 * constraints in search (including the keyword fallback), similar
 * recipes, recommendations and AI generation. Every other preference
 * (keto, mediterranean, low-carb, custom text) stays a soft ranking
 * signal. Whole-word matching: "eggplant" is vegan, "coconut milk" is
 * dairy-free, "tofu" never counts as fish.
 */
import { ingredientMatchesTerm } from './allergens';

const MEAT = [
  'beef', 'pork', 'chicken', 'turkey', 'duck', 'lamb', 'veal',
  'bacon', 'ham', 'sausage', 'salami', 'pepperoni', 'prosciutto',
  'chorizo', 'meatball', 'meatballs', 'steak', 'mince', 'gelatin',
  'meat', 'poultry', 'venison', 'goat', 'mutton', 'rabbit', 'bison',
  'gelatine', 'lard', 'anchovy',
];
const FISH = [
  'fish', 'salmon', 'tuna', 'cod', 'anchovy', 'anchovies',
  'fish sauce', 'tilapia', 'trout', 'shrimp', 'prawn', 'crab',
  'lobster', 'clam', 'mussel', 'oyster', 'scallop', 'squid',
  'calamari', 'seafood', 'shellfish', 'sardine', 'mackerel',
  'haddock', 'halibut', 'bass', 'perch', 'catfish',
];
const DAIRY = [
  'milk', 'butter', 'cheese', 'yogurt', 'yoghurt', 'cream',
  'sour cream', 'heavy cream', 'buttermilk', 'ghee', 'casein',
  'whey', 'ricotta', 'parmesan', 'mozzarella', 'cheddar', 'brie',
  'feta', 'paneer',
];
const EGG = ['egg', 'eggs', 'egg yolk', 'egg white', 'mayonnaise', 'mayo', 'meringue'];
const GLUTEN = [
  'wheat', 'flour', 'all-purpose flour', 'bread', 'pasta', 'barley',
  'rye', 'couscous', 'bulgur', 'soy sauce', 'seitan', 'semolina',
];

const NUTS = [
  'almond', 'walnut', 'cashew', 'pecan', 'pistachio', 'macadamia',
  'hazelnut', 'brazil nut', 'pine nut', 'chestnut', 'peanut',
  'peanut butter', 'nut',
];
const SOY = ['soy', 'soy sauce', 'tofu', 'tempeh', 'edamame', 'miso', 'tamari'];
const SHELLFISH = [
  'shrimp', 'prawn', 'crab', 'lobster', 'clam', 'mussel', 'oyster',
  'scallop', 'squid', 'calamari', 'shellfish',
];
const SESAME = ['sesame', 'tahini'];
const SUGAR = ['sugar', 'honey', 'syrup', 'molasses', 'agave'];
const PORK = ['pork', 'bacon', 'ham', 'prosciutto', 'chorizo', 'pepperoni', 'lard'];

/** Preference name (normalised) -> ingredient terms that violate it. */
export const HARD_DIETARY_CONSTRAINTS: Record<string, readonly string[]> = {
  vegan: [...MEAT, ...FISH, ...DAIRY, ...EGG, 'honey'],
  vegetarian: [...MEAT, ...FISH],
  pescatarian: MEAT.filter((t) => t !== 'anchovy'),
  'gluten free': GLUTEN,
  glutenfree: GLUTEN,
  'dairy free': DAIRY,
  dairyfree: DAIRY,
  // Query-intent / saved aliases with the same unambiguous rules.
  meatless: [...MEAT, ...FISH],
  'meat free': [...MEAT, ...FISH],
  'no meat': [...MEAT, ...FISH],
  'plant based': [...MEAT, ...FISH, ...DAIRY, ...EGG, 'honey'],
  pescetarian: MEAT.filter((t) => t !== 'anchovy'),
  'lactose free': DAIRY,
  'nut free': NUTS,
  nutfree: NUTS,
  'peanut free': ['peanut', 'peanut butter', 'peanut oil'],
  'egg free': EGG,
  'soy free': SOY,
  'shellfish free': SHELLFISH,
  'sesame free': SESAME,
  'wheat free': GLUTEN,
  'sugar free': SUGAR,
  'pork free': PORK,
};

function constraintKey(preference: string): string {
  return preference
    .toLowerCase()
    .replace(/-/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The subset of preferences enforced as hard constraints, keyed by
 * the preference as the user saved it. */
export function hardDietaryTerms(
  preferences: string[] | undefined | null
): Map<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  for (const pref of preferences ?? []) {
    const terms = HARD_DIETARY_CONSTRAINTS[constraintKey(pref)];
    if (terms) out.set(pref, terms);
  }
  return out;
}

export interface DietaryConflict {
  ingredient: string;
  preference: string;
}

/** First ingredient violating a hard dietary constraint, or null.
 * Soft preferences never conflict. */
export function findDietaryConflict(
  ingredientNames: string[],
  preferences: string[] | undefined | null
): DietaryConflict | null {
  const constraints = hardDietaryTerms(preferences);
  if (constraints.size === 0) return null;
  for (const ingredient of ingredientNames) {
    if (!ingredient) continue;
    for (const [preference, terms] of constraints) {
      if (terms.some((term) => ingredientMatchesTerm(ingredient, term))) {
        return { ingredient, preference };
      }
    }
  }
  return null;
}

export interface SearchIntent {
  /** Hard dietary constraints named in the query itself, as
   * preference names for findDietaryConflict. */
  dietaryPreferences: string[];
  /** "quick"/"fast" (or an explicit minute cap) as a hard total-time
   * ceiling in minutes; null when the query says nothing about time. */
  maxTotalMinutes: number | null;
}

const INTENT_PATTERNS: Array<[RegExp, string]> = [
  [/\b(meatless|meat free|no meat|without meat|veggie|vegetarian)\b/, 'vegetarian'],
  [/\b(vegan|plant based)\b/, 'vegan'],
  [/\b(pescatarian|pescetarian)\b/, 'pescatarian'],
  [/\b(gluten free|glutenfree|no gluten|without gluten|celiac|coeliac)\b/, 'gluten-free'],
  [/\b(dairy free|dairyfree|no dairy|without dairy|lactose free)\b/, 'dairy-free'],
  [/\b(nut free|nutfree|no nuts|without nuts)\b/, 'nut-free'],
  [/\b(peanut free|no peanuts|without peanuts)\b/, 'peanut-free'],
  [/\b(egg free|no eggs|without eggs)\b/, 'egg-free'],
  [/\b(soy free|no soy|without soy)\b/, 'soy-free'],
  [/\b(shellfish free|no shellfish|without shellfish)\b/, 'shellfish-free'],
  [/\b(sesame free|no sesame|without sesame)\b/, 'sesame-free'],
  [/\b(wheat free|no wheat|without wheat)\b/, 'wheat-free'],
  [/\b(sugar free|no sugar|without sugar)\b/, 'sugar-free'],
  [/\b(pork free|no pork|without pork)\b/, 'pork-free'],
  [/\b(no fish|without fish|fish free)\b/, 'vegetarian'],
];

/**
 * Parse hard constraints out of a free-text search query, so
 * "quick meatless dinner" is a filter, not just ranking words:
 * meatless/vegetarian/vegan/gluten-free/dairy-free/nut-free (etc.)
 * exclude conflicting recipes before any ranking, and quick/fast
 * caps total time at 30 minutes (an explicit "under 20 minutes" /
 * "15-minute" cap wins when smaller). Negated diets ("non-vegetarian",
 * "not vegan") do not trigger.
 */
export function parseSearchIntent(query: string): SearchIntent {
  let text = ` ${query.toLowerCase().replace(/[-_]+/g, ' ').replace(/[^a-z0-9 ]+/g, ' ')} `;
  text = text.replace(/\b(non|not|no longer)\s+(vegetarian|vegan|pescatarian|pescetarian|meatless)\b/g, ' ');
  const dietaryPreferences: string[] = [];
  for (const [pattern, pref] of INTENT_PATTERNS) {
    if (pattern.test(text) && !dietaryPreferences.includes(pref)) {
      dietaryPreferences.push(pref);
    }
  }
  let maxTotalMinutes: number | null = null;
  const explicit = text.match(
    /\b(?:under|within|less than|max(?:imum)?|in)?\s*(\d{1,3})\s*(?:min|mins|minute|minutes)\b/
  );
  if (explicit) maxTotalMinutes = Number(explicit[1]);
  if (/\b(quick|fast|speedy)\b/.test(text)) {
    maxTotalMinutes = maxTotalMinutes == null ? 30 : Math.min(maxTotalMinutes, 30);
  }
  return { dietaryPreferences, maxTotalMinutes };
}

/**
 * True when a recipe satisfies a hard total-time ceiling. A known
 * total decides on its own (a "quick" tag cannot rescue a 90-minute
 * recipe); when no time is recorded, only an explicit quick/fast tag
 * counts as evidence.
 */
export function withinMaxTotalMinutes(
  recipe: { prepTime?: number | null; cookTime?: number | null; totalTime?: number | null; tags?: string[] },
  maxTotalMinutes: number | null
): boolean {
  if (maxTotalMinutes == null) return true;
  const total = (recipe.prepTime ?? 0) + (recipe.cookTime ?? 0) || (recipe.totalTime ?? 0);
  if (total > 0) return total <= maxTotalMinutes;
  return (recipe.tags ?? []).some((t) =>
    ['quick', 'fast', '15-minute', '15 minute', '30-minute', '30 minute'].includes(
      t.trim().toLowerCase()
    )
  );
}
