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
  [['pint', 'pints', 'pt'], 'ml', 473.176],
  [['quart', 'quarts', 'qt'], 'ml', 946.353],
  [['gallon', 'gallons', 'gal'], 'ml', 3785.41],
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
  // Trailing unit text ("500g", "1/2 cup" handled above): the leading
  // number is the quantity, same as the grocery assessor parses it.
  const leading = text.match(/^-?\d+(?:\.\d+)?/);
  return leading ? Number(leading[0]) : NaN;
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

export type PantryIngredientStatus =
  | 'full'
  | 'partial'
  | 'missing'
  | 'expired'
  | 'name-only';

export interface PantryIngredientMatch {
  /** Recipe ingredient name, as written (first line for the group). */
  name: string;
  status: PantryIngredientStatus;
  /** Plain amount still needed, e.g. "300 g" (partial/missing with a known amount). */
  missingAmount?: string;
  /** Remainder in the recipe's own unit, for adding to a grocery list. */
  missingQuantity?: number;
  missingUnit?: string;
  /** 0..1 credit toward the match percent (partial = have / need). */
  credit: number;
  /** Comparable required/pantry/remaining split per base unit (grocery). */
  amounts?: Array<{ required: number; pantry: number; remaining: number; unit?: string }>;
  /** Some need could not be quantity-checked (unknown/incomparable). */
  unchecked?: boolean;
}

/**
 * THE pantry compatibility formula, shared by every surface (recipe
 * card, recipe detail, cookable filter, planner/grocery lines and —
 * mirrored in server/src/utils/pantryMatch.ts — database suggestions):
 * each ingredient group earns 0..1 credit (full/name-only = 1, partial
 * = have/need per comparable unit averaged with any unchecked need at
 * 1, missing/expired = 0); the percent is the mean credit × 100.
 */
export function pantryCoveragePercent(credits: readonly number[]): number {
  if (credits.length === 0) return 0;
  return Math.round((credits.reduce((a, b) => a + b, 0) / credits.length) * 100);
}

export interface PantryMatch {
  /** Ingredients fully covered (quantity-checked or name-only). */
  matched: number;
  total: number;
  /** Whole percent, with partial ingredients counting by amount. */
  percent: number;
  /** Ingredient names not in the pantry at all (incl. expired-only). */
  missing: string[];
  /** Ingredients in the pantry but not enough of them. */
  partial: PantryIngredientMatch[];
  /** Ingredients matched by name only — the amount could not be checked. */
  nameOnly: string[];
  details: PantryIngredientMatch[];
  /** True when nothing is missing or partial. Name-only counts, labeled. */
  cookable: boolean;
}

/** Grocery amount labels keep the plural spelling grocery lines used. */
const GROCERY_UNIT_LABELS: Record<string, string> = {
  '': 'pcs', clove: 'cloves', bunch: 'bunches', head: 'heads',
  stalk: 'stalks', sprig: 'sprigs', slice: 'slices', can: 'cans',
  package: 'packages', bag: 'bags', box: 'boxes', bottle: 'bottles',
  jar: 'jars', carton: 'cartons', loaf: 'loaves', fillet: 'fillets',
  stick: 'sticks', sheet: 'sheets', drop: 'drops', pinch: 'pinches',
  dash: 'dashes', scoop: 'scoops', serving: 'servings',
};

function formatAmount(quantity: number, unit?: string): string {
  const rounded = Math.round(quantity * 100) / 100;
  return [String(rounded), unit].filter(Boolean).join(' ');
}

/**
 * Quantity-aware pantry coverage for one recipe.
 *
 * - Duplicate recipe lines and duplicate pantry entries for one food are
 *   added up before comparing; compatible units convert (kg↔g, cup↔ml,
 *   tbsp↔tsp, lb↔oz, cloves↔clove…).
 * - Too little of a comparable amount is `partial`, with the remainder
 *   still needed. It never counts as cookable.
 * - An unknown pantry quantity, a recipe line with no amount, or units
 *   that cannot be compared (2 pcs chicken vs 500 g) fall back to a
 *   name-only match, labeled as such — the amount was not checked.
 * - Expired stock does not count; expired-only is reported separately.
 * Null when there is no pantry to check against or no ingredients.
 */
export function pantryMatchFor(
  recipe: { ingredients?: Array<{ name: string; quantity?: number; unit?: string }> },
  pantry: PantryItem[] | undefined | null,
  now: Date = new Date()
): PantryMatch | null {
  return createPantryMatchAssessor(pantry, now)(recipe.ingredients ?? []);
}

/**
 * Allocating version of the same formula for planner/grocery, where
 * several lines draw on one pantry: comparable stock counted toward
 * one line is deducted before the next, so the same 100 g cannot make
 * two lines (or two planned recipes) both look covered. A single
 * call with one recipe's ingredients returns exactly pantryMatchFor.
 */
export function createPantryMatchAssessor(
  pantry: PantryItem[] | undefined | null,
  now: Date = new Date()
): (
  ingredients: Array<{ name: string; quantity?: number; unit?: string }>
) => PantryMatch | null {
  if (!pantry || pantry.length === 0) return () => null;

  interface Stock {
    present: boolean;
    hasUnexpired: boolean;
    unknownQty: boolean;
    byBaseUnit: Map<string, number>;
  }
  const stock = new Map<string, Stock>();
  for (const entry of pantry) {
    const name = canonicalIngredientName(entry.ingredient);
    if (!name) continue;
    let s = stock.get(name);
    if (!s) {
      s = { present: false, hasUnexpired: false, unknownQty: false, byBaseUnit: new Map() };
      stock.set(name, s);
    }
    s.present = true;
    const expiresAt = entry.expiresAt ? new Date(entry.expiresAt) : null;
    if (expiresAt && !Number.isNaN(expiresAt.getTime()) && expiresAt.getTime() <= now.getTime()) {
      continue;
    }
    s.hasUnexpired = true;
    const qty = parsePantryQuantity(entry.quantity);
    if (!Number.isFinite(qty)) {
      s.unknownQty = true;
      continue;
    }
    const base = toBase(Math.max(qty, 0), entry.unit);
    s.byBaseUnit.set(base.unit, (s.byBaseUnit.get(base.unit) ?? 0) + base.quantity);
  }
  if (stock.size === 0) return () => null;

  return (ingredients) => {
  // Group recipe lines by food; needs add up per base unit, keeping the
  // first written unit so remainders read in the recipe's own terms.
  interface Need { baseQty: number; displayUnit?: string; displayMul: number }
  const groups = new Map<string, { name: string; needs: Map<string, Need>; hasAmountless: boolean }>();
  for (const ing of ingredients ?? []) {
    const canonical = canonicalIngredientName(ing.name ?? '');
    if (!canonical) continue;
    let group = groups.get(canonical);
    if (!group) {
      group = { name: ing.name, needs: new Map(), hasAmountless: false };
      groups.set(canonical, group);
    }
    if (ing.quantity === undefined || !Number.isFinite(ing.quantity) || ing.quantity <= 0) {
      group.hasAmountless = true;
      continue;
    }
    const base = toBase(ing.quantity, ing.unit);
    const existing = group.needs.get(base.unit);
    if (existing) existing.baseQty += base.quantity;
    else {
      group.needs.set(base.unit, {
        baseQty: base.quantity,
        displayUnit: ing.unit,
        displayMul: ing.quantity !== 0 ? base.quantity / ing.quantity : 1,
      });
    }
  }
  if (groups.size === 0) return null;

  const details: PantryIngredientMatch[] = [];
  for (const [canonical, group] of groups) {
    const s = stock.get(canonical);
    if (!s?.present) {
      details.push({ name: group.name, status: 'missing', credit: 0, ...firstNeed(group.needs) });
      continue;
    }
    if (!s.hasUnexpired) {
      details.push({ name: group.name, status: 'expired', credit: 0, ...firstNeed(group.needs) });
      continue;
    }
    if (group.needs.size === 0) {
      // Recipe gives no amount: name matched, amount not checked. A
      // pantry quantity of exactly zero is not coverage, though.
      const anyPositive = s.unknownQty || [...s.byBaseUnit.values()].some((v) => v > 0);
      details.push(
        anyPositive
          ? { name: group.name, status: 'name-only', credit: 1, unchecked: true }
          : { name: group.name, status: 'missing', credit: 0 }
      );
      continue;
    }
    if (s.unknownQty) {
      // Unknown pantry quantity: the name matched but the amount could
      // not be checked (it may cover the need). No allocation — the
      // stock amount is unknown.
      details.push({ name: group.name, status: 'name-only', credit: 1, unchecked: true });
      continue;
    }
    // Compare each needed unit against comparable stock, allocating
    // the counted share so later lines cannot reuse it.
    let creditSum = 0;
    let creditUnits = 0;
    const shortfalls: Array<{ need: Need; shortBase: number }> = [];
    const amounts: NonNullable<PantryIngredientMatch['amounts']> = [];
    let incomparable = false;
    for (const [unit, need] of group.needs) {
      const have = s.byBaseUnit.get(unit);
      if (have === undefined) {
        // Unchecked need: full name-only credit for this unit, averaged
        // with any comparable partial credit — never inflating a
        // known shortfall back to 100%.
        incomparable = true;
        creditSum += 1;
        creditUnits += 1;
        continue;
      }
      const counted = Math.min(have, need.baseQty);
      s.byBaseUnit.set(unit, have - counted);
      creditSum += counted / need.baseQty;
      creditUnits += 1;
      amounts.push({
        required: need.baseQty,
        pantry: counted,
        remaining: need.baseQty - counted > 1e-9 ? need.baseQty - counted : 0,
        unit: GROCERY_UNIT_LABELS[unit] ?? unit,
      });
      if (have + 1e-9 < need.baseQty) shortfalls.push({ need, shortBase: need.baseQty - have });
    }
    if (group.hasAmountless) {
      creditSum += 1;
      creditUnits += 1;
    }
    const credit = creditUnits > 0 ? creditSum / creditUnits : 0;
    const unchecked = incomparable || group.hasAmountless;
    if (shortfalls.length === 0) {
      details.push({
        name: group.name,
        status: unchecked ? 'name-only' : 'full',
        credit: 1,
        ...(amounts.length > 0 ? { amounts } : {}),
        ...(unchecked ? { unchecked: true } : {}),
      });
    } else {
      const first = shortfalls[0]!;
      const missingQuantity = Math.round((first.shortBase / first.need.displayMul) * 100) / 100;
      details.push({
        name: group.name,
        status: credit > 0 ? 'partial' : 'missing',
        credit,
        missingAmount: shortfalls
          .map((sf) => formatAmount(sf.shortBase / sf.need.displayMul, sf.need.displayUnit))
          .join(' + '),
        missingQuantity,
        missingUnit: first.need.displayUnit,
        ...(amounts.length > 0 ? { amounts } : {}),
        ...(unchecked ? { unchecked: true } : {}),
      });
    }
  }

  const total = details.length;
  const matched = details.filter((d) => d.status === 'full' || d.status === 'name-only').length;
  return {
    matched,
    total,
    percent: pantryCoveragePercent(details.map((d) => d.credit)),
    missing: details.filter((d) => d.status === 'missing' || d.status === 'expired').map((d) => d.name),
    partial: details.filter((d) => d.status === 'partial'),
    nameOnly: details.filter((d) => d.status === 'name-only').map((d) => d.name),
    details,
    cookable: details.every((d) => d.status === 'full' || d.status === 'name-only'),
  };
  };
}

function firstNeed(
  needs: Map<string, { baseQty: number; displayUnit?: string; displayMul: number }>
): Pick<PantryIngredientMatch, 'missingAmount' | 'missingQuantity' | 'missingUnit'> {
  const first = [...needs.values()][0];
  if (!first) return {};
  const missingQuantity = Math.round((first.baseQty / first.displayMul) * 100) / 100;
  return {
    missingAmount: [...needs.values()]
      .map((n) => formatAmount(n.baseQty / n.displayMul, n.displayUnit))
      .join(' + '),
    missingQuantity,
    missingUnit: first.displayUnit,
  };
}
