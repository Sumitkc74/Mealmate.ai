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
  'gelatine', 'lard', 'anchovy',
];
const FISH = [
  'fish', 'salmon', 'tuna', 'cod', 'anchovy', 'anchovies',
  'fish sauce', 'tilapia', 'trout', 'shrimp', 'prawn', 'crab',
  'lobster', 'clam', 'mussel', 'oyster', 'scallop', 'squid',
  'calamari', 'seafood',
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

/** Preference name (normalised) -> ingredient terms that violate it. */
export const HARD_DIETARY_CONSTRAINTS: Record<string, readonly string[]> = {
  vegan: [...MEAT, ...FISH, ...DAIRY, ...EGG, 'honey'],
  vegetarian: [...MEAT, ...FISH],
  pescatarian: MEAT.filter((t) => t !== 'anchovy'),
  'gluten free': GLUTEN,
  glutenfree: GLUTEN,
  'dairy free': DAIRY,
  dairyfree: DAIRY,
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
