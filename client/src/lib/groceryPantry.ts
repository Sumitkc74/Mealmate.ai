import type { GroceryItem, PantryItem } from '@/types';
import { itemNeededAmounts } from '@/lib/guestPlan';
import { createPantryMatchAssessor } from '@/lib/ingredientMatch';

/**
 * Required vs pantry vs still-to-buy for one compatible (same normalised
 * unit) amount. `pantry` is the stock allocated to this line, capped at
 * `required`; `remaining` is what still needs buying.
 */
export interface PantryAmount {
  required: number;
  pantry: number;
  remaining: number;
  unit?: string;
}

export type AssessedGroceryItem = GroceryItem & {
  pantryAmounts?: PantryAmount[];
  /** Same shared pantry formula as the recipe card/detail: 0..100. */
  pantryPercent?: number;
  /** 0..1 partial credit behind pantryPercent. */
  pantryCredit?: number;
};

/**
 * Re-assess every line against the CURRENT pantry. This delegates to
 * the one shared pantry formula (`createPantryMatchAssessor` in
 * lib/ingredientMatch — the same code behind the recipe card, recipe
 * detail and cookable filter), allocating stock in list order so the
 * same amount cannot cover two lines. `inPantry` is that formula's
 * cookable verdict for the line; partial lines carry the same partial
 * credit the card would show. Only known, unexpired, comparable
 * quantities produce a split; unknown, expired-only, or incomparable
 * stock yields no amounts rather than a guessed split.
 */
export function assessItemsPantryWithAmounts(
  items: readonly GroceryItem[],
  pantry: PantryItem[] | undefined,
  now: Date = new Date()
): AssessedGroceryItem[] {
  const assess = createPantryMatchAssessor(pantry, now);
  return items.map((item) => {
    const needs = itemNeededAmounts(item);
    const match = assess(
      needs.length > 0
        ? needs.map((n) => ({ name: item.ingredient, quantity: n.quantity, unit: n.unit }))
        : [{ name: item.ingredient }]
    );
    if (!match) {
      return {
        ...item,
        inPantry: false,
        pantryStatus: undefined,
        pantryAmounts: undefined,
        pantryPercent: 0,
        pantryCredit: 0,
      };
    }
    const detail = match.details[0];
    const pantryAmounts =
      detail?.amounts && detail.amounts.length > 0 ? detail.amounts : undefined;
    return {
      ...item,
      inPantry: match.cookable,
      pantryStatus:
        detail?.status === 'expired'
          ? ('expired' as const)
          : match.cookable
            ? undefined
            : ('insufficient' as const),
      pantryAmounts,
      pantryPercent: match.percent,
      pantryCredit: detail?.credit ?? 0,
    };
  });
}
