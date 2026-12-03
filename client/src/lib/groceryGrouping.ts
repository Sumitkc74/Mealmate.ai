import type { GroceryItem } from '@/types';

export const ADDED_BY_YOU_GROUP = 'Added by you';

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
