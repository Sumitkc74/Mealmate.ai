/**
 * Server-side mirror of the ai-service allergen hierarchy
 * (`ai-service/app/knowledge_graph.py`, `_ALLERGEN_HIERARCHY`).
 *
 * The server cannot import Python code, so the group → ingredient mapping
 * is duplicated here. Keep the two in sync: this file must not invent
 * allergen groups beyond what the ai-service hierarchy defines, and any
 * entry added or removed there should be mirrored here.
 *
 * Used by `chatActions` to screen library recipes before the AI assistant
 * adds them to a meal plan — generated recipes are allergy-aware by
 * construction (allergies are passed to the generator), but a library match
 * bypasses that entirely, so it needs an explicit check.
 */

/**
 * Allergen group → concrete ingredient terms, copied verbatim from the
 * ai-service `_ALLERGEN_HIERARCHY`. Keys and entries are lowercase.
 * 12 groups: the 7 original groups plus "wheat" (mirrors the gluten
 * members — the UI preset label is "Wheat / Gluten"), "tree-nuts",
 * "peanuts", "alliums" and "sesame" (so a sesame allergy also catches
 * tahini), which are keys because the built-in UI presets
 * (client/src/components/pantry/allergenPresets.ts) are saved verbatim
 * and must expand. "mustard", "celery" and "sulfites" are not groups;
 * they match themselves.
 */
export const ALLERGEN_HIERARCHY: Record<string, readonly string[]> = {
  dairy: [
    'milk',
    'butter',
    'cheese',
    'yogurt',
    'cream',
    'sour cream',
    'heavy cream',
    'buttermilk',
    'ghee',
    'casein',
    'whey',
    'ricotta',
    'parmesan',
    'mozzarella',
    'cheddar',
    'brie',
    'feta',
    'yoghurt',
    'paneer',
  ],
  gluten: [
    'wheat',
    'flour',
    'all-purpose flour',
    'bread',
    'pasta',
    'barley',
    'rye',
    'couscous',
    'bulgur',
    'soy sauce',
    'seitan',
    'semolina',
  ],
  wheat: [
    'wheat',
    'flour',
    'all-purpose flour',
    'bread',
    'pasta',
    'barley',
    'rye',
    'couscous',
    'bulgur',
    'soy sauce',
    'seitan',
    'semolina',
  ],
  soy: ['soy sauce', 'tofu', 'tempeh', 'edamame', 'miso', 'soy milk', 'tamari', 'soy lecithin'],
  nuts: [
    'almond',
    'walnut',
    'cashew',
    'pecan',
    'pistachio',
    'macadamia',
    'peanut',
    'peanut butter',
    'hazelnut',
  ],
  'tree-nuts': [
    'almond',
    'walnut',
    'cashew',
    'pecan',
    'pistachio',
    'hazelnut',
    'macadamia',
    'brazil nut',
    'pine nut',
    'chestnut',
  ],
  peanuts: ['peanut', 'peanut butter', 'peanut oil'],
  eggs: ['egg', 'egg yolk', 'egg white', 'mayonnaise', 'mayo', 'meringue'],
  fish: ['salmon', 'tuna', 'cod', 'anchovy', 'fish sauce', 'tilapia', 'trout'],
  shellfish: [
    'shrimp',
    'prawn',
    'crab',
    'lobster',
    'clam',
    'mussel',
    'oyster',
    'scallop',
    'squid',
    'calamari',
  ],
  sesame: ['sesame', 'tahini', 'sesame oil', 'sesame seed'],
  alliums: ['garlic', 'onion', 'shallot', 'leek', 'chive', 'scallion', 'spring onion'],
};

/**
 * Union of profile and payload allergies (case-insensitive dedupe).
 * Profile allergies are authoritative for signed-in users: a payload
 * can add allergies but can never remove profile ones — an empty
 * `allergies: []` (or opting out of profile preferences) must not
 * override the profile and screen nothing.
 */
export function mergeAllergies(
  profileAllergies: string[] | undefined,
  payloadAllergies: string[] | undefined
): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const allergy of [...(profileAllergies ?? []), ...(payloadAllergies ?? [])]) {
    const trimmed = allergy.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key)) continue;
    seen.add(key);
    merged.push(trimmed);
  }
  return merged;
}

/**
 * Expand saved allergy terms (e.g. 'dairy') into concrete ingredient terms,
 * mirroring `CulinaryKnowledgeGraph.expand_allergens` in the ai-service.
 * A term that is not a hierarchy group expands to itself only.
 */
export function expandAllergies(allergies: string[]): Set<string> {
  const expanded = new Set<string>();
  for (const allergy of allergies ?? []) {
    const norm = allergy.toLowerCase().trim();
    if (!norm) continue;
    expanded.add(norm);
    for (const term of ALLERGEN_HIERARCHY[norm] ?? []) {
      expanded.add(term);
    }
  }
  return expanded;
}

/**
 * Plant-based milks are NOT dairy milk: a saved 'dairy' (or 'milk')
 * allergy must not block a recipe whose only 'milk' is a plant milk
 * ('coconut milk', 'almond milk', ...). The 'milk' term still matches
 * real milk, and a saved 'soy' allergy still catches 'soy milk'
 * because the 'soy' term itself matches. Keep this list and rule
 * identical in server/src/utils/allergens.ts, client/src/lib/allergens.ts,
 * ai-service/app/planner.py, ai-service/app/recommender.py,
 * ai-service/app/recipe_gen.py and ai-service/app/rag.py.
 * Do not change the 12-group hierarchy.
 */
export const PLANT_MILK_QUALIFIERS: readonly string[] = [
  'almond',
  'cashew',
  'coconut',
  'flax',
  'hazelnut',
  'hemp',
  'macadamia',
  'oat',
  'pea',
  'pecan',
  'pistachio',
  'rice',
  'soy',
  'sunflower',
  'walnut',
];

/**
 * Remove plant-milk phrases from a normalised (space-padded) ingredient
 * string, so a bare 'milk' match only sees real (dairy) milk. A recipe
 * with both plant milk and real milk still matches, because only the
 * plant-milk phrase is removed.
 */
function stripPlantMilks(normalisedIngredient: string): string {
  let stripped = normalisedIngredient;
  for (const qualifier of PLANT_MILK_QUALIFIERS) {
    stripped = stripped.split(` ${qualifier} milk `).join(' ');
  }
  return stripped;
}

/**
 * Normalise an ingredient / allergen term for matching: lowercase, split
 * on non-alphanumerics, and strip a trailing 's' so plurals ('eggs') match
 * singular terms ('egg'). Returns a space-padded string so whole-word
 * phrase matching is a plain `includes` check.
 */
function normaliseForMatch(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((w) => {
      // Light plural stemming: berries->berry, tomatoes->tomato,
      // eggs->egg. Never truncates into a different food
      // (eggplant/peanut/licorice stay whole).
      if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
      if (w.endsWith('oes')) return w.slice(0, -2);
      if (/(?:ses|xes|zes|ches|shes)$/.test(w)) return w.slice(0, -2);
      if (w.length > 2 && w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) return w.slice(0, -1);
      return w;
    });
  return ` ${words.join(' ')} `;
}

const NON_DAIRY_BUTTER_QUALIFIERS = [
  'peanut',
  'almond',
  'cashew',
  'hazelnut',
  'cocoa',
  'shea',
  'sunflower',
  'apple',
];
const NON_WHEAT_FLOUR_QUALIFIERS = [
  'almond',
  'rice',
  'coconut',
  'oat',
  'chickpea',
  'corn',
  'tapioca',
  'cassava',
  'buckwheat',
  'quinoa',
  'sorghum',
  'potato',
  'soy',
];
// Compound foods that genuinely contain the allergen inside a longer
// word (buttermilk is dairy; eggplant is not egg), plus named foods
// that traditionally contain the allergen even though their name never
// says so (pecorino is a cheese, worcestershire sauce is made with
// anchovies, nutella is hazelnut and milk, hummus is made with
// tahini). Substitution screening must catch these. Mirror:
// `_COMPOUND_ALLERGEN_WORDS` in ai-service/app/_text.py.
const COMPOUND_ALLERGEN_WORDS: Record<string, string[]> = {
  // Derivatives whose name hides the allergen (lactose/whey/casein/
  // ghee are milk; albumin/mayonnaise/meringue are egg; seitan/
  // semolina are gluten; tahini is sesame) and alternative names
  // (groundnut = peanut, prawn = shrimp, shoyu = soy sauce).
  milk: ['buttermilk', 'nutella', 'custard', 'lactose', 'whey', 'casein', 'caseinate', 'ghee'],
  dairy: [
    'buttermilk',
    'nutella',
    'custard',
    'lactose',
    'whey',
    'casein',
    'caseinate',
    'ghee',
    'pecorino',
    'gruyere',
    'gouda',
    'halloumi',
    'mascarpone',
    'burrata',
    'provolone',
    'edam',
    'cheesecake',
  ],
  egg: [
    'eggnog',
    'aioli',
    'hollandaise',
    'bearnaise',
    'custard',
    'brioche',
    'mayonnaise',
    'mayo',
    'albumin',
    'ovalbumin',
    'meringue',
    'lysozyme',
  ],
  cheese: [
    'cheesecake',
    'pecorino',
    'gruyere',
    'gouda',
    'halloumi',
    'mascarpone',
    'burrata',
    'provolone',
    'edam',
  ],
  butter: ['croissant', 'brioche', 'hollandaise', 'bearnaise', 'ghee'],
  flour: ['brioche', 'croissant'],
  wheat: [
    'brioche',
    'croissant',
    'semolina',
    'durum',
    'spelt',
    'farro',
    'kamut',
    'bulgur',
    'couscous',
    'seitan',
  ],
  gluten: ['seitan', 'semolina', 'bulgur', 'couscous', 'malt', 'spelt', 'farro', 'kamut', 'durum'],
  bread: ['breadcrumb', 'breadcrumbs'],
  anchovy: ['worcestershire'],
  fish: ['worcestershire'],
  hazelnut: ['nutella'],
  almond: ['marzipan', 'frangipane'],
  peanut: ['groundnut'],
  shrimp: ['prawn'],
  casein: ['caseinate'],
  sesame: ['hummus', 'tahini'],
  tahini: ['hummus'],
  soy: ['shoyu', 'tofu', 'tempeh', 'edamame', 'miso', 'tamari'],
};

// "<group>-free <head>" labels: "gluten-free flour" is not wheat
// flour, "dairy-free cheese" is not cheese, "egg-free mayonnaise"
// has no egg. The qualifier must sit just before the head (gap of at
// most one token, e.g. "dairy-free ice cream") so an unrelated
// "-free" elsewhere cannot hide a real allergen ("peanut-free
// kitchen, add peanut oil" still matches peanut). Mirror:
// `_FREE_QUALIFIER_SUPPRESSES` in ai-service/app/_text.py.
const FREE_QUALIFIER_SUPPRESSES: Record<string, readonly string[]> = {
  gluten: [
    'flour',
    'bread',
    'pasta',
    'couscous',
    'bulgur',
    'semolina',
    'barley',
    'rye',
    'seitan',
    'wheat',
    'all purpose flour',
  ],
  wheat: [
    'flour',
    'bread',
    'pasta',
    'couscous',
    'bulgur',
    'semolina',
    'barley',
    'rye',
    'seitan',
    'gluten',
    'all purpose flour',
  ],
  dairy: [
    'milk',
    'butter',
    'cheese',
    'cream',
    'yogurt',
    'yoghurt',
    'buttermilk',
    'ghee',
    'casein',
    'whey',
    'ricotta',
    'parmesan',
    'mozzarella',
    'cheddar',
    'brie',
    'feta',
    'paneer',
    'sour cream',
    'heavy cream',
  ],
  milk: ['milk', 'cheese', 'butter', 'cream', 'yogurt', 'yoghurt'],
  egg: ['egg', 'mayonnaise', 'mayo', 'meringue', 'egg yolk', 'egg white'],
  eggs: ['egg', 'mayonnaise', 'mayo', 'meringue', 'egg yolk', 'egg white'],
  soy: [
    'soy',
    'tofu',
    'tempeh',
    'edamame',
    'miso',
    'tamari',
    'soy sauce',
    'soy milk',
    'soy lecithin',
  ],
  sesame: ['sesame', 'tahini', 'sesame oil', 'sesame seed'],
  nut: [
    'almond',
    'walnut',
    'cashew',
    'pecan',
    'pistachio',
    'hazelnut',
    'macadamia',
    'brazil nut',
    'pine nut',
    'chestnut',
    'peanut',
    'peanut butter',
    'nut',
  ],
  peanut: ['peanut', 'peanut butter', 'peanut oil'],
  sugar: ['sugar'],
};

// Words that negate the allergen term right after them ("no peanut",
// "without egg", "avoid adding milk", "free from soy", "replace the
// butter with oil"). One filler verb may sit between negator and term.
const NEGATORS = new Set([
  'no',
  'not',
  'never',
  'without',
  'avoid',
  'omit',
  'skip',
  'replace',
  'swap',
  'substitute',
]);
const NEGATOR_FILLERS = new Set(['add', 'adding', 'use', 'using', 'any', 'the']);

/** True when this occurrence of the term is explicitly negated. */
function occurrenceIsNegated(tokens: string[], start: number, termTokens: string[]): boolean {
  const end = start + termTokens.length;
  // "<term>-free" / "<term> free", "<term> substitute/alternative".
  const after = tokens[end];
  if (after && ['free', 'substitute', 'alternative'].includes(after)) {
    return true;
  }
  const before = tokens.slice(Math.max(0, start - 4), start);
  // "instead of butter, use oil" names the food being removed.
  if (before.includes('instead')) return true;
  // "free from soy", "free of wheat" (also "free from soy and wheat").
  if (before.includes('free') && before.some((w) => w === 'from' || w === 'of')) {
    return true;
  }
  const last = before[before.length - 1];
  const secondLast = before[before.length - 2];
  if (last && NEGATORS.has(last)) return true;
  if (secondLast && last && NEGATORS.has(secondLast) && NEGATOR_FILLERS.has(last)) {
    return true;
  }
  const termText = termTokens.join(' ');
  for (let i = Math.max(0, start - 3); i < start - 1; i += 1) {
    const qualifier = tokens[i];
    if (
      qualifier &&
      tokens[i + 1] === 'free' &&
      start - (i + 2) <= 1 &&
      (FREE_QUALIFIER_SUPPRESSES[qualifier] ?? []).includes(termText)
    ) {
      return true;
    }
  }
  return false;
}

function stripQualified(
  normalisedIngredient: string,
  qualifiers: readonly string[],
  head: string
): string {
  let stripped = normalisedIngredient;
  for (const qualifier of qualifiers) {
    stripped = stripped.split(` ${qualifier} ${head} `).join(' ');
  }
  return stripped;
}

/** Remove an exact safe-compound phrase ("butter bean", "cream of tartar"). */
function stripPhrase(normalisedIngredient: string, phrase: string): string {
  return normalisedIngredient.split(` ${phrase} `).join(' ');
}

/** True when the ingredient name contains the allergen term as a whole word or phrase. */
export function ingredientMatchesTerm(ingredientName: string, term: string): boolean {
  let normalisedIngredient = normaliseForMatch(ingredientName);
  const normalisedTerm = normaliseForMatch(term);
  const bareTerm = normalisedTerm.trim();
  // Qualified heads that are not the allergen food: a bare 'milk'
  // never matches a plant milk, 'butter' never matches peanut
  // butter, 'flour' never matches almond flour. Other terms
  // (e.g. 'soy', 'soy milk', 'peanut') match as before.
  if (bareTerm === 'milk') {
    normalisedIngredient = stripPlantMilks(normalisedIngredient);
  } else if (bareTerm === 'butter') {
    normalisedIngredient = stripQualified(
      normalisedIngredient,
      NON_DAIRY_BUTTER_QUALIFIERS,
      'butter'
    );
    // "sunflower seed butter": the seed sits between qualifier and
    // head. "butter beans" are lima beans, not dairy.
    for (const qualifier of NON_DAIRY_BUTTER_QUALIFIERS) {
      normalisedIngredient = stripPhrase(normalisedIngredient, `${qualifier} seed butter`);
    }
    normalisedIngredient = stripPhrase(normalisedIngredient, 'butter bean');
  } else if (bareTerm === 'flour') {
    normalisedIngredient = stripQualified(
      normalisedIngredient,
      NON_WHEAT_FLOUR_QUALIFIERS,
      'flour'
    );
  } else if (bareTerm === 'cream') {
    // "coconut cream" is not dairy cream (dairy-free/vegan checks);
    // "cream of tartar" is a leavening acid, also not dairy.
    normalisedIngredient = stripQualified(normalisedIngredient, PLANT_MILK_QUALIFIERS, 'cream');
    normalisedIngredient = stripPhrase(normalisedIngredient, 'cream of tartar');
  } else if (bareTerm === 'yogurt' || bareTerm === 'yoghurt') {
    // "coconut yogurt" / "soy yogurt" are plant yogurts, not dairy
    // (a soy allergy still catches soy yogurt via the soy term).
    normalisedIngredient = stripQualified(normalisedIngredient, PLANT_MILK_QUALIFIERS, bareTerm);
  } else if (bareTerm === 'cheese') {
    // "vegan cheese" / "plant based cheese" contain no dairy cheese.
    normalisedIngredient = stripQualified(normalisedIngredient, ['vegan'], 'cheese');
    normalisedIngredient = stripPhrase(normalisedIngredient, 'plant based cheese');
  }
  const tokens = normalisedIngredient.trim().split(' ').filter(Boolean);
  const termTokens = bareTerm.split(' ').filter(Boolean);
  if (!termTokens.length) return false;
  for (let i = 0; i + termTokens.length <= tokens.length; i += 1) {
    if (
      termTokens.every((t, j) => tokens[i + j] === t) &&
      !occurrenceIsNegated(tokens, i, termTokens)
    ) {
      return true;
    }
  }
  const compounds = COMPOUND_ALLERGEN_WORDS[bareTerm] ?? [];
  return tokens.some((tok, i) => compounds.includes(tok) && !occurrenceIsNegated(tokens, i, [tok]));
}

/**
 * Every text a generated recipe will show the user, for screening:
 * ingredient names plus title, description and instruction steps. A
 * model can hide an allergen in a step ("serve with grated
 * parmesan") while leaving it out of the ingredient list, so
 * screening ingredients alone is not enough. Each text is matched
 * separately so a phrase cannot form across a boundary.
 */
export function generatedRecipeScreenTexts(recipe: {
  title?: string | null;
  description?: string | null;
  ingredients?: Array<{ name?: string | null }> | null;
  instructions?: string[] | null;
}): string[] {
  const texts = (recipe.ingredients ?? []).map((i) => String(i?.name ?? ''));
  if (recipe.title) texts.push(recipe.title);
  if (recipe.description) texts.push(recipe.description);
  texts.push(...(recipe.instructions ?? []));
  return texts.filter((t) => t && t.trim());
}

export interface AllergyConflict {
  /** The recipe ingredient name, as stored on the recipe. */
  ingredient: string;
  /** The saved allergy term it violates, as the user saved it. */
  allergy: string;
}

/**
 * Find the first ingredient that violates one of the user's saved allergies.
 * Returns `null` when nothing conflicts. Matching is whole-word based, so
 * 'eggplant' does not falsely match an 'egg' allergy, while 'parmesan
 * cheese' still matches both 'parmesan' and 'cheese'.
 */
export function findAllergyConflict(
  ingredientNames: string[],
  allergies: string[]
): AllergyConflict | null {
  if (!allergies?.length || !ingredientNames?.length) return null;
  const expanded = expandAllergies(allergies);
  for (const ingredient of ingredientNames) {
    if (!ingredient) continue;
    for (const term of expanded) {
      if (ingredientMatchesTerm(ingredient, term)) {
        // Report the saved allergy the user recognises, not the expanded term.
        const allergy =
          allergies.find((a) => {
            const norm = a.toLowerCase().trim();
            return norm === term || (ALLERGEN_HIERARCHY[norm] ?? []).includes(term);
          }) ?? term;
        return { ingredient, allergy };
      }
    }
  }
  return null;
}
