import { getApiBaseUrl } from '@/lib/api';
import type { GroceryPriceCurrency } from '@/lib/groceryPrices';
import type { GroceryItem } from '@/types';

/**
 * Online regional reference prices, fetched from the MealMate server
 * (`GET /grocery/reference-prices`), which caches public statistics
 * (U.S. Bureau of Labor Statistics average retail prices for USD,
 * with FRED's mirror of the same series as fallback when BLS is
 * unreachable; WFP market prices for Nepal via HDX for NPR; no
 * free source is wired up for EUR yet — see
 * docs/REGIONAL_PRICING.md). The result's `source` names whichever
 * source actually answered.
 *
 * These are suggestions only: they never overwrite a price the user
 * entered, and when they are unavailable the UI falls back to the
 * user's own prices with a plain-English note.
 */

export type RegionalPriceUnit = 'lb' | 'dozen' | 'gallon' | 'kg' | 'L';

export interface RegionalReferencePrice {
  key: string;
  label: string;
  price: number;
  unit: RegionalPriceUnit;
  currency: GroceryPriceCurrency;
  /** Month the price is for, `YYYY-MM`. */
  period: string;
  seriesId: string;
}

export interface RegionalPriceResult {
  available: boolean;
  currency: GroceryPriceCurrency;
  source?: string;
  sourceUrl?: string;
  retrievedAt?: string;
  stale?: boolean;
  prices: RegionalReferencePrice[];
  message?: string;
}

export const REGIONAL_PRICE_FALLBACK_MESSAGE =
  'Online reference prices are not available right now. You can still enter your own prices.';

/** Fetch reference prices; never throws — failures become a fallback. */
export async function fetchRegionalReferencePrices(
  currency: GroceryPriceCurrency,
  fetchFn: typeof fetch = fetch
): Promise<RegionalPriceResult> {
  try {
    const response = await fetchFn(
      `${getApiBaseUrl()}/grocery/reference-prices?currency=${currency}`,
      { credentials: 'include' }
    );
    if (!response.ok) throw new Error('reference prices unavailable');
    const body = (await response.json()) as {
      referencePrices?: RegionalPriceResult;
    };
    const result = body.referencePrices;
    if (!result || !Array.isArray(result.prices)) {
      throw new Error('reference prices unavailable');
    }
    return result;
  } catch {
    return {
      available: false,
      currency,
      prices: [],
      message: REGIONAL_PRICE_FALLBACK_MESSAGE,
    };
  }
}

/** "November 2026" for a `YYYY-MM` period. */
export function formatPricePeriod(period: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) return period;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  return date.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Source + date label shown wherever reference prices appear, e.g.
 * "Source: U.S. Bureau of Labor Statistics … · November 2026 prices,
 * retrieved Dec 23, 2026. Averages across U.S. cities — your store
 * may charge more or less."
 */
export function regionalPriceSourceLabel(result: RegionalPriceResult): string {
  const periods = result.prices.map((p) => p.period).sort();
  const latest = periods[periods.length - 1];
  const retrieved = result.retrievedAt
    ? new Date(result.retrievedAt).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : null;
  const parts = [`Source: ${result.source ?? 'online reference prices'}`];
  if (latest) parts.push(`${formatPricePeriod(latest)} prices`);
  if (retrieved) parts.push(`retrieved ${retrieved}`);
  let label = `${parts.join(' · ')}. Averages — your store may charge more or less.`;
  if (result.stale) {
    label += ' Showing the last prices we could load; a refresh failed.';
  }
  return label;
}

// ---------------------------------------------------------------------------
// Matching grocery lines to reference prices
// ---------------------------------------------------------------------------

/**
 * Ingredient-name keywords per reference key, most specific first.
 * Matching is word-based so "eggplant" never matches eggs and
 * "coconut milk" never matches milk.
 */
const MATCH_KEYWORDS: Array<{ key: string; phrases: string[]; exclude?: string[] }> = [
  { key: 'chicken-breast', phrases: ['chicken breast'] },
  { key: 'chicken-legs', phrases: ['chicken leg', 'chicken legs', 'chicken drumstick', 'drumsticks'] },
  { key: 'chicken-whole', phrases: ['whole chicken', 'chicken'], exclude: ['chicken breast', 'chicken leg', 'chicken wing', 'chicken thigh', 'chicken stock', 'chicken broth'] },
  { key: 'ground-beef', phrases: ['ground beef', 'minced beef', 'beef mince'] },
  { key: 'pork-chops', phrases: ['pork chop', 'pork chops'] },
  { key: 'cheddar', phrases: ['cheddar'] },
  { key: 'beans-dried', phrases: ['dried beans', 'dry beans', 'black beans', 'kidney beans', 'pinto beans'], exclude: ['canned'] },
  { key: 'beans-black', phrases: ['black beans', 'black bean'], exclude: ['canned'] },
  { key: 'chicken', phrases: ['chicken'], exclude: ['chicken breast', 'chicken leg', 'chicken wing', 'chicken thigh', 'chicken stock', 'chicken broth'] },
  { key: 'mustard-oil', phrases: ['mustard oil'] },
  { key: 'soybean-oil', phrases: ['soybean oil', 'soya oil'] },
  { key: 'mustard-leaves', phrases: ['mustard leaves', 'mustard greens'] },
  { key: 'lentils', phrases: ['lentil', 'lentils', 'dal', 'daal'] },
  { key: 'chickpeas', phrases: ['chickpea', 'chickpeas', 'chana'] },
  { key: 'fish', phrases: ['fish'], exclude: ['fish sauce'] },
  { key: 'cabbage', phrases: ['cabbage'] },
  { key: 'carrots', phrases: ['carrot', 'carrots'] },
  { key: 'pumpkin', phrases: ['pumpkin'] },
  { key: 'apples', phrases: ['apple', 'apples'], exclude: ['apple cider', 'apple juice'] },
  { key: 'oranges', phrases: ['orange', 'oranges'], exclude: ['orange juice'] },
  { key: 'peanuts', phrases: ['peanut', 'peanuts'], exclude: ['peanut butter'] },
  { key: 'salt', phrases: ['salt'], exclude: ['salted'] },
  { key: 'flour', phrases: ['flour'], exclude: ['almond flour', 'coconut flour', 'rice flour', 'corn flour', 'oat flour'] },
  { key: 'rice', phrases: ['rice'], exclude: ['rice flour', 'rice vinegar', 'rice milk', 'cauliflower rice', 'fried rice'] },
  { key: 'pasta', phrases: ['spaghetti', 'macaroni', 'pasta', 'penne', 'fusilli', 'noodles'], exclude: ['rice noodles'] },
  { key: 'bread', phrases: ['bread', 'loaf'], exclude: ['breadcrumbs', 'bread crumbs', 'banana bread', 'flatbread', 'naan'] },
  { key: 'bacon', phrases: ['bacon'] },
  { key: 'eggs', phrases: ['egg', 'eggs'] },
  { key: 'milk', phrases: ['milk'], exclude: ['coconut milk', 'almond milk', 'oat milk', 'soy milk', 'rice milk', 'condensed milk', 'evaporated milk', 'buttermilk'] },
  { key: 'butter', phrases: ['butter'], exclude: ['peanut butter', 'almond butter', 'cocoa butter'] },
  { key: 'bananas', phrases: ['banana', 'bananas'] },
  { key: 'lemons', phrases: ['lemon', 'lemons'], exclude: ['lemongrass'] },
  { key: 'potatoes', phrases: ['potato', 'potatoes'], exclude: ['sweet potato', 'sweet potatoes'] },
  { key: 'lettuce', phrases: ['lettuce'] },
  { key: 'tomatoes', phrases: ['tomato', 'tomatoes'], exclude: ['tomato sauce', 'tomato paste', 'canned tomato', 'cherry tomato', 'cherry tomatoes'] },
  { key: 'peppers', phrases: ['bell pepper', 'bell peppers', 'sweet pepper', 'capsicum'], exclude: ['black pepper', 'chili', 'chilli'] },
  { key: 'broccoli', phrases: ['broccoli'] },
  { key: 'sugar', phrases: ['sugar'], exclude: ['brown sugar', 'powdered sugar', 'icing sugar', 'sugar snap'] },
  { key: 'coffee', phrases: ['coffee'], exclude: ['coffee creamer'] },
];

function normalizeName(name: string): string {
  return ` ${name.toLowerCase().replace(/[^a-z]+/g, ' ').trim()} `;
}

function hasPhrase(normalized: string, phrase: string): boolean {
  return normalized.includes(` ${phrase} `) || normalized.includes(` ${phrase}s `);
}

/** Reference price matching an ingredient name, if any. */
export function matchReferencePrice(
  ingredient: string,
  prices: readonly RegionalReferencePrice[]
): RegionalReferencePrice | null {
  const normalized = normalizeName(ingredient);
  const byKey = new Map(prices.map((p) => [p.key, p]));
  for (const rule of MATCH_KEYWORDS) {
    const price = byKey.get(rule.key);
    if (!price) continue;
    if (rule.exclude?.some((phrase) => hasPhrase(normalized, phrase))) continue;
    if (rule.phrases.some((phrase) => hasPhrase(normalized, phrase))) {
      return price;
    }
  }
  return null;
}

// Unit conversion into the reference unit. Only straightforward
// weight/volume/count conversions — anything else (cups of flour,
// pieces of chicken) gets no line estimate rather than a made-up one.
const TO_LB: Record<string, number> = {
  lb: 1, lbs: 1, pound: 1, pounds: 1,
  oz: 1 / 16, ounce: 1 / 16, ounces: 1 / 16,
  g: 1 / 453.592, gram: 1 / 453.592, grams: 1 / 453.592,
  kg: 1000 / 453.592, kilogram: 1000 / 453.592, kilograms: 1000 / 453.592,
};
const TO_GALLON: Record<string, number> = {
  gallon: 1, gallons: 1, gal: 1,
  l: 1 / 3.78541, liter: 1 / 3.78541, liters: 1 / 3.78541,
  litre: 1 / 3.78541, litres: 1 / 3.78541,
  ml: 1 / 3785.41, milliliter: 1 / 3785.41, milliliters: 1 / 3785.41,
  cup: 1 / 16, cups: 1 / 16,
};
const TO_KG: Record<string, number> = {
  kg: 1, kilogram: 1, kilograms: 1,
  g: 1 / 1000, gram: 1 / 1000, grams: 1 / 1000,
  lb: 0.453592, lbs: 0.453592, pound: 0.453592, pounds: 0.453592,
  oz: 0.0283495, ounce: 0.0283495, ounces: 0.0283495,
};
const TO_LITRE: Record<string, number> = {
  l: 1, liter: 1, liters: 1, litre: 1, litres: 1,
  ml: 1 / 1000, milliliter: 1 / 1000, milliliters: 1 / 1000,
  gallon: 3.78541, gallons: 3.78541, gal: 3.78541,
  cup: 0.236588, cups: 0.236588,
};
const TO_DOZEN: Record<string, number> = {
  dozen: 1, doz: 1,
  pc: 1 / 12, pcs: 1 / 12, piece: 1 / 12, pieces: 1 / 12,
  count: 1 / 12, each: 1 / 12, '': 1 / 12,
};

export interface RegionalPriceSuggestion {
  item: GroceryItem;
  reference: RegionalReferencePrice;
  /** Estimated price for the whole line, or null when the line's
   *  amount cannot be converted into the reference unit. */
  estimatedLinePrice: number | null;
}

/** Estimate for one grocery line from its reference price. */
export function estimateLinePrice(
  item: Pick<GroceryItem, 'quantity' | 'unit'>,
  reference: RegionalReferencePrice
): number | null {
  const quantity = item.quantity;
  if (quantity == null || !Number.isFinite(quantity) || quantity <= 0) {
    return null;
  }
  const unit = (item.unit ?? '').trim().toLowerCase();
  const table =
    reference.unit === 'lb'
      ? TO_LB
      : reference.unit === 'gallon'
        ? TO_GALLON
        : reference.unit === 'kg'
          ? TO_KG
          : reference.unit === 'L'
            ? TO_LITRE
            : TO_DOZEN;
  const factor = table[unit];
  if (factor == null) return null;
  return Math.round(quantity * factor * reference.price * 100) / 100;
}

/** Suggestions for every list line that matches a reference price. */
export function regionalPriceSuggestions(
  items: readonly GroceryItem[],
  prices: readonly RegionalReferencePrice[]
): RegionalPriceSuggestion[] {
  const suggestions: RegionalPriceSuggestion[] = [];
  for (const item of items) {
    const reference = matchReferencePrice(item.ingredient, prices);
    if (!reference) continue;
    suggestions.push({
      item,
      reference,
      estimatedLinePrice: estimateLinePrice(item, reference),
    });
  }
  return suggestions;
}

/** "$1.10 per lb" / "Rs 105.00 per kg" style per-unit label. */
export function formatReferenceUnitPrice(
  reference: RegionalReferencePrice
): string {
  const symbol =
    reference.currency === 'NPR' ? 'Rs ' : reference.currency === 'EUR' ? '€' : '$';
  return `${symbol}${reference.price.toFixed(2)} per ${reference.unit}`;
}
