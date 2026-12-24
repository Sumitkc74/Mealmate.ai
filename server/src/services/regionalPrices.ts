/**
 * Online regional reference prices for grocery items.
 *
 * Provider interface: each provider serves one currency/region and
 * returns dated, sourced per-unit reference prices, or `null` when it
 * has nothing usable. Callers always fall back to the user's own
 * entered prices / current estimates — a provider failure must never
 * break the grocery list, and no price is ever invented here.
 *
 * Implemented provider: U.S. Bureau of Labor Statistics (BLS) CPI
 * Average Price Data (U.S. city average, monthly) via the BLS Public
 * Data API. Version 1 needs no key (25 queries/day, 25 series/query);
 * an optional free registration key (BLS_API_KEY, server env only)
 * switches to version 2 (500 queries/day). Results are cached in
 * memory for 24 hours (the data changes monthly), with stale data
 * served if a refresh fails, so normal traffic makes at most about
 * one BLS query per day per server instance.
 *
 * No provider is registered for NPR or EUR: research found no free,
 * reliable source of absolute retail prices for Nepal or the EU that
 * fits this use (see docs/REGIONAL_PRICING.md). Register one with
 * `registerRegionalPriceProvider` when a viable source appears.
 */

export type RegionalPriceCurrency = 'USD' | 'NPR' | 'EUR';
export type RegionalPriceUnit = 'lb' | 'dozen' | 'gallon';

export interface RegionalReferencePrice {
  /** Stable key the client matches ingredient names against. */
  key: string;
  /** Plain-English item name as priced by the source. */
  label: string;
  /** Price for one `unit`, in `currency`. */
  price: number;
  unit: RegionalPriceUnit;
  currency: RegionalPriceCurrency;
  /** Month the price is for, `YYYY-MM`. */
  period: string;
  /** Source series/record id, for traceability. */
  seriesId: string;
}

export interface RegionalPriceResult {
  available: boolean;
  currency: RegionalPriceCurrency;
  /** Human-readable source name, shown in the UI when available. */
  source?: string;
  sourceUrl?: string;
  /** ISO timestamp of when the data was fetched from the source. */
  retrievedAt?: string;
  /** True when a refresh failed and older cached data is being shown. */
  stale?: boolean;
  prices: RegionalReferencePrice[];
  /** Plain-English reason when `available` is false. */
  message?: string;
}

export interface RegionalPriceProvider {
  currency: RegionalPriceCurrency;
  source: string;
  sourceUrl: string;
  /** Latest reference prices, or null when nothing usable came back. */
  fetchPrices(): Promise<RegionalReferencePrice[] | null>;
}

const providers = new Map<RegionalPriceCurrency, RegionalPriceProvider>();

export function registerRegionalPriceProvider(
  provider: RegionalPriceProvider
): void {
  providers.set(provider.currency, provider);
}

/** Test hook: forget registered providers and cached results. */
export function resetRegionalPriceProviders(): void {
  providers.clear();
  resultCache.clear();
}

interface CachedResult {
  result: RegionalPriceResult;
  expiresAt: number;
}

const resultCache = new Map<RegionalPriceCurrency, CachedResult>();
const SUCCESS_TTL_MS = 24 * 60 * 60 * 1000;
const FAILURE_TTL_MS = 60 * 60 * 1000;

const UNAVAILABLE_MESSAGES: Record<RegionalPriceCurrency, string> = {
  USD: 'Online U.S. reference prices are not available right now. You can still enter your own prices.',
  NPR: 'Online reference prices for Nepal are not available yet. Enter your local prices — they are saved only in this browser.',
  EUR: 'Online reference prices for Europe are not available yet. Enter your local prices — they are saved only in this browser.',
};

/**
 * Reference prices for a currency, from cache when fresh. Never
 * throws: any provider failure becomes `available: false` (or stale
 * cached data) with a plain-English message.
 */
export async function getRegionalReferencePrices(
  currency: RegionalPriceCurrency,
  now: () => number = Date.now
): Promise<RegionalPriceResult> {
  const cached = resultCache.get(currency);
  if (cached && cached.expiresAt > now()) return cached.result;

  const provider = providers.get(currency);
  if (!provider) {
    return {
      available: false,
      currency,
      prices: [],
      message: UNAVAILABLE_MESSAGES[currency],
    };
  }

  let prices: RegionalReferencePrice[] | null = null;
  try {
    prices = await provider.fetchPrices();
  } catch {
    prices = null;
  }

  if (prices && prices.length > 0) {
    const result: RegionalPriceResult = {
      available: true,
      currency,
      source: provider.source,
      sourceUrl: provider.sourceUrl,
      retrievedAt: new Date(now()).toISOString(),
      prices,
    };
    resultCache.set(currency, {
      result,
      expiresAt: now() + SUCCESS_TTL_MS,
    });
    return result;
  }

  // Refresh failed: keep showing the last good data, clearly stale,
  // and don't hammer the source (its free quota is small).
  if (cached?.result.available) {
    const stale = { ...cached.result, stale: true };
    resultCache.set(currency, {
      result: stale,
      expiresAt: now() + FAILURE_TTL_MS,
    });
    return stale;
  }
  const result: RegionalPriceResult = {
    available: false,
    currency,
    prices: [],
    message: UNAVAILABLE_MESSAGES[currency],
  };
  resultCache.set(currency, { result, expiresAt: now() + FAILURE_TTL_MS });
  return result;
}

// ---------------------------------------------------------------------------
// BLS provider (USD)
// ---------------------------------------------------------------------------

interface BlsCatalogItem {
  key: string;
  label: string;
  unit: RegionalPriceUnit;
  /** BLS average-price item code; series id is `APU0000` + code. */
  itemCode: string;
}

/**
 * Staples BLS publishes U.S. city average prices for, from the CPI
 * average-price publication list. Kept at or under 25 series so one
 * unregistered (no-key) API query covers the whole catalog.
 */
export const BLS_CATALOG: BlsCatalogItem[] = [
  { key: 'flour', label: 'Flour, white, all purpose', unit: 'lb', itemCode: '701111' },
  { key: 'rice', label: 'Rice, white, long grain, uncooked', unit: 'lb', itemCode: '701312' },
  { key: 'pasta', label: 'Spaghetti and macaroni', unit: 'lb', itemCode: '701322' },
  { key: 'bread', label: 'Bread, white, pan', unit: 'lb', itemCode: '702111' },
  { key: 'ground-beef', label: 'Ground beef, uncooked', unit: 'lb', itemCode: 'FC1101' },
  { key: 'bacon', label: 'Bacon, sliced', unit: 'lb', itemCode: '704111' },
  { key: 'pork-chops', label: 'Pork chops', unit: 'lb', itemCode: 'FD3101' },
  { key: 'chicken-whole', label: 'Chicken, fresh, whole', unit: 'lb', itemCode: '706111' },
  { key: 'chicken-breast', label: 'Chicken breast, boneless', unit: 'lb', itemCode: 'FF1101' },
  { key: 'chicken-legs', label: 'Chicken legs, bone-in', unit: 'lb', itemCode: '706212' },
  { key: 'eggs', label: 'Eggs, grade A, large', unit: 'dozen', itemCode: '708111' },
  { key: 'milk', label: 'Milk, fresh, whole', unit: 'gallon', itemCode: '709112' },
  { key: 'cheddar', label: 'Cheddar cheese, natural', unit: 'lb', itemCode: '710212' },
  { key: 'butter', label: 'Butter, in sticks', unit: 'lb', itemCode: 'FS1101' },
  { key: 'bananas', label: 'Bananas', unit: 'lb', itemCode: '711211' },
  { key: 'lemons', label: 'Lemons', unit: 'lb', itemCode: '711412' },
  { key: 'potatoes', label: 'Potatoes, white', unit: 'lb', itemCode: '712112' },
  { key: 'lettuce', label: 'Lettuce, iceberg', unit: 'lb', itemCode: '712211' },
  { key: 'tomatoes', label: 'Tomatoes, field grown', unit: 'lb', itemCode: '712311' },
  { key: 'peppers', label: 'Peppers, sweet', unit: 'lb', itemCode: '712406' },
  { key: 'broccoli', label: 'Broccoli', unit: 'lb', itemCode: '712412' },
  { key: 'beans-dried', label: 'Beans, dried, any type', unit: 'lb', itemCode: '714233' },
  { key: 'sugar', label: 'Sugar, white', unit: 'lb', itemCode: '715211' },
  { key: 'coffee', label: 'Coffee, ground roast', unit: 'lb', itemCode: '717311' },
];

export function blsSeriesId(item: BlsCatalogItem): string {
  return `APU0000${item.itemCode}`;
}

interface BlsObservation {
  year?: string;
  period?: string;
  value?: string;
}

interface BlsResponse {
  status?: string;
  Results?: {
    series?: Array<{ seriesID?: string; data?: BlsObservation[] }>;
  };
}

/**
 * Latest monthly value per catalog item from a BLS API response.
 * Skips annual averages (period M13), missing values ("-"), and
 * anything unparseable; returns [] when the response is unusable.
 */
export function parseBlsResponse(body: unknown): RegionalReferencePrice[] {
  const response = body as BlsResponse | null;
  const seriesList = response?.Results?.series;
  if (!Array.isArray(seriesList)) return [];

  const bySeriesId = new Map<string, BlsCatalogItem>(
    BLS_CATALOG.map((item) => [blsSeriesId(item), item])
  );
  const prices: RegionalReferencePrice[] = [];

  for (const series of seriesList) {
    const item = series.seriesID ? bySeriesId.get(series.seriesID) : undefined;
    if (!item || !Array.isArray(series.data)) continue;
    let best: { period: string; price: number } | null = null;
    for (const obs of series.data) {
      const month = /^M(0[1-9]|1[0-2])$/.exec(obs.period ?? '');
      const year = Number(obs.year);
      const price = Number(obs.value);
      if (!month || !Number.isInteger(year) || !Number.isFinite(price) || price <= 0) {
        continue;
      }
      const period = `${year}-${month[1]}`;
      if (!best || period > best.period) best = { period, price };
    }
    if (best) {
      prices.push({
        key: item.key,
        label: item.label,
        price: Math.round(best.price * 1000) / 1000,
        unit: item.unit,
        currency: 'USD',
        period: best.period,
        seriesId: blsSeriesId(item),
      });
    }
  }
  return prices;
}

export interface BlsProviderOptions {
  /** Optional free BLS registration key; never required. */
  apiKey?: string;
  fetchFn?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
}

export function createBlsProvider(
  options: BlsProviderOptions = {}
): RegionalPriceProvider {
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ?? (() => new Date());
  return {
    currency: 'USD',
    source: 'U.S. Bureau of Labor Statistics, average retail prices (U.S. city average)',
    sourceUrl: 'https://www.bls.gov/cpi/additional-resources/average-price-publication-list.htm',
    async fetchPrices(): Promise<RegionalReferencePrice[] | null> {
      const year = now().getUTCFullYear();
      // No key: public API v1. With the optional free key: v2.
      const url = options.apiKey
        ? 'https://api.bls.gov/publicAPI/v2/timeseries/data/'
        : 'https://api.bls.gov/publicAPI/v1/timeseries/data/';
      const payload: Record<string, unknown> = {
        seriesid: BLS_CATALOG.map(blsSeriesId),
        startyear: String(year - 1),
        endyear: String(year),
      };
      if (options.apiKey) payload.registrationkey = options.apiKey;

      const response = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(options.timeoutMs ?? 15000),
      });
      if (!response.ok) return null;
      const prices = parseBlsResponse(await response.json());
      return prices.length > 0 ? prices : null;
    },
  };
}

/**
 * Register the built-in providers. The BLS key is optional and read
 * from the server environment only; without it the no-key API is used.
 */
export function registerDefaultRegionalPriceProviders(
  apiKey: string | undefined = process.env.BLS_API_KEY
): void {
  registerRegionalPriceProvider(createBlsProvider({ apiKey: apiKey || undefined }));
}
