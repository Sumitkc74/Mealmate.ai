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

/**
 * Ingredient names safe to feed recommendations: expired stock is
 * excluded (a fresh row of the same ingredient still counts once).
 * Mirror of the server's freshPantryNames.
 */
export function freshPantryNames(items: PantryItem[], now: number = Date.now()): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (expiryStatus(item.expiresAt, now).status === 'expired') continue;
    const name = item.ingredient.trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    names.push(name);
  }
  return names;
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

export interface PantryDuplicateGroup {
  /** Normalised ingredient name shared by the group. */
  ingredient: string;
  items: PantryItem[];
  /** True when every entry shares one unit and a numeric quantity, so
   *  the group can be merged into a single row in one tap. */
  mergeable: boolean;
}

/**
 * Groups of existing pantry rows with the same ingredient name (case
 * ignored) — duplicates that slipped in via imports or edits, which
 * the add-form warning cannot prevent after the fact.
 */
export function findPantryDuplicateGroups(items: PantryItem[]): PantryDuplicateGroup[] {
  const byName = new Map<string, PantryItem[]>();
  for (const item of items) {
    const name = item.ingredient.trim().toLowerCase();
    if (!name) continue;
    byName.set(name, [...(byName.get(name) ?? []), item]);
  }
  return [...byName.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([ingredient, group]) => ({
      ingredient,
      items: group,
      mergeable:
        group.every((i) => sameUnit(i.unit, group[0]!.unit)) &&
        group.every((i) => numericQuantity(i.quantity) !== null),
    }))
    .sort((a, b) => a.ingredient.localeCompare(b.ingredient));
}

/**
 * Merge every mergeable duplicate group into one row (quantities added,
 * latest expiry kept). Groups with mixed units or non-numeric
 * quantities are left untouched — guessing a conversion would corrupt
 * the stock. Used by the duplicate banner and after bulk imports.
 */
export function mergeAllPantryDuplicates(items: PantryItem[]): {
  items: PantryItem[];
  mergedGroups: number;
} {
  let next = items;
  let mergedGroups = 0;
  for (const group of findPantryDuplicateGroups(items)) {
    if (!group.mergeable) continue;
    const [first, ...rest] = group.items;
    let merged = first!;
    for (const extra of rest) {
      merged = mergePantryItem([merged], extra).items[0]!;
    }
    let placed = false;
    next = next.flatMap((item) => {
      if (!group.items.includes(item)) return [item];
      if (placed) return [];
      placed = true;
      return [merged];
    });
    mergedGroups += 1;
  }
  return { items: next, mergedGroups };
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

/** Shelf-life estimate (days) per pantry category, for imported items. */
const IMPORT_SHELF_LIFE_DAYS: Record<string, number> = {
  produce: 5,
  dairy: 7,
  meat: 3,
  seafood: 2,
  bakery: 5,
  pantry: 90,
  frozen: 180,
  other: 14,
};

/**
 * Pantry item built from an imported name (smart paste, fridge photo,
 * manual list): category suggested from the name and an expiry from
 * that category's shelf life, same as the add form and bulk paste.
 * Imported items used to land with no category at all ("Other").
 */
export function importedPantryItem(
  name: string,
  quantity?: string,
  unit?: string
): PantryItem {
  const ingredient = name.trim().toLowerCase();
  const category = suggestPantryCategory(ingredient) ?? 'other';
  const days = IMPORT_SHELF_LIFE_DAYS[category] ?? 14;
  return {
    ingredient,
    quantity: quantity?.trim() || undefined,
    unit: unit?.trim().toLowerCase() || undefined,
    category,
    addedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
  };
}

export interface PantryEditDraft {
  ingredient: string;
  quantity: string;
  unit: string;
  category: string;
  /** Date input value (yyyy-mm-dd), '' for no expiry. */
  expiryDate: string;
}

const EDITABLE_CATEGORIES = new Set([
  'produce', 'dairy', 'meat', 'seafood', 'bakery', 'pantry', 'frozen', 'other',
]);

/**
 * Plain-English validation for the pantry edit form. Returns the first
 * problem, or null when the draft can be saved.
 */
export function validatePantryEdit(draft: PantryEditDraft): string | null {
  if (!draft.ingredient.trim()) return 'Please enter an ingredient name.';
  const quantity = draft.quantity.trim();
  if (quantity) {
    const numeric = /^(\d+(\.\d+)?|\d+\s*\/\s*\d+|\d+\s+\d+\s*\/\s*\d+)$/.test(quantity);
    if (!numeric) {
      return 'Quantity must be a number, like 2, 0.5, or 1/2. Leave it blank if you are not sure.';
    }
    const value = quantity.includes('/')
      ? quantity
          .split(/\s+/)
          .reduce((sum, part) => {
            const [a, b] = part.split('/').map(Number);
            return sum + (b === undefined ? a! : a! / b);
          }, 0)
      : Number(quantity);
    if (!(value > 0)) return 'Quantity must be above zero.';
  }
  if (!EDITABLE_CATEGORIES.has(draft.category)) return 'Please choose a category.';
  if (draft.expiryDate && Number.isNaN(Date.parse(draft.expiryDate))) {
    return 'That expiry date does not look right. Pick a date or leave it blank.';
  }
  return null;
}

/** Edited item from a validated draft, keeping the original added date. */
export function applyPantryEdit(original: PantryItem, draft: PantryEditDraft): PantryItem {
  return {
    ...original,
    ingredient: draft.ingredient.trim().toLowerCase(),
    quantity: draft.quantity.trim() || undefined,
    unit: draft.unit.trim().toLowerCase() || undefined,
    category: draft.category,
    expiresAt: draft.expiryDate
      ? new Date(`${draft.expiryDate}T23:59:59`).toISOString()
      : undefined,
  };
}
