import type { GroceryCategory, GroceryItem } from '@/types';
import { canonicalIngredientName } from '@/lib/ingredientMatch';

/**
 * Reusable grocery template, kept in this browser only (localStorage,
 * scoped per account like the planner week template). Saving captures
 * a list's lines (name, quantity, unit, section); applying adds only
 * the lines the target list does not already have — same canonical
 * name counts as present, so applying twice never duplicates.
 */

export interface GroceryTemplateItem {
  ingredient: string;
  quantity?: number;
  unit?: string;
  category: GroceryCategory;
}

export interface GroceryTemplate {
  savedAt: string;
  items: GroceryTemplateItem[];
}

const KEY_PREFIX = 'mealmate.groceryTemplate.';

export function groceryTemplateKey(scope: string | null | undefined): string {
  return `${KEY_PREFIX}${scope ?? 'guest'}`;
}

const CATEGORIES = new Set<string>([
  'produce', 'dairy', 'meat', 'seafood', 'bakery', 'pantry',
  'frozen', 'beverages', 'snacks', 'spices', 'other',
]);

/** Template from a list's current lines; duplicate names collapse. */
export function buildGroceryTemplate(
  items: readonly GroceryItem[],
  savedAt: string = new Date().toISOString()
): GroceryTemplate {
  const seen = new Set<string>();
  const out: GroceryTemplateItem[] = [];
  for (const item of items) {
    const ingredient = item.ingredient.trim().toLowerCase();
    const key = canonicalIngredientName(ingredient) || ingredient;
    if (!ingredient || seen.has(key)) continue;
    seen.add(key);
    out.push({
      ingredient,
      ...(typeof item.quantity === 'number' && item.quantity > 0
        ? { quantity: item.quantity }
        : {}),
      ...(item.unit ? { unit: item.unit } : {}),
      category: CATEGORIES.has(item.category) ? item.category : 'other',
    });
  }
  return { savedAt, items: out };
}

/** Template lines not already on the target list (canonical name). */
export function missingTemplateItems(
  template: GroceryTemplate,
  existing: readonly GroceryItem[]
): GroceryTemplateItem[] {
  const present = new Set(
    existing.map((i) => canonicalIngredientName(i.ingredient) || i.ingredient.toLowerCase())
  );
  return template.items.filter(
    (i) => !present.has(canonicalIngredientName(i.ingredient) || i.ingredient)
  );
}

function isValidTemplate(value: unknown): value is GroceryTemplate {
  if (!value || typeof value !== 'object') return false;
  const t = value as { savedAt?: unknown; items?: unknown };
  if (typeof t.savedAt !== 'string' || !Array.isArray(t.items)) return false;
  return t.items.every((i) => {
    if (!i || typeof i !== 'object') return false;
    const item = i as Record<string, unknown>;
    return (
      typeof item.ingredient === 'string' &&
      item.ingredient.trim() !== '' &&
      (item.quantity === undefined ||
        (typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity > 0)) &&
      (item.unit === undefined || typeof item.unit === 'string') &&
      typeof item.category === 'string' &&
      CATEGORIES.has(item.category)
    );
  });
}

export function loadGroceryTemplate(
  scope: string | null | undefined
): GroceryTemplate | null {
  try {
    const raw = localStorage.getItem(groceryTemplateKey(scope));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidTemplate(parsed) && parsed.items.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

/** False when storage is unavailable/full, so the UI can say so. */
export function saveGroceryTemplate(
  scope: string | null | undefined,
  template: GroceryTemplate
): boolean {
  try {
    localStorage.setItem(groceryTemplateKey(scope), JSON.stringify(template));
    return true;
  } catch {
    return false;
  }
}
