import type { PantryItem } from '@/types';
import { categorizeIngredient } from '@/lib/guestPlan';

/**
 * Pantry add helpers: known ingredient names for autocomplete, expiry
 * highlighting (expired / within 7 days), and duplicate detection with
 * quantity merging on add.
 */

/** Fallback names when the recipe library has not loaded (or is empty). */
export const COMMON_INGREDIENT_NAMES = [
  'olive oil', 'garlic', 'onion', 'eggs', 'butter', 'salt', 'black pepper',
  'pasta', 'rice', 'soy sauce', 'milk', 'flour', 'sugar', 'tomato', 'potato',
  'carrot', 'chicken breast', 'ground beef', 'cheese', 'yogurt', 'lemon',
  'lime', 'ginger', 'chili', 'bell pepper', 'cucumber', 'spinach', 'lettuce',
  'mushroom', 'broccoli', 'cauliflower', 'zucchini', 'eggplant', 'avocado',
  'apple', 'banana', 'orange', 'bread', 'tortilla', 'beans', 'lentils',
  'chickpeas', 'tofu', 'salmon', 'shrimp', 'bacon', 'ham', 'cream',
  'coconut milk', 'tomato sauce', 'vinegar', 'honey', 'oats', 'quinoa',
  'couscous', 'noodles', 'peanut butter', 'almonds', 'walnuts', 'basil',
  'cilantro', 'parsley', 'cumin', 'paprika', 'turmeric', 'cinnamon',
];

/**
 * Autocomplete names: ingredients already in the pantry, names from the
 * recipe library, and the common fallback list — deduped, lowercased,
 * sorted.
 */
export function knownIngredientNames(
  items: PantryItem[],
  recipeIngredientNames: string[] = []
): string[] {
  const names = new Set<string>();
  for (const name of [
    ...items.map((i) => i.ingredient),
    ...recipeIngredientNames,
    ...COMMON_INGREDIENT_NAMES,
  ]) {
    const clean = name.trim().toLowerCase();
    if (clean) names.add(clean);
  }
  return [...names].sort();
}

export type ExpiryStatus = 'expired' | 'expiring' | 'fresh' | 'stable';

/** Expired, expiring within 7 days, fresh, or no expiry date. */
export function expiryStatus(
  expiresAt?: string,
  now: number = Date.now()
): { status: ExpiryStatus; label: string; daysLeft: number | null } {
  if (!expiresAt) return { status: 'stable', label: 'Stable', daysLeft: null };
  const diffMs = new Date(expiresAt).getTime() - now;
  if (Number.isNaN(diffMs)) return { status: 'stable', label: 'Stable', daysLeft: null };
  const daysLeft = Math.ceil(diffMs / 86_400_000);
  if (diffMs <= 0) return { status: 'expired', label: 'Expired', daysLeft: Math.min(daysLeft, 0) };
  if (daysLeft <= 1) return { status: 'expiring', label: 'Expires today', daysLeft };
  if (daysLeft <= 7) return { status: 'expiring', label: `${daysLeft}d left`, daysLeft };
  return { status: 'fresh', label: `${daysLeft}d left`, daysLeft };
}

function numericQuantity(quantity?: string): number | null {
  if (quantity === undefined) return null;
  const clean = quantity.trim();
  if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  return Number(clean);
}

function formatQuantity(value: number): string {
  return String(Math.round(value * 100) / 100);
}

const sameUnit = (a?: string, b?: string) =>
  (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/** Existing item with the same name and unit, if any. */
export function findPantryDuplicate(
  items: PantryItem[],
  candidate: Pick<PantryItem, 'ingredient' | 'unit'>
): PantryItem | undefined {
  const name = candidate.ingredient.trim().toLowerCase();
  return items.find(
    (i) => i.ingredient.trim().toLowerCase() === name && sameUnit(i.unit, candidate.unit)
  );
}

/**
 * Add an item, merging into an existing same-name, same-unit item when
 * both quantities are plain numbers (the later expiry wins, so the
 * merged stock is not flagged sooner than the fresh part). Otherwise
 * the item is appended as its own entry.
 */
export function mergePantryItem(
  items: PantryItem[],
  candidate: PantryItem
): { items: PantryItem[]; merged: boolean } {
  const duplicate = findPantryDuplicate(items, candidate);
  const existingQty = numericQuantity(duplicate?.quantity);
  const addedQty = numericQuantity(candidate.quantity);
  if (!duplicate || existingQty === null || addedQty === null) {
    return { items: [...items, candidate], merged: false };
  }
  const laterExpiry =
    duplicate.expiresAt && candidate.expiresAt
      ? duplicate.expiresAt > candidate.expiresAt
        ? duplicate.expiresAt
        : candidate.expiresAt
      : (candidate.expiresAt ?? duplicate.expiresAt);
  return {
    merged: true,
    items: items.map((i) =>
      i === duplicate
        ? {
            ...i,
            quantity: formatQuantity(existingQty + addedQty),
            expiresAt: laterExpiry,
          }
        : i
    ),
  };
}

/**
 * Category suggested from an ingredient name, in the pantry form's own
 * category set (spices, snacks, and beverages fold into pantry; eggs
 * count as dairy). Returns null when the name is not recognised, so
 * callers keep whatever category is already chosen instead of guessing.
 */
export function suggestPantryCategory(name: string): string | null {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return null;
  if (/\beggs?\b/.test(normalized)) return 'dairy';
  const cat = categorizeIngredient(normalized);
  if (cat === 'spices' || cat === 'snacks' || cat === 'beverages') return 'pantry';
  return cat === 'other' ? null : cat;
}
