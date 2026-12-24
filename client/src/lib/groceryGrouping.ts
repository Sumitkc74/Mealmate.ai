import type { GroceryItem } from '@/types';

export const ADDED_BY_YOU_GROUP = 'Added by you';

/** Ingredient names (lowercase) that appear on more than one line. */
export function duplicateIngredientNames(items: GroceryItem[]): Set<string> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = item.ingredient.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([name]) => name));
}

/**
 * Display name for a line: when the same ingredient appears for multiple
 * recipes, the recipe is shown in brackets — "chicken (Thukpa)" vs
 * "chicken (Momo)" — in every grouping mode. Manual items and unique
 * ingredients show the plain name.
 */
export function groceryDisplayName(item: GroceryItem, duplicates: Set<string>): string {
  const title = item.sources?.[0]?.title?.trim();
  if (title && duplicates.has(item.ingredient.toLowerCase())) {
    return `${item.ingredient} (${title})`;
  }
  return item.ingredient;
}

function formatQty(quantity: number): string {
  return String(Math.round(quantity * 10) / 10);
}

const ML_UNITS = new Set(['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres']);
const G_UNITS = new Set(['g', 'gram', 'grams', 'gm', 'gms']);

/**
 * Ingredients normally measured by the spoon. Their stored ml amounts
 * (recipes' tbsp/tsp converted by the aggregator, then scaled by
 * portions) read as tbsp/tsp even when the scaling left a non-clean
 * amount — 22.5 ml of sugar is 1.5 tbsp, 3.75 ml of sesame seeds is
 * 0.75 tsp — instead of a bare ml figure nobody measures sugar in.
 */
const SPOONABLE =
  /\b(sugar|sesame|salt|paprika|cumin|coriander|turmeric|cinnamon|nutmeg|cardamom|cayenne|chilli|chili|oregano|thyme|rosemary|spice|seasoning|masala|curry powder|baking powder|baking soda|yeast|cocoa|cornflour|cornstarch|flour|chia|flax|poppy|mustard|honey|syrup|vanilla|seeds?|powder)\b/i;

/**
 * True for ingredients normally measured by spoon or cup, never in ml:
 * sugar, sesame seeds, spices, flour… Shared by the grocery list and
 * the recipe page so both read the same way.
 */
export function isSpoonableIngredient(ingredient?: string): boolean {
  return Boolean(ingredient && SPOONABLE.test(ingredient));
}

/** True when `quantity` is an exact multiple of `step` (float-safe). */
function isCleanMultiple(quantity: number, step: number): boolean {
  const ratio = quantity / step;
  return Math.abs(ratio - Math.round(ratio)) < 1e-9;
}

/** Spoon amount rounded to the nearest quarter, "~" when that rounds. */
function formatSpoon(ml: number): string {
  // Teaspoons while small, or when tablespoons would not be a clean
  // quarter (20 ml = 4 tsp reads better than 1.25 tbsp); tablespoons
  // otherwise (30 ml = 2 tbsp, not 6 tsp).
  const tbspExact = ml / 15;
  const useTsp =
    ml < 15 ||
      (ml <= 30 && Math.abs(tbspExact * 4 - Math.round(tbspExact * 4)) > 1e-9);
  const exact = useTsp ? ml / 5 : ml / 15;
  const rounded = Math.round(exact * 4) / 4;
  const amount = String(Math.round(rounded * 100) / 100);
  const approx = Math.abs(rounded - exact) > 1e-9 ? '~' : '';
  return `${approx}${amount} ${useTsp ? 'tsp' : 'tbsp'}`;
}

/**
 * Display-only friendly units: stored amounts stay in ml/g, but a
 * clean 5 ml reads as 1 tsp, 15 ml as 1 tbsp, 480 ml as 2 cups,
 * 1000 ml as 1 L, and 1500 g as 1.5 kg. Spoon-measured ingredients
 * (sugar, sesame seeds, spices…) always read as tbsp/tsp below cup
 * size, rounded to the nearest quarter spoon with a "~" when rounded;
 * other amounts that do not convert cleanly (7 ml of oil, 200 ml of
 * milk, 1234 g) keep their stored unit.
 */
function formatAmount(
  quantity: number,
  unit: string | undefined,
  ingredient?: string
): string {
  const u = (unit ?? '').trim().toLowerCase();
  if (ML_UNITS.has(u) && quantity > 0) {
    if (quantity >= 1000) {
      const liters = quantity / 1000;
      if (Math.abs(liters * 100 - Math.round(liters * 100)) < 1e-9) {
        return `${String(Math.round(liters * 100) / 100)} L`;
      }
    } else if (quantity >= 120 && isCleanMultiple(quantity, 60)) {
      // Quarter-cup steps from half a cup up (120 ml = 0.5 cup).
      const cups = quantity / 240;
      return `${String(Math.round(cups * 100) / 100)} cup${cups === 1 ? '' : 's'}`;
    } else if (isCleanMultiple(quantity, 15)) {
      return `${formatQty(quantity / 15)} tbsp`;
    } else if (quantity < 120 && ingredient && SPOONABLE.test(ingredient)) {
      return formatSpoon(quantity);
    } else if (quantity <= 30 && isCleanMultiple(quantity, 2.5)) {
      // Exact half-teaspoon steps for anything else (7.5 ml = 1.5 tsp,
      // 20 ml = 4 tsp); larger non-clean amounts stay in ml.
      return formatSpoon(quantity);
    } else if (quantity < 120 && isCleanMultiple(quantity, 7.5)) {
      // Exact half-tablespoon steps (37.5 ml = 2.5 tbsp).
      return formatSpoon(quantity);
    }
    return `${formatQty(quantity)} ml`;
  }
  if (G_UNITS.has(u) && quantity >= 1000) {
    const kg = quantity / 1000;
    if (Math.abs(kg * 100 - Math.round(kg * 100)) < 1e-9) {
      return `${String(Math.round(kg * 100) / 100)} kg`;
    }
    return `${formatQty(quantity)} g`;
  }
  return unit ? `${formatQty(quantity)} ${unit}` : formatQty(quantity);
}

/**
 * Amount label for one grocery line. When the same food was merged from
 * incompatible units (garlic 4 cloves + 1 tsp → 5 ml), every per-unit
 * total from the source contributions is shown, e.g. "1 tsp + 4 cloves",
 * instead of only the primary quantity stored on the item.
 */
export type GroceryPortionView = 'total' | 'one';

/** Friendly display for one amount, e.g. 1500 g -> "1.5 kg". */
export function formatGroceryAmount(
  quantity: number,
  unit: string | undefined,
  ingredient?: string
): string {
  return formatAmount(quantity, unit, ingredient);
}

export interface PantryAmountLike {
  required: number;
  pantry: number;
  remaining: number;
  unit?: string;
}

/**
 * Partial-pantry line, e.g. "Need 500 g · In pantry 200 g · Buy 300 g".
 * Empty when there is no split to show: fully covered, or no pantry
 * stock at all (the badge already says that much).
 */
export function pantryAmountLabel(
  amounts: readonly PantryAmountLike[] | undefined,
  ingredient?: string
): string {
  if (!amounts || amounts.length === 0) return '';
  if (!amounts.some((a) => a.pantry > 0) || !amounts.some((a) => a.remaining > 0)) return '';
  const join = (parts: string[]) => parts.join(' + ');
  const need = join(amounts.map((a) => formatAmount(a.required, a.unit, ingredient)));
  const inPantry = join(
    amounts.filter((a) => a.pantry > 0).map((a) => formatAmount(a.pantry, a.unit, ingredient))
  );
  const buy = join(
    amounts.filter((a) => a.remaining > 0).map((a) => formatAmount(a.remaining, a.unit, ingredient))
  );
  return `Need ${need} · In pantry ${inPantry} · Buy ${buy}`;
}

export function groceryAmountLabel(
  item: GroceryItem,
  view: GroceryPortionView = 'total'
): string {
  if (item.portionAmounts && item.portionAmounts.length > 0) {
    const portions = view === 'one' ? 1 : (item.portions ?? 1);
    return [...item.portionAmounts]
      .sort((a, b) => b.quantity - a.quantity)
      .map((a) => formatAmount(a.quantity * portions, a.unit, item.ingredient))
      .join(' + ');
  }
  const byUnit = new Map<string, number>();
  for (const s of item.sources ?? []) {
    if (typeof s.quantity !== 'number') continue;
    const unit = s.unit ?? '';
    byUnit.set(unit, (byUnit.get(unit) ?? 0) + s.quantity);
  }
  const divisor = view === 'one' ? (item.portions ?? 1) : 1;
  if (byUnit.size > 1) {
    return [...byUnit.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([unit, qty]) => formatAmount(qty / divisor, unit || undefined, item.ingredient))
      .join(' + ');
  }
  if (typeof item.quantity === 'number') {
    return formatAmount(item.quantity / divisor, item.unit, item.ingredient);
  }
  return '';
}

/**
 * Group items under the first recipe they came from (other recipes stay
 * visible as chips on the row, so an item is never duplicated or
 * double-counted). Items with no source — added manually, or guest items
 * without sources — fall under "Added by you", always last.
 */
export function groupGroceryItemsByRecipe(
  items: GroceryItem[]
): Array<{ title: string; items: GroceryItem[] }> {
  const map = new Map<string, GroceryItem[]>();
  for (const item of items) {
    const title = item.sources?.[0]?.title?.trim() || ADDED_BY_YOU_GROUP;
    const existing = map.get(title) ?? [];
    existing.push(item);
    map.set(title, existing);
  }
  return [...map.entries()]
    .sort(([a], [b]) => {
      if (a === ADDED_BY_YOU_GROUP) return 1;
      if (b === ADDED_BY_YOU_GROUP) return -1;
      return a.localeCompare(b, undefined, { sensitivity: 'base' });
    })
    .map(([title, groupItems]) => ({ title, items: groupItems }));
}
