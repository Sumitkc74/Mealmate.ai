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

/**
 * Amount label for one grocery line. When the same food was merged from
 * incompatible units (garlic 4 cloves + 1 tsp → 5 ml), every per-unit
 * total from the source contributions is shown, e.g. "5 ml + 4 cloves",
 * instead of only the primary quantity stored on the item.
 */
export type GroceryPortionView = 'total' | 'one';

export function groceryAmountLabel(
  item: GroceryItem,
  view: GroceryPortionView = 'total'
): string {
  if (item.portionAmounts && item.portionAmounts.length > 0) {
    const portions = view === 'one' ? 1 : (item.portions ?? 1);
    return [...item.portionAmounts]
      .sort((a, b) => b.quantity - a.quantity)
      .map((a) =>
        a.unit ? `${formatQty(a.quantity * portions)} ${a.unit}` : formatQty(a.quantity * portions)
      )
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
      .map(([unit, qty]) =>
        unit ? `${formatQty(qty / divisor)} ${unit}` : formatQty(qty / divisor)
      )
      .join(' + ');
  }
  if (typeof item.quantity === 'number') {
    const qty = item.quantity / divisor;
    return item.unit ? `${formatQty(qty)} ${item.unit}` : formatQty(qty);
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
