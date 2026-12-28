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

/**
 * Ingredients the search words ask for by name ("chicken dinner",
 * "mushroom rice", "egg or tuna sandwich"). These are mandatory, not
 * ranking hints: a recipe without the named ingredient is not a match
 * and must never be offered as a "closest alternative" either — when
 * nothing satisfies every constraint, time/cuisine/other preferences
 * are relaxed and labelled, but the named ingredient, saved allergies
 * and hard dietary rules are kept. Generic words expand to their
 * members ("fish" is satisfied by salmon, "cheese" by feta) and
 * same-food aliases count (shrimp = prawn, aubergine = eggplant);
 * related-but-different foods do not (pasta is not noodles, tofu is
 * not chicken). Negated mentions ("without soy", "no mushroom",
 * "mushroom-free", "egg substitute") are exclusions, never required.
 * Each inner array is an any-of group ("egg or tuna"); every group
 * must be satisfied. Mirror: `ai-service/app/dietary.py`
 * required_ingredient_groups — keep the term lists in sync.
 */
const REQUIRED_INGREDIENT_GROUPS: Record<string, readonly string[]> = {
  fish: [
    'fish', 'salmon', 'tuna', 'cod', 'anchovy', 'tilapia', 'trout',
    'sardine', 'mackerel', 'haddock', 'halibut', 'bass', 'perch', 'catfish',
  ],
  seafood: [
    'seafood', 'fish', 'salmon', 'tuna', 'cod', 'anchovy', 'tilapia',
    'trout', 'sardine', 'mackerel', 'haddock', 'halibut', 'bass',
    'perch', 'catfish', 'shrimp', 'prawn', 'crab', 'lobster', 'clam',
    'mussel', 'oyster', 'scallop', 'squid', 'calamari',
  ],
  shellfish: [
    'shellfish', 'shrimp', 'prawn', 'crab', 'lobster', 'clam', 'mussel',
    'oyster', 'scallop', 'squid', 'calamari',
  ],
  meat: [
    'meat', 'beef', 'pork', 'chicken', 'turkey', 'duck', 'lamb', 'veal',
    'bacon', 'ham', 'sausage', 'steak', 'venison', 'goat', 'mutton',
    'rabbit', 'bison',
  ],
  nut: [
    'nut', 'almond', 'walnut', 'cashew', 'pecan', 'pistachio',
    'macadamia', 'hazelnut', 'chestnut', 'peanut',
  ],
  cheese: [
    'cheese', 'feta', 'mozzarella', 'parmesan', 'cheddar', 'ricotta',
    'brie', 'paneer', 'pecorino', 'halloumi', 'mascarpone', 'burrata',
    'provolone', 'gouda', 'gruyere',
  ],
  soy: ['soy', 'tofu', 'tempeh', 'edamame', 'miso', 'tamari'],
  shrimp: ['shrimp', 'prawn'],
  prawn: ['prawn', 'shrimp'],
  eggplant: ['eggplant', 'aubergine'],
  aubergine: ['aubergine', 'eggplant'],
  zucchini: ['zucchini', 'courgette'],
  courgette: ['courgette', 'zucchini'],
  chickpea: ['chickpea', 'garbanzo'],
  garbanzo: ['garbanzo', 'chickpea'],
  yogurt: ['yogurt', 'yoghurt'],
  yoghurt: ['yoghurt', 'yogurt'],
  capsicum: ['capsicum', 'bell pepper'],
  arugula: ['arugula', 'rocket'],
  rocket: ['rocket', 'arugula'],
  oatmeal: ['oatmeal', 'oat'],
};

/** Two-word asks consumed as one ingredient, so "coconut milk" does
 * not also require dairy milk and "peanut butter" does not require
 * butter. Values are the matcher terms that satisfy the ask. */
const REQUIRED_INGREDIENT_PHRASES: Record<string, readonly string[]> = {
  'coconut milk': ['coconut milk', 'coconut'],
  'soy milk': ['soy milk'],
  'almond milk': ['almond milk'],
  'oat milk': ['oat milk'],
  'rice milk': ['rice milk'],
  'cashew milk': ['cashew milk'],
  'peanut butter': ['peanut butter'],
  'almond butter': ['almond butter'],
  'cashew butter': ['cashew butter'],
  'soy sauce': ['soy sauce', 'tamari', 'shoyu'],
  'fish sauce': ['fish sauce'],
  'sweet potato': ['sweet potato', 'yam'],
  'bell pepper': ['bell pepper', 'capsicum'],
  'green onion': ['green onion', 'spring onion', 'scallion'],
  'spring onion': ['spring onion', 'green onion', 'scallion'],
  'black bean': ['black bean'],
  'kidney bean': ['kidney bean'],
  'sour cream': ['sour cream'],
  'heavy cream': ['heavy cream', 'double cream'],
  'cream cheese': ['cream cheese'],
  'chicken breast': ['chicken'],
  'chicken thigh': ['chicken'],
  'ground beef': ['beef'],
  'minced beef': ['beef'],
  'egg white': ['egg'],
  'egg yolk': ['egg'],
  'tomato sauce': ['tomato'],
  'peanut sauce': ['peanut'],
};

const REQUIRED_INGREDIENT_TERMS = new Set([
  // Proteins and other main ingredients.
  'beef', 'pork', 'chicken', 'turkey', 'duck', 'lamb', 'veal', 'bacon',
  'ham', 'sausage', 'salami', 'pepperoni', 'prosciutto', 'chorizo',
  'steak', 'mince', 'meatball', 'venison', 'goat', 'mutton', 'rabbit',
  'bison', 'gelatin', 'salmon', 'tuna', 'cod', 'anchovy', 'tilapia',
  'trout', 'shrimp', 'prawn', 'crab', 'lobster', 'clam', 'mussel',
  'oyster', 'scallop', 'squid', 'calamari', 'sardine', 'mackerel',
  'haddock', 'halibut', 'bass', 'perch', 'catfish', 'tofu', 'tempeh',
  'edamame', 'miso', 'tamari', 'seitan', 'egg', 'paneer', 'feta',
  'mozzarella', 'parmesan', 'cheddar', 'ricotta', 'brie', 'yogurt',
  'yoghurt', 'butter', 'milk', 'cream', 'ghee', 'chickpea', 'garbanzo',
  'lentil', 'bean', 'pea', 'peanut', 'almond', 'walnut', 'cashew',
  'pecan', 'pistachio', 'hazelnut', 'chestnut', 'sesame', 'tahini',
  'coconut', 'avocado', 'pesto', 'hummus', 'kimchi',
  // Grains that name the main ingredient. Starch/dish-form words
  // (pasta, noodle, rice, bread, tortilla...) are deliberately not
  // mandatory: they are related-form asks where semantic synonyms
  // are intentional ("pastas" may surface a noodle dish second).
  'quinoa', 'oat', 'potato', 'corn', 'yam',
  // Produce and flavourings a recipe is named for.
  'mushroom', 'tomato', 'spinach', 'kale',
  'broccoli', 'cauliflower', 'carrot', 'zucchini', 'courgette',
  'eggplant', 'aubergine', 'cucumber', 'pepper',   'banana', 'apple', 'mango', 'pineapple',
  'strawberry', 'blueberry', 'raspberry', 'peach', 'pear', 'pumpkin',
  'squash', 'beet', 'celery', 'cabbage', 'lettuce', 'arugula', 'rocket',
      'chocolate',   'capsicum', 'asparagus',
  // Generic asks, expanded by REQUIRED_INGREDIENT_GROUPS above.
  ...Object.keys(REQUIRED_INGREDIENT_GROUPS),
]);

const REQUIRED_NEGATORS = new Set([
  'no', 'without', 'not', 'never', 'avoid', 'omit', 'skip', 'exclude',
  'excluding',
]);
// Words that may sit between a negator and the food it excludes
// ("not vegan", "no longer vegetarian", "without any soy").
const REQUIRED_NEGATION_FILLERS = new Set([
  'any', 'the', 'adding', 'use', 'using', 'longer', 'more', 'vegan',
  'vegetarian', 'meatless', 'pescatarian', 'pescetarian', 'gluten',
  'dairy', 'lactose',
]);

function stemRequiredToken(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.endsWith('oes')) return word.slice(0, -2);
  if (/(?:ses|xes|zes|ches|shes)$/.test(word)) return word.slice(0, -2);
  if (word.length > 2 && word.endsWith('s') && !/(?:ss|us|is)$/.test(word)) {
    return word.slice(0, -1);
  }
  return word;
}

const REQUIRED_WITH_KEPT_TERMS = new Set([
  'beef', 'pork', 'chicken', 'turkey', 'duck', 'lamb', 'veal', 'bacon',
  'ham', 'sausage', 'salami', 'pepperoni', 'prosciutto', 'chorizo',
  'steak', 'mince', 'meatball', 'venison', 'goat', 'mutton', 'rabbit',
  'bison', 'salmon', 'tuna', 'cod', 'anchovy', 'tilapia', 'trout',
  'shrimp', 'prawn', 'crab', 'lobster', 'clam', 'mussel', 'oyster',
  'scallop', 'squid', 'calamari', 'sardine', 'mackerel', 'haddock',
  'halibut', 'bass', 'perch', 'catfish', 'fish', 'seafood', 'shellfish',
  'meat', 'tofu', 'tempeh', 'edamame', 'seitan', 'egg', 'chickpea',
  'garbanzo', 'lentil', 'bean', 'peanut',
]);

export function requiredIngredientGroups(query: string): string[][] {
  const tokens = query
    .toLowerCase()
    .replace(/\//g, ' or ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map(stemRequiredToken);
  const groups: string[][] = [];
  let pendingNegation = false;
  // Just consumed an excluded ingredient: a following "or"/"and"
  // keeps the exclusion going ("no mushroom or onion").
  let negationContinues = false;
  let previousToken = '';
  // After "with", only a protein/main food stays mandatory; a
  // garnish there ("salmon with lemon", "quinoa with feta") is a
  // preference the ranking already rewards, not a hard filter.
  let afterWith = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (REQUIRED_NEGATORS.has(token)) {
      pendingNegation = true;
      negationContinues = false;
      previousToken = token;
      continue;
    }
    if (token === 'free' && (tokens[i + 1] === 'from' || tokens[i + 1] === 'of')) {
      pendingNegation = true;
      negationContinues = false;
      previousToken = token;
      i += 1; // consume from/of
      continue;
    }
    if ((token === 'or' || token === 'and') && negationContinues) {
      pendingNegation = true;
      negationContinues = false;
      previousToken = token;
      continue;
    }
    if (token === 'with') {
      afterWith = true;
      previousToken = token;
      continue;
    }
    const phrase = i + 1 < tokens.length ? `${token} ${tokens[i + 1]}` : '';
    const phraseTerms = REQUIRED_INGREDIENT_PHRASES[phrase];
    const isTerm = Boolean(phraseTerms) || REQUIRED_INGREDIENT_TERMS.has(token);
    if (!isTerm) {
      // An ordinary word between a negator and a later food ends the
      // exclusion ("not too spicy chicken" still asks for chicken).
      if (!REQUIRED_NEGATION_FILLERS.has(token)) pendingNegation = false;
      negationContinues = false;
      previousToken = token;
      continue;
    }
    const after = tokens[i + (phraseTerms ? 2 : 1)];
    const secondaryWithAsk =
      afterWith && !REQUIRED_WITH_KEPT_TERMS.has(token);
    const negated =
      secondaryWithAsk ||
      pendingNegation ||
      after === 'free' ||
      after === 'substitute' ||
      after === 'alternative';
    pendingNegation = false;
    if (negated) {
      negationContinues = true;
    } else {
      negationContinues = false;
      const terms = phraseTerms ?? REQUIRED_INGREDIENT_GROUPS[token] ?? [token];
      // "egg or tuna": one any-of group, not two mandatory foods.
      if (previousToken === 'or' && groups.length > 0) {
        for (const term of terms) {
          if (!groups[groups.length - 1]!.includes(term)) {
            groups[groups.length - 1]!.push(term);
          }
        }
      } else if (!groups.some((g) => g.join('|') === terms.join('|'))) {
        groups.push([...terms]);
      }
    }
    previousToken = phraseTerms ? tokens[i + 1]! : token;
    if (phraseTerms) i += 1;
  }
  return groups;
}

/**
 * True when every mandatory ingredient group is present in the
 * recipe's title, ingredient names or tags (whole-word matching, so
 * "eggplant" is not egg and "chicken stock" alone is not a chicken
 * dish — stock/broth/seasoning mentions are stripped before matching,
 * as are "-free" qualifiers so "dairy-free cheese" counts as cheese).
 */
export function hasRequiredIngredients(
  names: string[],
  groups: string[][]
): boolean {
  if (!groups.length) return true;
  const cleaned = names.filter(Boolean).map((name) =>
    ` ${name.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `
      .replace(/\b[a-z]+ free\b/g, ' ')
      .replace(
        /\b(?:[a-z]+ or )*[a-z]+ (?:stock|broth|bouillon|flavoring|flavouring|seasoning|powder|extract|flavored|flavoured)\b/g,
        ' '
      )
  );
  return groups.every((group) =>
    group.some((term) =>
      cleaned.some((name) => {
        // Seasoning-only mentions are not the vegetable/grain asked
        // for ("black pepper" is not a pepper dish, "cauliflower
        // rice" is not rice) — unless that phrase itself was asked.
        const scoped =
          term === 'pepper'
            ? name.replace(/\b(?:black|white) pepper\b/g, ' ')
            : term === 'rice'
              ? name.replace(/\bcauliflower rice\b/g, ' cauliflower ')
              : name;
        return ingredientMatchesTerm(scoped, term);
      })
    )
  );
}

export interface SearchIntent {
  /** Hard dietary constraints named in the query itself, as
   * preference names for findDietaryConflict. */
  dietaryPreferences: string[];
  /** "quick"/"fast" (or an explicit minute cap) as a hard total-time
   * ceiling in minutes; null when the query says nothing about time. */
  maxTotalMinutes: number | null;
  /** True when the ceiling is exclusive: "under 20 minutes" /
   * "less than 20 minutes" / "<20 minutes" mean total < 20, so a
   * recipe taking exactly 20 minutes does NOT fit. "within 20",
   * "at most 20", "20 minutes or less", "<=20", a bare "20-minute"
   * and "quick" (30) are inclusive (total <= cap). */
  maxTotalMinutesExclusive: boolean;
  /** Ingredients named in the query, as any-of groups; every group
   * is mandatory (see requiredIngredientGroups). */
  requiredIngredients: string[][];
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

/** A total-time ceiling: `exclusive` means total < minutes
 * ("under 20"), otherwise total <= minutes ("within 20"). */
export interface TimeCap {
  minutes: number;
  exclusive: boolean;
}

/**
 * The stricter of two time ceilings (either may be absent): the
 * smaller minute count wins, and at the same count the exclusive
 * bound wins ("under 20" + "up to 20" is still under 20; "quick"
 * (<=30) + "under 45" is <=30).
 */
export function combineTimeCaps(a: TimeCap | null, b: TimeCap | null): TimeCap | null {
  if (!a) return b;
  if (!b) return a;
  if (a.minutes !== b.minutes) return a.minutes < b.minutes ? a : b;
  return { minutes: a.minutes, exclusive: a.exclusive || b.exclusive };
}

/**
 * Parse hard constraints out of a free-text search query, so
 * "quick meatless dinner" is a filter, not just ranking words:
 * meatless/vegetarian/vegan/gluten-free/dairy-free/nut-free (etc.)
 * exclude conflicting recipes before any ranking, and quick/fast
 * caps total time at 30 minutes (an explicit "under 20 minutes" /
 * "15-minute" cap wins when smaller; "under"/"less than" is an
 * exclusive bound, "within"/"at most"/"or less" inclusive — see
 * SearchIntent.maxTotalMinutesExclusive). Negated diets ("non-vegetarian",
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
  let cap: TimeCap | null = null;
  // Symbolic bounds are read from the raw query: the punctuation
  // stripping above would turn "<20 minutes" into a bare (inclusive)
  // "20 minutes".
  const symbolic = query
    .toLowerCase()
    .match(/(<=|<)\s*(\d{1,3})\s*(?:min|mins|minute|minutes)\b/);
  const explicit = text.match(
    /\b(under|below|less than|fewer than|within|at most|no more than|max(?:imum)?|in)?\s*(\d{1,3})\s*(?:min|mins|minute|minutes)(?:\s+or\s+(less|under|fewer))?\b/
  );
  if (symbolic) {
    cap = { minutes: Number(symbolic[2]), exclusive: symbolic[1] === '<' };
  } else if (explicit) {
    // "20 minutes or less/under" states the endpoint is allowed, so
    // it is inclusive however it is phrased.
    const exclusive =
      !explicit[3] &&
      ['under', 'below', 'less than', 'fewer than'].includes(explicit[1] ?? '');
    cap = { minutes: Number(explicit[2]), exclusive };
  }
  if (/\b(quick|fast|speedy)\b/.test(text)) {
    cap = combineTimeCaps(cap, { minutes: 30, exclusive: false });
  }
  return {
    dietaryPreferences,
    maxTotalMinutes: cap?.minutes ?? null,
    maxTotalMinutesExclusive: cap?.exclusive ?? false,
    requiredIngredients: requiredIngredientGroups(query),
  };
}

/**
 * True when a recipe satisfies a hard total-time ceiling. A known
 * total decides on its own (a "quick" tag cannot rescue a 90-minute
 * recipe); when no time is recorded, only an explicit quick/fast tag
 * counts as evidence.
 */
export function withinMaxTotalMinutes(
  recipe: { prepTime?: number | null; cookTime?: number | null; totalTime?: number | null; tags?: string[] },
  maxTotalMinutes: number | null,
  exclusive = false
): boolean {
  if (maxTotalMinutes == null) return true;
  const total = (recipe.prepTime ?? 0) + (recipe.cookTime ?? 0) || (recipe.totalTime ?? 0);
  if (total > 0) return exclusive ? total < maxTotalMinutes : total <= maxTotalMinutes;
  return (recipe.tags ?? []).some((t) => {
    const tag = t.trim().toLowerCase();
    if (tag === 'quick' || tag === 'fast') return true;
    // A numeric tag is evidence only up to its own number: a
    // "30-minute" tag does not prove "under 30" (it may take
    // exactly 30), and proves nothing for a 20-minute cap either.
    const numeric = tag.match(/^(\d{1,3})[ -]minutes?$/);
    if (!numeric) return false;
    const tagMinutes = Number(numeric[1]);
    return exclusive ? tagMinutes < maxTotalMinutes : tagMinutes <= maxTotalMinutes;
  });
}
