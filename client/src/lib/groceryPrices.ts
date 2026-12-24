import type { GroceryCategory, GroceryItem } from '@/types';

/**
 * Manual per-item grocery prices, kept only in this browser
 * (localStorage, one map per grocery list). A price is the amount the
 * user expects to pay for that whole line, not a per-unit price.
 */
export type GroceryPrices = Record<string, number>;

export function groceryPricesStorageKey(listId: string): string {
  return `mealmate_grocery_prices_v1:${listId}`;
}

function sanitizePrices(raw: unknown): GroceryPrices {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const prices: GroceryPrices = {};
  for (const [itemId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      prices[itemId] = Math.round(value * 100) / 100;
    }
  }
  return prices;
}

export function loadGroceryPrices(listId: string): GroceryPrices {
  try {
    const raw = localStorage.getItem(groceryPricesStorageKey(listId));
    return raw ? sanitizePrices(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

export function saveGroceryPrices(listId: string, prices: GroceryPrices): void {
  try {
    localStorage.setItem(groceryPricesStorageKey(listId), JSON.stringify(sanitizePrices(prices)));
  } catch {
    // Private mode / storage unavailable — prices just aren't persisted.
  }
}

/**
 * Parse a typed price: a non-negative amount (rounded to cents), `null`
 * for an empty field (clear the price), or `undefined` when invalid.
 */
export function parseGroceryPrice(raw: string): number | null | undefined {
  const text = raw.trim().replace(/^\$/, '');
  if (!text) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value * 100) / 100;
}

export interface GroceryPriceTotals {
  total: number;
  pricedCount: number;
  byCategory: Map<GroceryCategory, { subtotal: number; pricedCount: number }>;
}

/** Total and store-section (category) subtotals over the given lines. */
export function groceryPriceTotals(
  items: readonly GroceryItem[],
  prices: GroceryPrices
): GroceryPriceTotals {
  let totalCents = 0;
  let pricedCount = 0;
  const byCategory = new Map<GroceryCategory, { subtotal: number; pricedCount: number }>();
  const categoryCents = new Map<GroceryCategory, number>();
  for (const item of items) {
    const price = prices[item._id];
    if (price === undefined || !Number.isFinite(price) || price < 0) continue;
    const cents = Math.round(price * 100);
    totalCents += cents;
    pricedCount += 1;
    categoryCents.set(item.category, (categoryCents.get(item.category) ?? 0) + cents);
    const entry = byCategory.get(item.category) ?? { subtotal: 0, pricedCount: 0 };
    entry.pricedCount += 1;
    byCategory.set(item.category, entry);
  }
  for (const [category, entry] of byCategory) {
    entry.subtotal = (categoryCents.get(category) ?? 0) / 100;
  }
  return { total: totalCents / 100, pricedCount, byCategory };
}

export function formatGroceryPrice(value: number): string {
  return `$${value.toFixed(2)}`;
}

/**
 * Currency the entered prices are in, per list (this browser only).
 * Prices are the user's own local prices — changing the currency only
 * relabels them, it never converts amounts, because a converted
 * estimate would not be a regional price.
 */
export type GroceryPriceCurrency = 'USD' | 'NPR' | 'EUR';

export const GROCERY_PRICE_CURRENCIES: Array<{
  code: GroceryPriceCurrency;
  label: string;
  symbol: string;
}> = [
  { code: 'USD', label: 'USD ($)', symbol: '$' },
  { code: 'NPR', label: 'NPR (Rs)', symbol: 'Rs ' },
  { code: 'EUR', label: 'EUR (€)', symbol: '€' },
];

export function groceryPriceCurrencyKey(listId: string): string {
  return `mealmate_grocery_price_currency_v1:${listId}`;
}

export function loadGroceryPriceCurrency(listId: string): GroceryPriceCurrency {
  try {
    const saved = localStorage.getItem(groceryPriceCurrencyKey(listId));
    return saved === 'NPR' || saved === 'EUR' ? saved : 'USD';
  } catch {
    return 'USD';
  }
}

export function saveGroceryPriceCurrency(
  listId: string,
  code: GroceryPriceCurrency
): void {
  try {
    localStorage.setItem(groceryPriceCurrencyKey(listId), code);
  } catch {
    // Storage unavailable — the choice still applies for this visit.
  }
}

export function formatGroceryPriceIn(
  value: number,
  code: GroceryPriceCurrency
): string {
  const symbol =
    GROCERY_PRICE_CURRENCIES.find((c) => c.code === code)?.symbol ?? '$';
  return `${symbol}${value.toFixed(2)}`;
}
