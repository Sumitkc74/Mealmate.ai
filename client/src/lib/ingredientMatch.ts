/**
 * Canonical ingredient matching for pantry flows (mark-as-cooked,
 * add-to-pantry). Mirrors the server grocery canonicalization
 * (server/src/utils/groceryAggregator.ts canonicalIngredientName, which
 * the client cannot import): lowercase, parentheticals/punctuation
 * removed, descriptor words stripped, simple plurals singularized,
 * known aliases folded.
 *
 * Matching is exact on the canonical form — never substring — so
 * "egg" does not match "eggplant" and "butter" does not match
 * "peanut butter".
 */

import type { PantryItem } from '@/types';

const DESCRIPTOR_WORDS = new Set([
  'fresh', 'chopped', 'diced', 'minced', 'sliced', 'grated', 'peeled',
  'boneless', 'skinless', 'large', 'medium', 'small', 'ripe', 'organic',
  'raw', 'finely', 'roughly', 'thinly', 'coarsely', 'extra', 'virgin',
  'granulated',
]);

const SINGULAR_EXCEPTIONS = new Set([
  'hummus', 'asparagus', 'couscous', 'oats', 'molasses', 'swiss',
]);

function singularize(word: string): string {
  if (word === 'leaves') return 'leaf';
  if (SINGULAR_EXCEPTIONS.has(word) || word.length <= 2) return word;
  if (word.endsWith('ies') && word.length > 3) return `${word.slice(0, -3)}y`;
  if (word.endsWith('oes')) return word.slice(0, -2);
  if (/(?:ses|xes|zes|ches|shes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !/(?:ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

const INGREDIENT_ALIASES: Record<string, string> = {
  'chicken breast': 'chicken',
  scallion: 'green onion',
  'spring onion': 'green onion',
  'coriander leaf': 'cilantro',
  'garlic clove': 'garlic',
  'all purpose flour': 'flour',
  'plain flour': 'flour',
  'kosher salt': 'salt',
  'sea salt': 'salt',
  'table salt': 'salt',
};

export function canonicalIngredientName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const words = cleaned
    .split(' ')
    .filter((w) => !DESCRIPTOR_WORDS.has(w))
    .map(singularize);
  const name = words.join(' ').trim() || cleaned;
  return INGREDIENT_ALIASES[name] ?? name;
}

export function ingredientsMatch(a: string, b: string): boolean {
  const ca = canonicalIngredientName(a);
  return ca !== '' && ca === canonicalIngredientName(b);
}

/** Countable units folded to one spelling so bunch + bunches match. */
const COUNT_UNIT_ALIASES: Record<string, string> = {
  cloves: 'clove',
  pcs: '',
  pc: '',
  piece: '',
  pieces: '',
  count: '',
  whole: '',
  each: '',
  ea: '',
  unit: '',
  units: '',
  item: '',
  items: '',
  bunches: 'bunch',
  heads: 'head',
  stalks: 'stalk',
  sprigs: 'sprig',
  slices: 'slice',
  cans: 'can',
  packages: 'package',
  pkg: 'package',
  pkgs: 'package',
  packets: 'package',
  packet: 'package',
  bags: 'bag',
  boxes: 'box',
  bottles: 'bottle',
  jars: 'jar',
  cartons: 'carton',
  loaves: 'loaf',
  fillets: 'fillet',
  sticks: 'stick',
  sheets: 'sheet',
  drops: 'drop',
  pinches: 'pinch',
  dashes: 'dash',
  scoops: 'scoop',
  servings: 'serving',
};

/** Units that mean the same countable thing for quantity deduction. */
export function normalizeUnit(unit?: string): string {
  const u = (unit ?? '').toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
  if (u in COUNT_UNIT_ALIASES) return COUNT_UNIT_ALIASES[u]!;
  return u.replace(/s$/, '');
}

/** Convertible units to their base (ml / g), mirroring the server. */
const UNIT_TO_BASE: Record<string, { base: string; mul: number }> = {};
for (const [units, base, mul] of [
  [['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres', 'mls'], 'ml', 1],
  [['l', 'liter', 'liters', 'litre', 'litres', 'ltr', 'ltrs'], 'ml', 1000],
  [['cup', 'cups'], 'ml', 240],
  [['tbsp', 'tbs', 'tbsps', 'tablespoon', 'tablespoons'], 'ml', 15],
  [['tsp', 'tsps', 'teaspoon', 'teaspoons'], 'ml', 5],
  [['fl oz', 'floz', 'fluid ounce', 'fluid ounces'], 'ml', 29.5735],
  [['g', 'gram', 'grams', 'gm', 'gms', 'gramme', 'grammes'], 'g', 1],
  [['kg', 'kilogram', 'kilograms', 'kgs'], 'g', 1000],
  [['oz', 'ounce', 'ounces', 'ozs'], 'g', 28.3495],
  [['lb', 'lbs', 'pound', 'pounds'], 'g', 453.592],
] as Array<[string[], string, number]>) {
  for (const u of units) UNIT_TO_BASE[u] = { base, mul };
}

function toBase(
  quantity: number,
  unit?: string
): { quantity: number; unit: string } {
  const u = (unit ?? '').toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
  const conv = UNIT_TO_BASE[u];
  if (conv) return { quantity: quantity * conv.mul, unit: conv.base };
  return { quantity, unit: normalizeUnit(unit) };
}

const UNICODE_FRACTIONS: Record<string, number> = {
  '½': 1 / 2, '¼': 1 / 4, '¾': 3 / 4, '⅓': 1 / 3, '⅔': 2 / 3,
  '⅛': 1 / 8, '⅜': 3 / 8, '⅝': 5 / 8, '⅞': 7 / 8,
};

/** Parse a pantry quantity ("500", "1/2", "1 1/2", "1½"); NaN if not numeric. */
export function parsePantryQuantity(raw?: string): number {
  if (raw === undefined) return NaN;
  const text = String(raw).trim();
  let match = text.match(/^(-?\d+)\s*[- ]\s*(\d+)\s*\/\s*(\d+)/);
  if (match) {
    const denominator = Number(match[3]);
    if (denominator === 0) return NaN;
    const whole = Number(match[1]);
    const value = Math.abs(whole) + Number(match[2]) / denominator;
    return whole < 0 ? -value : value;
  }
  match = text.match(/^(-?\d+)\s*\/\s*(\d+)/);
  if (match) {
    const denominator = Number(match[2]);
    return denominator === 0 ? NaN : Number(match[1]) / denominator;
  }
  match = text.match(/^(-?\d+)?\s*([½¼¾⅓⅔⅛⅜⅝⅞])/);
  if (match) {
    const whole = match[1] ? Number(match[1]) : 0;
    const value = Math.abs(whole) + (UNICODE_FRACTIONS[match[2]!] ?? 0);
    return whole < 0 ? -value : value;
  }
  return Number(text);
}

/**
 * Pantry after deducting the ticked items.
 *
 * - Comparable quantities (same unit, or convertible g/kg, ml/cup…):
 *   only the recipe amount comes off, in the pantry entry's own unit.
 * - Duplicate pantry entries for one ingredient share ONE recipe
 *   amount, allocated across the ticked entries in order — ticking
 *   both "eggs 6" rows for a 2-egg recipe removes 2 eggs total, not
 *   2 from each. (Each duplicate row carries the same recipeQuantity,
 *   so the group need is that amount, not the sum over rows.)
 * - Duplicate recipe lines for one food (`recipeAmounts`, e.g. garlic
 *   2 cloves + 100 g): amounts comparable with the pantry entry's unit
 *   sum (converting g/kg, cup/ml…); incomparable amounts are ignored
 *   for that entry instead of shadowing a comparable line. Only when
 *   NO amount is comparable (2 pcs chicken vs 500 g needed) is the
 *   entry kept unchanged. Deleting the whole entry would destroy
 *   stock the recipe may barely have touched.
 * - No comparable quantity at all (pantry quantity unknown, or the
 *   recipe gives no amount): ticked means used up, entry removed —
 *   that is the explicit choice the tick represents.
 */
export function deductFromPantry(
  pantry: PantryItem[],
  deductions: Array<{
    pantryIndex: number;
    recipeQuantity?: number;
    recipeUnit?: string;
    /** All duplicate recipe lines for this food; wins over the single amount. */
    recipeAmounts?: Array<{ quantity: number; unit?: string }>;
  }>
): PantryItem[] {
  const amountsOf = (d: (typeof deductions)[number]) =>
    d.recipeAmounts && d.recipeAmounts.length > 0
      ? d.recipeAmounts
      : d.recipeQuantity !== undefined
        ? [{ quantity: d.recipeQuantity, unit: d.recipeUnit }]
        : [];
  // Remaining recipe need per (ingredient, base unit), shared across
  // duplicate entries. Identical repeated deductions for one entry
  // collapse to one.
  const seenIndex = new Set<number>();
  const unique = deductions.filter((d) => {
    if (seenIndex.has(d.pantryIndex)) return false;
    seenIndex.add(d.pantryIndex);
    return pantry[d.pantryIndex] !== undefined;
  });
  const remainingNeed = new Map<string, number>();
  for (const d of unique) {
    const item = pantry[d.pantryIndex]!;
    // Duplicate recipe lines sum per base unit; duplicate pantry rows
    // carry the same amounts, so the group need is the max over rows,
    // not the sum over rows.
    const perUnit = new Map<string, number>();
    for (const amount of amountsOf(d)) {
      const base = toBase(amount.quantity, amount.unit);
      perUnit.set(base.unit, (perUnit.get(base.unit) ?? 0) + base.quantity);
    }
    for (const [unit, quantity] of perUnit) {
      const key = `${canonicalIngredientName(item.ingredient)}::${unit}`;
      remainingNeed.set(key, Math.max(remainingNeed.get(key) ?? 0, quantity));
    }
  }

  const byIndex = new Map(unique.map((d) => [d.pantryIndex, d]));
  const next: PantryItem[] = [];
  pantry.forEach((item, idx) => {
    const d = byIndex.get(idx);
    if (!d) {
      next.push(item);
      return;
    }
    const have = parsePantryQuantity(item.quantity);
    const amounts = amountsOf(d);
    if (!Number.isFinite(have) || amounts.length === 0) {
      // No comparable quantities: ticked means used up.
      return;
    }
    const haveBase = toBase(have, item.unit);
    // Only amounts comparable with this entry's unit deduct from it;
    // an incomparable duplicate line must not shadow a comparable one.
    const comparableNeed = amounts
      .map((a) => toBase(a.quantity, a.unit))
      .filter((base) => base.unit === haveBase.unit)
      .reduce((sum, base) => sum + base.quantity, 0);
    if (comparableNeed <= 0) {
      // Incomparable units: keep the entry exactly as it was.
      next.push(item);
      return;
    }
    const key = `${canonicalIngredientName(item.ingredient)}::${haveBase.unit}`;
    const need = Math.min(remainingNeed.get(key) ?? comparableNeed, haveBase.quantity);
    remainingNeed.set(key, Math.max(0, (remainingNeed.get(key) ?? comparableNeed) - need));
    const leftBase = haveBase.quantity - need;
    if (leftBase > 1e-9) {
      // Back into the entry's own unit.
      const mul = have !== 0 ? haveBase.quantity / have : 1;
      const left = Math.round((leftBase / mul) * 10000) / 10000;
      if (left > 0) next.push({ ...item, quantity: String(left) });
    }
  });
  return next;
}
