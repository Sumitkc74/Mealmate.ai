import type { GroceryCategory, GroceryItem } from '@/types';
import {
  convertWithRates,
  exchangeRateNote,
  staticExchangeRates,
  type ExchangeRates,
} from '@/lib/exchangeRates';

/**
 * Manual per-item grocery prices, kept only in this browser
 * (localStorage, one map per grocery list). A price is the amount the
 * user expects to pay for that whole line, not a per-unit price.
 *
 * Every price keeps the currency it was entered in. Switching the
 * display currency converts totals at live Frankfurter reference
 * rates when they load (labelled with source and rate date), falling
 * back to the built-in static approximate rates (1 USD ≈ 133 NPR
 * ≈ 0.92 EUR, labelled not live) — it never just relabels an
 * amount, so Rs 500
 * entered as rupees can never silently become $500.
 */
export type GroceryPriceCurrency = 'USD' | 'NPR' | 'EUR';

export interface GroceryPriceEntry {
  amount: number;
  currency: GroceryPriceCurrency;
}

export type GroceryPrices = Record<string, GroceryPriceEntry>;

/** What older saved data / callers may still hand in: a bare amount. */
export type GroceryPricesInput = Record<
  string,
  number | GroceryPriceEntry
>;

export function groceryPricesStorageKey(listId: string): string {
  return `mealmate_grocery_prices_v1:${listId}`;
}

function isCurrency(value: unknown): value is GroceryPriceCurrency {
  return value === 'USD' || value === 'NPR' || value === 'EUR';
}

function sanitizeEntry(
  value: unknown,
  fallbackCurrency: GroceryPriceCurrency
): GroceryPriceEntry | null {
  // Legacy bare amounts were entered under the list's saved currency,
  // so that currency is the honest label for them.
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0
      ? { amount: Math.round(value * 100) / 100, currency: fallbackCurrency }
      : null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  if (
    typeof entry.amount !== 'number' ||
    !Number.isFinite(entry.amount) ||
    entry.amount < 0 ||
    !isCurrency(entry.currency)
  ) {
    return null;
  }
  return {
    amount: Math.round(entry.amount * 100) / 100,
    currency: entry.currency,
  };
}

function sanitizePrices(
  raw: unknown,
  fallbackCurrency: GroceryPriceCurrency = 'USD'
): GroceryPrices {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const prices: GroceryPrices = {};
  for (const [itemId, value] of Object.entries(raw as Record<string, unknown>)) {
    const entry = sanitizeEntry(value, fallbackCurrency);
    if (entry) prices[itemId] = entry;
  }
  return prices;
}

export function loadGroceryPrices(listId: string): GroceryPrices {
  try {
    const raw = localStorage.getItem(groceryPricesStorageKey(listId));
    return raw
      ? sanitizePrices(JSON.parse(raw), loadGroceryPriceCurrency(listId))
      : {};
  } catch {
    return {};
  }
}

export function saveGroceryPrices(
  listId: string,
  prices: GroceryPricesInput
): void {
  try {
    localStorage.setItem(
      groceryPricesStorageKey(listId),
      JSON.stringify(sanitizePrices(prices, loadGroceryPriceCurrency(listId)))
    );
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

/** Convert between the supported currencies at the static rates. */
export function convertGroceryPrice(
  amount: number,
  from: GroceryPriceCurrency,
  to: GroceryPriceCurrency,
  rates: ExchangeRates = staticExchangeRates()
): number {
  return convertWithRates(amount, from, to, rates);
}

export interface GroceryPriceTotals {
  /** Total converted into `currency`. */
  total: number;
  currency: GroceryPriceCurrency;
  pricedCount: number;
  /** True when any price was entered in a different currency, so the
   * total includes an approximate conversion worth labelling. */
  converted: boolean;
  byCategory: Map<GroceryCategory, { subtotal: number; pricedCount: number }>;
}

/**
 * Total and store-section (category) subtotals over the given lines,
 * converted into the display currency. Each price is converted from
 * the currency it was entered in; bare legacy amounts count as the
 * display currency (their original label is unknowable here).
 */
export function groceryPriceTotals(
  items: readonly GroceryItem[],
  prices: GroceryPricesInput,
  displayCurrency: GroceryPriceCurrency = 'USD',
  rates: ExchangeRates = staticExchangeRates()
): GroceryPriceTotals {
  let total = 0;
  let pricedCount = 0;
  let converted = false;
  const byCategory = new Map<GroceryCategory, { subtotal: number; pricedCount: number }>();
  for (const item of items) {
    const entry = sanitizeEntry(prices[item._id], displayCurrency);
    if (!entry) continue;
    if (entry.currency !== displayCurrency) converted = true;
    const value = convertGroceryPrice(entry.amount, entry.currency, displayCurrency, rates);
    total += value;
    pricedCount += 1;
    const bucket = byCategory.get(item.category) ?? { subtotal: 0, pricedCount: 0 };
    bucket.subtotal += value;
    bucket.pricedCount += 1;
    byCategory.set(item.category, bucket);
  }
  const round = (v: number) => Math.round(v * 100) / 100;
  for (const bucket of byCategory.values()) bucket.subtotal = round(bucket.subtotal);
  return {
    total: round(total),
    currency: displayCurrency,
    pricedCount,
    converted,
    byCategory,
  };
}

export function formatGroceryPrice(value: number): string {
  return `$${value.toFixed(2)}`;
}

/**
 * Display currency for a list's totals and for newly entered prices
 * (this browser only). Prices already entered keep their own
 * currency; this choice only converts how totals are shown.
 */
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

export function groceryPriceSymbol(code: GroceryPriceCurrency): string {
  return GROCERY_PRICE_CURRENCIES.find((c) => c.code === code)?.symbol ?? '$';
}

/**
 * Plain-English conversion-rate notes for a grocery total: one per
 * non-USD currency involved (the display currency plus every
 * currency a price was entered in), each naming the rate, its source
 * and the date it took effect. Empty when everything is in USD, so
 * the UI shows no rate line when nothing was converted.
 */
export function groceryRateNotes(
  displayCurrency: GroceryPriceCurrency,
  enteredCurrencies: Iterable<GroceryPriceCurrency>,
  rates: ExchangeRates | null = null
): string[] {
  const codes = new Set<GroceryPriceCurrency>([
    displayCurrency,
    ...enteredCurrencies,
  ]);
  return [...codes]
    .filter((code) => code !== 'USD')
    .map((code) => exchangeRateNote(code, rates, { includeRegionalNote: false }));
}

export function formatGroceryPriceIn(
  value: number,
  code: GroceryPriceCurrency
): string {
  return `${groceryPriceSymbol(code)}${value.toFixed(2)}`;
}
