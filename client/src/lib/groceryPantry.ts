import type { GroceryItem, PantryItem } from '@/types';
import {
  canonicalIngredientName,
  canonicalUnit,
  itemNeededAmounts,
  normalizeUnit,
  parsePantryQuantity,
} from '@/lib/guestPlan';

/**
 * Required vs pantry vs still-to-buy for one compatible (same normalised
 * unit) amount. `pantry` is the stock allocated to this line, capped at
 * `required`; `remaining` is what still needs buying. Mirrors the server
 * assessor in server/src/utils/groceryAggregator.ts — keep the rules in
 * sync: only known, unexpired, comparable quantities produce a split;
 * unknown, expired-only, or incomparable stock yields no amounts rather
 * than a guessed split, and `inPantry` keeps its existing meaning.
 */
export interface PantryAmount {
  required: number;
  pantry: number;
  remaining: number;
  unit?: string;
}

export type AssessedGroceryItem = GroceryItem & {
  pantryAmounts?: PantryAmount[];
};

/**
 * Re-assess every line against the CURRENT pantry, attaching the
 * required/pantry/remaining split where units are compatible. Stock is
 * allocated in list order, including partial stock, so the same pantry
 * amount cannot cover two lines.
 */
export function assessItemsPantryWithAmounts(
  items: readonly GroceryItem[],
  pantry: PantryItem[] | undefined,
  now: Date = new Date()
): AssessedGroceryItem[] {
  interface Stock {
    hasMatch: boolean;
    hasUnexpired: boolean;
    unknownQty: boolean;
    byUnit: Map<string, number>;
  }
  const stock = new Map<string, Stock>();
  for (const entry of pantry ?? []) {
    const name = canonicalIngredientName(entry.ingredient);
    if (!name) continue;
    let s = stock.get(name);
    if (!s) {
      s = { hasMatch: false, hasUnexpired: false, unknownQty: false, byUnit: new Map() };
      stock.set(name, s);
    }
    s.hasMatch = true;
    const expiresAt = entry.expiresAt ? new Date(entry.expiresAt) : null;
    if (expiresAt && !Number.isNaN(expiresAt.getTime()) && expiresAt.getTime() <= now.getTime()) {
      continue; // expired stock never counts toward coverage
    }
    s.hasUnexpired = true;
    const qty = parsePantryQuantity(entry.quantity);
    if (qty === null) {
      s.unknownQty = true;
      continue;
    }
    const normalized = normalizeUnit(Math.max(qty, 0.000001), entry.unit);
    const unitKey = normalized?.unit ?? canonicalUnit(entry.unit);
    const amount = qty <= 0 ? 0 : (normalized?.quantity ?? qty);
    s.byUnit.set(unitKey, (s.byUnit.get(unitKey) ?? 0) + amount);
  }

  return items.map((item) => {
    const s = stock.get(canonicalIngredientName(item.ingredient));
    if (!s || !s.hasMatch) {
      return { ...item, inPantry: false, pantryStatus: undefined, pantryAmounts: undefined };
    }
    if (!s.hasUnexpired) {
      return {
        ...item,
        inPantry: false,
        pantryStatus: 'expired' as const,
        pantryAmounts: undefined,
      };
    }
    if (s.unknownQty) {
      return { ...item, inPantry: true, pantryStatus: undefined, pantryAmounts: undefined };
    }
    const needByUnit = new Map<string, number>();
    for (const amount of itemNeededAmounts(item)) {
      const normalized = normalizeUnit(amount.quantity, amount.unit);
      if (!normalized) continue;
      needByUnit.set(normalized.unit, (needByUnit.get(normalized.unit) ?? 0) + normalized.quantity);
    }
    if (needByUnit.size === 0) {
      const anyPositive = [...s.byUnit.values()].some((v) => v > 0);
      return anyPositive
        ? { ...item, inPantry: true, pantryStatus: undefined, pantryAmounts: undefined }
        : {
            ...item,
            inPantry: false,
            pantryStatus: 'insufficient' as const,
            pantryAmounts: undefined,
          };
    }
    const presentUnits = [...needByUnit.keys()].filter((unit) => s.byUnit.has(unit));
    if (presentUnits.length === 0) {
      // Incomparable stock cannot prove insufficiency.
      return { ...item, inPantry: true, pantryStatus: undefined, pantryAmounts: undefined };
    }
    const pantryAmounts: PantryAmount[] = presentUnits.map((unit) => {
      const required = needByUnit.get(unit) ?? 0;
      const pantryQty = Math.min(s.byUnit.get(unit) ?? 0, required);
      return {
        required,
        pantry: pantryQty,
        remaining: required - pantryQty > 1e-9 ? required - pantryQty : 0,
        unit: unit || undefined,
      };
    });
    for (const amount of pantryAmounts) {
      const unit = amount.unit ?? '';
      s.byUnit.set(unit, (s.byUnit.get(unit) ?? 0) - amount.pantry);
    }
    const insufficient = pantryAmounts.some((a) => a.remaining > 1e-9);
    return insufficient
      ? { ...item, inPantry: false, pantryStatus: 'insufficient' as const, pantryAmounts }
      : { ...item, inPantry: true, pantryStatus: undefined, pantryAmounts };
  });
}
