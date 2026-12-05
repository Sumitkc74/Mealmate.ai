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

/** Units that mean the same countable thing for quantity deduction. */
export function normalizeUnit(unit?: string): string {
  const u = (unit ?? '').toLowerCase().trim();
  if (['', 'pcs', 'pc', 'piece', 'pieces', 'count', 'whole'].includes(u)) return '';
  return u.replace(/s$/, '');
}

/**
 * Pantry after deducting the ticked items. Quantity-aware when both
 * sides have a number in the same unit: only the recipe amount comes
 * off (the item stays if some is left). Otherwise the ticked item is
 * removed whole, as before.
 */
export function deductFromPantry(
  pantry: PantryItem[],
  deductions: Array<{ pantryIndex: number; recipeQuantity?: number; recipeUnit?: string }>
): PantryItem[] {
  const byIndex = new Map(deductions.map((d) => [d.pantryIndex, d]));
  const next: PantryItem[] = [];
  pantry.forEach((item, idx) => {
    const d = byIndex.get(idx);
    if (!d) {
      next.push(item);
      return;
    }
    const have = item.quantity !== undefined ? Number(item.quantity) : NaN;
    if (
      Number.isFinite(have) &&
      d.recipeQuantity !== undefined &&
      normalizeUnit(item.unit) === normalizeUnit(d.recipeUnit)
    ) {
      const left = Math.round((have - d.recipeQuantity) * 100) / 100;
      if (left > 0) next.push({ ...item, quantity: String(left) });
      return;
    }
    // No comparable quantities: ticked means used up.
  });
  return next;
}

