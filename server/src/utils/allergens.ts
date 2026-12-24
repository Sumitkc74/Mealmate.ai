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
    'milk', 'butter', 'cheese', 'yogurt', 'cream', 'sour cream',
    'heavy cream', 'buttermilk', 'ghee', 'casein', 'whey', 'ricotta',
    'parmesan', 'mozzarella', 'cheddar', 'brie', 'feta', 'yoghurt', 'paneer',
  ],
  gluten: [
    'wheat', 'flour', 'all-purpose flour', 'bread', 'pasta', 'barley',
    'rye', 'couscous', 'bulgur', 'soy sauce', 'seitan', 'semolina',
  ],
  wheat: [
    'wheat', 'flour', 'all-purpose flour', 'bread', 'pasta', 'barley',
    'rye', 'couscous', 'bulgur', 'soy sauce', 'seitan', 'semolina',
  ],
  soy: [
    'soy sauce', 'tofu', 'tempeh', 'edamame', 'miso', 'soy milk',
    'tamari', 'soy lecithin',
  ],
  nuts: [
    'almond', 'walnut', 'cashew', 'pecan', 'pistachio', 'macadamia',
    'peanut', 'peanut butter', 'hazelnut',
  ],
  'tree-nuts': [
    'almond', 'walnut', 'cashew', 'pecan', 'pistachio', 'hazelnut',
    'macadamia', 'brazil nut', 'pine nut', 'chestnut',
  ],
  peanuts: ['peanut', 'peanut butter', 'peanut oil'],
  eggs: ['egg', 'egg yolk', 'egg white', 'mayonnaise', 'mayo', 'meringue'],
  fish: [
    'salmon', 'tuna', 'cod', 'anchovy', 'fish sauce', 'tilapia', 'trout',
  ],
  shellfish: [
    'shrimp', 'prawn', 'crab', 'lobster', 'clam', 'mussel', 'oyster', 'scallop',
    'squid', 'calamari',
  ],
  sesame: ['sesame', 'tahini', 'sesame oil', 'sesame seed'],
  alliums: [
    'garlic', 'onion', 'shallot', 'leek', 'chive', 'scallion', 'spring onion',
  ],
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
  'almond', 'cashew', 'coconut', 'flax', 'hazelnut', 'hemp',
  'macadamia', 'oat', 'pea', 'pecan', 'pistachio', 'rice',
  'soy', 'sunflower', 'walnut',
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
  'peanut', 'almond', 'cashew', 'hazelnut', 'cocoa', 'shea',
  'sunflower', 'apple',
];
const NON_WHEAT_FLOUR_QUALIFIERS = [
  'almond', 'rice', 'coconut', 'oat', 'chickpea', 'corn', 'tapioca',
  'cassava', 'buckwheat', 'quinoa', 'sorghum', 'potato', 'soy',
];
// Compound foods that genuinely contain the allergen inside a longer
// word (buttermilk is dairy; eggplant is not egg).
const COMPOUND_ALLERGEN_WORDS: Record<string, string[]> = {
  milk: ['buttermilk'],
  egg: ['eggnog'],
  cheese: ['cheesecake'],
  bread: ['breadcrumb'],
};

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
  } else if (bareTerm === 'flour') {
    normalisedIngredient = stripQualified(
      normalisedIngredient,
      NON_WHEAT_FLOUR_QUALIFIERS,
      'flour'
    );
  } else if (bareTerm === 'cream') {
    // "coconut cream" is not dairy cream (dairy-free/vegan checks).
    normalisedIngredient = stripQualified(
      normalisedIngredient,
      PLANT_MILK_QUALIFIERS,
      'cream'
    );
  }
  if (normalisedIngredient.includes(normalisedTerm)) return true;
  const compounds = COMPOUND_ALLERGEN_WORDS[bareTerm] ?? [];
  return compounds.some((word) => normalisedIngredient.includes(` ${word} `));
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
