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

const STEM_EXCEPTIONS = new Set([
  'hummus', 'asparagus', 'couscous', 'oats', 'molasses', 'swiss',
]);

export function stemWord(word: string): string {
  const w = word.toLowerCase();
  if (STEM_EXCEPTIONS.has(w) || w.length <= 2) return w;
  if (w === 'leaves') return 'leaf';
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith('oes')) return w.slice(0, -2);
  if (/(?:ses|xes|zes|ches|shes)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('ing') && w.length > 5) {
    let stem = w.slice(0, -3);
    if (stem.length > 2 && stem.at(-1) === stem.at(-2) && !'aeiou'.includes(stem.at(-1)!)) {
      stem = stem.slice(0, -1);
    }
    return stem;
  }
  if (w.endsWith('ed') && w.length > 4) {
    let stem = w.slice(0, -2);
    if (stem.length > 2 && stem.at(-1) === stem.at(-2) && !'aeiou'.includes(stem.at(-1)!)) {
      stem = stem.slice(0, -1);
    }
    return stem;
  }
  // Adjective forms whose noun stem is a real tag/ingredient word.
  // (A general -y rule would turn "berry" into "berr".)
  if (w === 'healthy' || w === 'creamy') return w.slice(0, -1);
  if (w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

export function stemmedTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map(stemWord);
}

const DESCRIPTOR_WORDS = new Set([
  'fresh', 'dried', 'chopped', 'diced', 'minced', 'sliced', 'cooked',
  'raw', 'boneless', 'skinless', 'ground', 'large', 'medium', 'small',
  'ripe', 'organic', 'finely', 'roughly', 'thinly', 'extra', 'virgin',
  'clove', 'pinch', 'bunch', 'tbsp', 'tsp', 'cup', 'oz', 'gram', 'kg',
  'ml', 'tablespoon', 'teaspoon', 'can', 'package',
]);

const INGREDIENT_ALIASES: Record<string, string> = {
  scallion: 'green onion',
  'spring onion': 'green onion',
  'coriander leaf': 'cilantro',
  'garlic clove': 'garlic',
  'all purpose flour': 'flour',
  'plain flour': 'flour',
};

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
  const tokens = stemmedTokens(name).filter((t) => !DESCRIPTOR_WORDS.has(t));
  const joined = tokens.join(' ');
  const alias = INGREDIENT_ALIASES[joined];
  return alias ? alias.split(' ') : tokens;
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
