/**
 * Word-boundary ingredient matching for pantry-vs-recipe checks.
 *
 * Names match as whole words after light stemming, never as
 * substrings: "egg" does not match "eggplant", "rice" does not match
 * "licorice", "pea" does not match "peanut", "butter" does not match
 * "peanut butter", and "olive oil" does not match "sesame oil".
 * "chicken" still matches "chicken breast" and "olive oil" matches
 * "extra virgin olive oil". Mirrors ai-service/app/_text.py
 * `ingredient_names_match`.
 */
import { canonicalIngredientName } from './ingredientRegistry';

export { stemWord, stemmedTokens } from './ingredientRegistry';

const DESCRIPTOR_WORDS = new Set([
  'fresh', 'dried', 'chopped', 'diced', 'minced', 'sliced', 'cooked',
  'raw', 'boneless', 'skinless', 'ground', 'large', 'medium', 'small',
  'ripe', 'organic', 'finely', 'roughly', 'thinly', 'extra', 'virgin',
  'clove', 'pinch', 'bunch', 'tbsp', 'tsp', 'cup', 'oz', 'gram', 'kg',
  'ml', 'tablespoon', 'teaspoon', 'can', 'package',
]);


// Heads where a lone modifier is a different food (rice != rice
// vinegar, soy != soy sauce, chicken != chicken broth).
const MODIFIER_ONLY_HEADS = new Set([
  'vinegar', 'sauce', 'oil', 'stock', 'broth', 'powder', 'extract',
  'juice', 'paste',
]);

// Heads where a non-default qualifier changes the food (butter !=
// peanut butter, milk != coconut milk, flour != almond flour).
const QUALIFIED_HEADS: Record<string, Set<string>> = {
  butter: new Set(['peanut', 'almond', 'cashew', 'hazelnut', 'cocoa', 'shea', 'sunflower', 'apple']),
  milk: new Set([
    'almond', 'cashew', 'coconut', 'flax', 'hazelnut', 'hemp',
    'macadamia', 'oat', 'pea', 'pecan', 'pistachio', 'rice', 'soy',
    'sunflower', 'walnut',
  ]),
  flour: new Set([
    'almond', 'rice', 'coconut', 'oat', 'chickpea', 'corn', 'tapioca',
    'cassava', 'buckwheat', 'quinoa', 'sorghum', 'potato', 'soy',
  ]),
};

function canonicalTokens(name: string): string[] {
  // Registry canonical form (aliases folded: scallion == green onion),
  // plus unit words the registry keeps ("garlic clove" -> garlic is an
  // alias; a bare trailing unit is dropped here).
  return canonicalIngredientName(name)
    .split(' ')
    .filter((t) => t && !DESCRIPTOR_WORDS.has(t));
}

export function ingredientNamesMatch(a: string, b: string): boolean {
  const ta = canonicalTokens(a);
  const tb = canonicalTokens(b);
  if (ta.length === 0 || tb.length === 0) return false;
  if (ta.join(' ') === tb.join(' ')) return true;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  const starts: number[] = [];
  for (let i = 0; i + short.length <= long.length; i += 1) {
    if (short.every((t, j) => long[i + j] === t)) starts.push(i);
  }
  if (starts.length === 0) return false;
  if (short.length > 1) return true;
  const token = short[0]!;
  return starts.some((i) => {
    // Lone modifier before a transforming head: different food.
    if (i === 0 && long.length > 1 && MODIFIER_ONLY_HEADS.has(long[long.length - 1]!)) {
      return false;
    }
    // Lone head with a qualifier that changes the food.
    const qualifiers = QUALIFIED_HEADS[token];
    if (qualifiers && i > 0 && qualifiers.has(long[i - 1]!)) return false;
    return true;
  });
}
