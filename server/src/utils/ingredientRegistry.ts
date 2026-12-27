/**
 * Canonical ingredient registry (server mirror of
 * `ai-service/app/ingredient_registry.py`): stable ids + same-food
 * aliases, so "scallion" and "green onion" are one ingredient while
 * "tofu" and "fish" never collapse into each other. Keep the alias map
 * in sync with the Python registry.
 */


const STEM_EXCEPTIONS = new Set([
  'hummus', 'asparagus', 'couscous', 'oats', 'molasses', 'swiss',
]);

/** Light suffix stemmer (mirrors ai-service/app/_text.py stem_word). */
export function stemWord(word: string): string {
  const w = word.toLowerCase();
  if (STEM_EXCEPTIONS.has(w) || w.length <= 2) return w;
  if (w === 'leaves') return 'leaf';
  if (w === 'chilies' || w === 'chillies' || w === 'chilli') return 'chili';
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

/** Alias (normalised) -> canonical name. Same-food names only. */
export const INGREDIENT_ALIASES: Record<string, string> = {
  scallion: 'green onion',
  scallions: 'green onion',
  'spring onion': 'green onion',
  'spring onions': 'green onion',
  'coriander leaf': 'cilantro',
  'coriander leaves': 'cilantro',
  'garlic clove': 'garlic',
  'all purpose flour': 'flour',
  'plain flour': 'flour',
  aubergine: 'eggplant',
  courgette: 'zucchini',
  'garbanzo bean': 'chickpea',
  'garbanzo beans': 'chickpea',
  prawn: 'shrimp',
  prawns: 'shrimp',
  capsicum: 'bell pepper',
  rocket: 'arugula',
  'icing sugar': 'powdered sugar',
  'caster sugar': 'sugar',
  'double cream': 'heavy cream',
  'single cream': 'cream',
  'soured cream': 'sour cream',
  yoghurt: 'yogurt',
  'minced beef': 'ground beef',
  'beef mince': 'ground beef',
  'chicken stock': 'chicken broth',
  'vegetable stock': 'vegetable broth',
  'beef stock': 'beef broth',
  cornflour: 'cornstarch',
  'bicarbonate of soda': 'baking soda',
};

const DESCRIPTOR_WORDS = new Set([
  'fresh', 'dried', 'chopped', 'diced', 'minced', 'sliced', 'cooked',
  'raw', 'boneless', 'skinless', 'large', 'medium', 'small', 'ripe',
  'organic', 'finely', 'roughly', 'thinly', 'extra', 'virgin',
]);

/** Canonical form: descriptors dropped, words stemmed, aliases folded. */
export function canonicalIngredientName(name: string): string {
  const tokens = stemmedTokens(name).filter((t) => !DESCRIPTOR_WORDS.has(t));
  const joined = tokens.join(' ');
  if (!joined) return name.toLowerCase().trim();
  // Raw-name lookup too: stemming turns "spring" into "spr".
  const raw = name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return INGREDIENT_ALIASES[joined] ?? INGREDIENT_ALIASES[raw] ?? joined;
}

/** Stable id for an ingredient name (`Scallions` -> `green-onion`). */
export function canonicalIngredientId(name: string): string {
  return canonicalIngredientName(name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** True when two names are the same canonical ingredient. */
export function sameIngredient(a: string, b: string): boolean {
  const idA = canonicalIngredientId(a);
  return idA !== '' && idA === canonicalIngredientId(b);
}
