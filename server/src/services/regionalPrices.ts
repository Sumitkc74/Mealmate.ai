/**
 * Online regional reference prices for grocery items.
 *
 * Provider interface: each provider serves one currency/region and
 * returns dated, sourced per-unit reference prices, or `null` when it
 * has nothing usable. Callers always fall back to the user's own
 * entered prices / current estimates — a provider failure must never
 * break the grocery list, and no price is ever invented here.
 *
 * Implemented providers (USD, tried in this order):
 * 1. U.S. Bureau of Labor Statistics (BLS) CPI Average Price Data
 *    (U.S. city average, monthly) via the BLS Public Data API.
 *    Version 1 needs no key (25 queries/day, 25 series/query); an
 *    optional free registration key (BLS_API_KEY, server env only)
 *    switches to version 2 (500 queries/day).
 * 2. FRED (Federal Reserve Bank of St. Louis), which mirrors the
 *    same BLS average-price series under the same `APU0000…` ids,
 *    via its no-key `graph/fredgraph.csv` download. This exists
 *    because the BLS API proved unreachable from the production
 *    host (Render) while working elsewhere; whichever source
 *    actually answered is the one named in the result, so the UI
 *    source label always matches where the prices came from.
 *
 * Results are cached in memory for 24 hours (the data changes
 * monthly), with stale data served if a refresh fails, so normal
 * traffic makes at most about one upstream fetch per day per
 * server instance.
 *
 * NPR is served by WFP market prices for Nepal via HDX (monthly
 * retail staple prices across monitored markets; the median across
 * markets for the latest month is shown). No provider is registered
 * for EUR: research found no free, reliable source of absolute
 * retail prices for the EU that fits this use (see
 * docs/REGIONAL_PRICING.md).
 */

export type RegionalPriceCurrency = 'USD' | 'NPR' | 'EUR';
export type RegionalPriceUnit = 'lb' | 'dozen' | 'gallon' | 'kg' | 'L';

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

/**
 * What a provider may return: just the prices (labeled with the
 * provider's own source), or prices plus the source that actually
 * served them — a fallback chain uses the latter so the UI never
 * credits the wrong source.
 */
export interface RegionalPriceFetchResult {
  prices: RegionalReferencePrice[];
  source?: string;
  sourceUrl?: string;
}

export interface RegionalPriceProvider {
  currency: RegionalPriceCurrency;
  source: string;
  sourceUrl: string;
  /** Latest reference prices, or null when nothing usable came back. */
  fetchPrices(): Promise<
    RegionalReferencePrice[] | RegionalPriceFetchResult | null
  >;
}

function normalizeFetchResult(
  provider: RegionalPriceProvider,
  fetched: RegionalReferencePrice[] | RegionalPriceFetchResult | null
): RegionalPriceFetchResult | null {
  if (!fetched) return null;
  const result = Array.isArray(fetched) ? { prices: fetched } : fetched;
  if (!result.prices || result.prices.length === 0) return null;
  return {
    prices: result.prices,
    source: result.source ?? provider.source,
    sourceUrl: result.sourceUrl ?? provider.sourceUrl,
  };
}

export const REFERENCE_PRICE_USER_AGENT =
  'MealMate reference prices (+https://mealmate-ai.sumitkc74.com.np)';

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
// The WFP Nepal file is a ~6 MB bulk CSV that changes monthly, so
// its result is cached for 30 days instead of a day.
const SUCCESS_TTL_BY_CURRENCY: Partial<Record<RegionalPriceCurrency, number>> = {
  NPR: 30 * 24 * 60 * 60 * 1000,
};
// Failures are cached only briefly: a transient outage (or a bad
// optional API key, now worked around by the v1 fallback below) must
// not pin `available: false` for an hour. Five minutes still keeps a
// burst of grocery-page loads from hammering the source.
const FAILURE_TTL_MS = 5 * 60 * 1000;

const UNAVAILABLE_MESSAGES: Record<RegionalPriceCurrency, string> = {
  USD: 'Online U.S. reference prices are not available right now. You can still enter your own prices.',
  NPR: 'Online reference prices for Nepal are not available right now. You can still enter your own prices.',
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

  let fetched: RegionalPriceFetchResult | null = null;
  try {
    fetched = normalizeFetchResult(provider, await provider.fetchPrices());
  } catch (error) {
    // Plain server-side reason only; never the raw upstream body,
    // which can echo credentials back (BLS does this for bad keys).
    console.warn(
      `[regionalPrices] ${currency} reference-price provider failed: ${
        error instanceof Error ? error.name : 'unknown error'
      }`
    );
    fetched = null;
  }

  if (fetched) {
    const result: RegionalPriceResult = {
      available: true,
      currency,
      source: fetched.source,
      sourceUrl: fetched.sourceUrl,
      retrievedAt: new Date(now()).toISOString(),
      prices: fetched.prices,
    };
    resultCache.set(currency, {
      result,
      expiresAt: now() + (SUCCESS_TTL_BY_CURRENCY[currency] ?? SUCCESS_TTL_MS),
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
  /** Delay before the single retry of a transient failure. */
  retryDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  /** Server-side plain-English diagnostics; never receives the key. */
  logger?: (message: string) => void;
}

interface BlsAttempt {
  prices: RegionalReferencePrice[] | null;
  /** Plain-English reason, safe to log (no key, no upstream body). */
  reason?: string;
  /** Worth one retry on the same endpoint (network/timeout/5xx). */
  transient?: boolean;
}

export function createBlsProvider(
  options: BlsProviderOptions = {}
): RegionalPriceProvider {
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ?? (() => new Date());
  const sleep =
    options.sleepFn ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log =
    options.logger ??
    ((message: string) => console.warn(`[regionalPrices] ${message}`));
  // A blank/whitespace env value is "no key", not a key to send.
  const apiKey = options.apiKey?.trim() || undefined;

  async function attempt(version: 'v1' | 'v2'): Promise<BlsAttempt> {
    const year = now().getUTCFullYear();
    const payload: Record<string, unknown> = {
      seriesid: BLS_CATALOG.map(blsSeriesId),
      startyear: String(year - 1),
      endyear: String(year),
    };
    if (version === 'v2' && apiKey) payload.registrationkey = apiKey;

    let response: Response;
    try {
      response = await fetchFn(
        `https://api.bls.gov/publicAPI/${version}/timeseries/data/`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            // Identify ourselves: some public-data hosts hang or
            // refuse requests carrying Node's default user agent
            // (verified against FRED, Dec 2026).
            'User-Agent': REFERENCE_PRICE_USER_AGENT,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(options.timeoutMs ?? 15000),
        }
      );
    } catch (error) {
      return {
        prices: null,
        transient: true,
        reason: `BLS ${version} request did not complete (${
          error instanceof Error ? error.name : 'unknown error'
        })`,
      };
    }
    if (!response.ok) {
      return {
        prices: null,
        transient: response.status >= 500 || response.status === 429,
        reason: `BLS ${version} answered HTTP ${response.status}`,
      };
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return {
        prices: null,
        transient: true,
        reason: `BLS ${version} returned an unreadable response`,
      };
    }
    // BLS reports a bad registration key (and quota exhaustion) as
    // HTTP 200 with status REQUEST_NOT_PROCESSED and no series, and
    // its message echoes the key back — so check the status and log
    // only our own plain reason, never the upstream message.
    const status = (body as BlsResponse | null)?.status;
    if (status && status !== 'REQUEST_SUCCEEDED') {
      return {
        prices: null,
        reason:
          version === 'v2'
            ? 'BLS v2 did not process the request (the optional BLS_API_KEY may be invalid or out of quota)'
            : 'BLS v1 did not process the request (the no-key daily quota may be used up)',
      };
    }
    const prices = parseBlsResponse(body);
    if (prices.length === 0) {
      return { prices: null, reason: `BLS ${version} returned no usable prices` };
    }
    return { prices };
  }

  return {
    currency: 'USD',
    source: 'U.S. Bureau of Labor Statistics, average retail prices (U.S. city average)',
    sourceUrl: 'https://www.bls.gov/cpi/additional-resources/average-price-publication-list.htm',
    async fetchPrices(): Promise<RegionalReferencePrice[] | null> {
      // With the optional key, try v2 first — but a bad/expired key
      // must never take the feature down when the no-key v1 API
      // works, so any v2 failure falls back to v1.
      if (apiKey) {
        const v2 = await attempt('v2');
        if (v2.prices) return v2.prices;
        log(`${v2.reason}; falling back to the no-key BLS v1 API.`);
      }
      const first = await attempt('v1');
      if (first.prices) return first.prices;
      if (!first.transient) {
        log(`${first.reason}; reference prices unavailable for now.`);
        return null;
      }
      // One retry for a transient failure (timeout, network, 5xx).
      log(`${first.reason}; retrying once.`);
      await sleep(options.retryDelayMs ?? 800);
      const retry = await attempt('v1');
      if (retry.prices) return retry.prices;
      log(`${retry.reason}; reference prices unavailable for now.`);
      return null;
    },
  };
}

// ---------------------------------------------------------------------------
// FRED provider (USD fallback)
// ---------------------------------------------------------------------------

/**
 * FRED (Federal Reserve Bank of St. Louis) mirrors the BLS average
 * retail price series under the same `APU0000…` ids, downloadable
 * without a key as CSV from `graph/fredgraph.csv?id=…`. Verified
 * live Dec 24, 2026: all 24 catalog series exist there with values
 * matching BLS (flour 2026-11 $0.525/lb from both), but
 * - one CSV request returns at most 12 series — asking for more
 *   silently drops the rest, so the catalog is fetched in chunks;
 * - a multi-series request ignores the `cosd` start-date parameter
 *   and returns full history (~40 KB per chunk; fine, monthly data
 *   cached for a day);
 * - missing observations are empty cells (`.` also occurs on FRED);
 * - requests with Node's default user agent hang until timeout,
 *   while an explicit user agent answers in ~2 s;
 * - peppers and broccoli stop at 2020-03 there (discontinued), so
 *   stale observations are dropped rather than shown as current.
 */
export const FRED_MAX_SERIES_PER_REQUEST = 12;
/** Drop a series whose latest value is older than this many months. */
export const FRED_MAX_PRICE_AGE_MONTHS = 6;

/**
 * Latest usable monthly value per catalog item from a FRED CSV
 * download (`observation_date,APU0000…,APU0000…` wide format).
 * Unknown series, missing/unparseable/non-positive values, future
 * periods, and series whose latest value is stale (discontinued)
 * are skipped. Returns prices in catalog order.
 */
export function parseFredCsv(
  csv: string,
  now: Date = new Date()
): RegionalReferencePrice[] {
  const lines = csv.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length < 2) return [];
  const header = (lines[0] ?? '').split(',').map((cell) => cell.trim());
  if (header[0] !== 'observation_date') return [];

  const bySeriesId = new Map<string, BlsCatalogItem>(
    BLS_CATALOG.map((item) => [blsSeriesId(item), item])
  );
  const columns = header
    .slice(1)
    .map((seriesId) => bySeriesId.get(seriesId) ?? null);
  const nowMonth = now.getUTCFullYear() * 12 + now.getUTCMonth();

  const best = new Map<string, { period: string; price: number }>();
  for (const line of lines.slice(1)) {
    const cells = line.split(',');
    const date = /^(\d{4})-(\d{2})-\d{2}$/.exec((cells[0] ?? '').trim());
    if (!date) continue;
    const period = `${date[1]}-${date[2]}`;
    const ageMonths =
      nowMonth - (Number(date[1]) * 12 + (Number(date[2]) - 1));
    if (ageMonths < 0 || ageMonths > FRED_MAX_PRICE_AGE_MONTHS) continue;
    columns.forEach((item, index) => {
      if (!item) return;
      const raw = (cells[index + 1] ?? '').trim();
      if (raw === '' || raw === '.') return;
      const price = Number(raw);
      if (!Number.isFinite(price) || price <= 0) return;
      const current = best.get(item.key);
      if (!current || period > current.period) {
        best.set(item.key, { period, price });
      }
    });
  }

  const prices: RegionalReferencePrice[] = [];
  for (const item of BLS_CATALOG) {
    const found = best.get(item.key);
    if (!found) continue;
    prices.push({
      key: item.key,
      label: item.label,
      price: Math.round(found.price * 1000) / 1000,
      unit: item.unit,
      currency: 'USD',
      period: found.period,
      seriesId: blsSeriesId(item),
    });
  }
  return prices;
}

export interface FredProviderOptions {
  fetchFn?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
  /** Delay before the single retry of a transient failure. */
  retryDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  /** Server-side plain-English diagnostics. */
  logger?: (message: string) => void;
}

export function createFredProvider(
  options: FredProviderOptions = {}
): RegionalPriceProvider {
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ?? (() => new Date());
  const sleep =
    options.sleepFn ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log =
    options.logger ??
    ((message: string) => console.warn(`[regionalPrices] ${message}`));

  async function fetchChunk(
    items: BlsCatalogItem[]
  ): Promise<RegionalReferencePrice[] | null> {
    const url =
      'https://fred.stlouisfed.org/graph/fredgraph.csv?id=' +
      items.map(blsSeriesId).join(',');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response: Response;
      try {
        response = await fetchFn(url, {
          headers: {
            'User-Agent': REFERENCE_PRICE_USER_AGENT,
            Accept: 'text/csv',
          },
          signal: AbortSignal.timeout(options.timeoutMs ?? 20000),
        });
      } catch (error) {
        if (attempt === 0) {
          log(
            `FRED request did not complete (${
              error instanceof Error ? error.name : 'unknown error'
            }); retrying once.`
          );
          await sleep(options.retryDelayMs ?? 800);
          continue;
        }
        log('FRED request did not complete after a retry.');
        return null;
      }
      if (!response.ok) {
        const transient = response.status >= 500 || response.status === 429;
        if (transient && attempt === 0) {
          log(`FRED answered HTTP ${response.status}; retrying once.`);
          await sleep(options.retryDelayMs ?? 800);
          continue;
        }
        log(`FRED answered HTTP ${response.status}.`);
        return null;
      }
      let csv: string;
      try {
        csv = await response.text();
      } catch {
        log('FRED returned an unreadable response.');
        return null;
      }
      const prices = parseFredCsv(csv, now());
      if (prices.length === 0) {
        log('FRED returned no usable prices.');
        return null;
      }
      return prices;
    }
    return null;
  }

  return {
    currency: 'USD',
    source:
      'FRED, Federal Reserve Bank of St. Louis (average retail prices from the U.S. Bureau of Labor Statistics, U.S. city average)',
    sourceUrl: 'https://fred.stlouisfed.org/',
    async fetchPrices(): Promise<RegionalReferencePrice[] | null> {
      const chunks: BlsCatalogItem[][] = [];
      for (
        let i = 0;
        i < BLS_CATALOG.length;
        i += FRED_MAX_SERIES_PER_REQUEST
      ) {
        chunks.push(BLS_CATALOG.slice(i, i + FRED_MAX_SERIES_PER_REQUEST));
      }
      // Chunks in parallel; a failed chunk still leaves the other
      // chunk's prices usable rather than failing the whole lookup.
      const results = await Promise.all(chunks.map(fetchChunk));
      const byKey = new Map<string, RegionalReferencePrice>();
      for (const prices of results) {
        for (const price of prices ?? []) byKey.set(price.key, price);
      }
      if (byKey.size === 0) return null;
      return BLS_CATALOG.map((item) => byKey.get(item.key)).filter(
        (price): price is RegionalReferencePrice => price !== undefined
      );
    },
  };
}


// ---------------------------------------------------------------------------
// WFP provider (NPR, Nepal via HDX)
// ---------------------------------------------------------------------------

/**
 * WFP food prices for Nepal, published on HDX as one bulk CSV
 * (dataset `wfp-food-prices-for-nepal`, CC BY-IGO): monthly retail
 * prices per commodity at ~25 monitored markets, in NPR per KG / L /
 * Dozen / Unit. Verified live Dec 24, 2026: 6.0 MB, 49k rows back
 * to 2001, latest month 2026-10, 24 commodities. There is no query
 * API, so the file is downloaded whole (hence the 30-day result
 * cache above) and reduced here to the median price across markets
 * for each commodity's latest month — a median, not a mean, so one
 * remote market cannot skew the suggestion. Series whose latest
 * month is over 6 months old are dropped rather than shown current.
 */
export const WFP_NEPAL_CSV_URL =
  'https://data.humdata.org/dataset/0e8b1b84-8e55-4aec-bc45-0c7d2c92d32e/resource/10bae3d7-82bf-4caf-a216-5fb4a8ff6e43/download/wfp_food_prices_npl.csv';
export const WFP_MAX_PRICE_AGE_MONTHS = 6;

interface WfpCatalogItem {
  key: string;
  label: string;
  /** Commodity name exactly as it appears in the WFP CSV. */
  commodity: string;
  /** Unit as priced in the CSV. */
  csvUnit: 'KG' | 'L' | 'Dozen' | 'Unit';
  /** Unit exposed to the client (eggs: per-unit price × 12). */
  unit: RegionalPriceUnit;
  multiplier?: number;
}

export const WFP_NEPAL_CATALOG: WfpCatalogItem[] = [
  { key: 'rice', label: 'Rice (medium grain)', commodity: 'Rice (medium grain)', csvUnit: 'KG', unit: 'kg' },
  { key: 'flour', label: 'Wheat flour', commodity: 'Wheat flour', csvUnit: 'KG', unit: 'kg' },
  { key: 'lentils', label: 'Lentils (broken)', commodity: 'Lentils (broken)', csvUnit: 'KG', unit: 'kg' },
  { key: 'chickpeas', label: 'Chickpeas', commodity: 'Chickpeas', csvUnit: 'KG', unit: 'kg' },
  { key: 'beans-black', label: 'Beans (black)', commodity: 'Beans (black)', csvUnit: 'KG', unit: 'kg' },
  { key: 'chicken', label: 'Chicken meat', commodity: 'Meat (chicken)', csvUnit: 'KG', unit: 'kg' },
  { key: 'fish', label: 'Fish', commodity: 'Fish', csvUnit: 'KG', unit: 'kg' },
  { key: 'eggs', label: 'Eggs', commodity: 'Eggs', csvUnit: 'Unit', unit: 'dozen', multiplier: 12 },
  { key: 'milk', label: 'Milk', commodity: 'Milk', csvUnit: 'L', unit: 'L' },
  { key: 'mustard-oil', label: 'Mustard oil', commodity: 'Oil (mustard)', csvUnit: 'L', unit: 'L' },
  { key: 'soybean-oil', label: 'Soybean oil', commodity: 'Oil (soybean)', csvUnit: 'L', unit: 'L' },
  { key: 'potatoes', label: 'Potatoes (red)', commodity: 'Potatoes (red)', csvUnit: 'KG', unit: 'kg' },
  { key: 'tomatoes', label: 'Tomatoes', commodity: 'Tomatoes', csvUnit: 'KG', unit: 'kg' },
  { key: 'cabbage', label: 'Cabbage', commodity: 'Cabbage', csvUnit: 'KG', unit: 'kg' },
  { key: 'carrots', label: 'Carrots', commodity: 'Carrots', csvUnit: 'KG', unit: 'kg' },
  { key: 'pumpkin', label: 'Pumpkin', commodity: 'Pumpkin', csvUnit: 'KG', unit: 'kg' },
  { key: 'mustard-leaves', label: 'Mustard leaves', commodity: 'Mustard leaves', csvUnit: 'KG', unit: 'kg' },
  { key: 'apples', label: 'Apples', commodity: 'Apples', csvUnit: 'KG', unit: 'kg' },
  { key: 'bananas', label: 'Bananas', commodity: 'Bananas', csvUnit: 'Dozen', unit: 'dozen' },
  { key: 'oranges', label: 'Oranges', commodity: 'Oranges', csvUnit: 'KG', unit: 'kg' },
  { key: 'peanuts', label: 'Peanuts', commodity: 'Peanut', csvUnit: 'KG', unit: 'kg' },
  { key: 'sugar', label: 'Sugar', commodity: 'Sugar', csvUnit: 'KG', unit: 'kg' },
  { key: 'salt', label: 'Salt', commodity: 'Salt', csvUnit: 'KG', unit: 'kg' },
];

/** Minimal CSV row splitter handling quoted fields. */
function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { cells.push(cell); cell = ''; }
    else cell += ch;
  }
  cells.push(cell);
  return cells;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/**
 * Median NPR price per catalog commodity for its latest month in a
 * WFP Nepal CSV. Only Retail NPR rows in the catalog unit count;
 * stale (>6 months), future, and unparseable rows are skipped.
 */
export function parseWfpNepalCsv(
  csv: string,
  now: Date = new Date()
): RegionalReferencePrice[] {
  const lines = csv.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length < 2) return [];
  const header = splitCsvLine(lines[0] ?? '').map((c) => c.trim());
  const col = (name: string) => header.indexOf(name);
  const [iDate, iCommodity, iUnit, iType, iCurrency, iPrice] = [
    col('date'), col('commodity'), col('unit'),
    col('pricetype'), col('currency'), col('price'),
  ];
  if ([iDate, iCommodity, iUnit, iType, iCurrency, iPrice].some((i) => i < 0)) {
    return [];
  }
  const byCommodity = new Map(WFP_NEPAL_CATALOG.map((i) => [i.commodity, i]));
  const nowMonth = now.getUTCFullYear() * 12 + now.getUTCMonth();
  // key -> latest period -> prices across markets that month
  const latest = new Map<string, { period: string; values: number[] }>();

  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const item = byCommodity.get((cells[iCommodity] ?? '').trim());
    if (!item) continue;
    if ((cells[iUnit] ?? '').trim() !== item.csvUnit) continue;
    if ((cells[iType] ?? '').trim() !== 'Retail') continue;
    if ((cells[iCurrency] ?? '').trim() !== 'NPR') continue;
    const date = /^(\d{4})-(\d{2})-\d{2}$/.exec((cells[iDate] ?? '').trim());
    if (!date) continue;
    const period = `${date[1]}-${date[2]}`;
    const age = nowMonth - (Number(date[1]) * 12 + (Number(date[2]) - 1));
    if (age < 0 || age > WFP_MAX_PRICE_AGE_MONTHS) continue;
    const price = Number(cells[iPrice]);
    if (!Number.isFinite(price) || price <= 0) continue;
    const current = latest.get(item.key);
    if (!current || period > current.period) {
      latest.set(item.key, { period, values: [price] });
    } else if (period === current.period) {
      current.values.push(price);
    }
  }

  const prices: RegionalReferencePrice[] = [];
  for (const item of WFP_NEPAL_CATALOG) {
    const found = latest.get(item.key);
    if (!found || found.values.length === 0) continue;
    prices.push({
      key: item.key,
      label: item.label,
      price: Math.round(median(found.values) * (item.multiplier ?? 1) * 100) / 100,
      unit: item.unit,
      currency: 'NPR',
      period: found.period,
      seriesId: `wfp-npl:${item.commodity}`,
    });
  }
  return prices;
}

export interface WfpProviderOptions {
  fetchFn?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
  logger?: (message: string) => void;
}

export function createWfpNepalProvider(
  options: WfpProviderOptions = {}
): RegionalPriceProvider {
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ?? (() => new Date());
  const log =
    options.logger ??
    ((message: string) => console.warn(`[regionalPrices] ${message}`));
  return {
    currency: 'NPR',
    source:
      'World Food Programme (WFP) market prices for Nepal, via HDX (median across monitored markets)',
    sourceUrl: 'https://data.humdata.org/dataset/wfp-food-prices-for-nepal',
    async fetchPrices(): Promise<RegionalReferencePrice[] | null> {
      let response: Response;
      try {
        response = await fetchFn(WFP_NEPAL_CSV_URL, {
          headers: {
            'User-Agent': REFERENCE_PRICE_USER_AGENT,
            Accept: 'text/csv',
          },
          signal: AbortSignal.timeout(options.timeoutMs ?? 60000),
        });
      } catch (error) {
        log(
          `WFP Nepal request did not complete (${
            error instanceof Error ? error.name : 'unknown error'
          }).`
        );
        return null;
      }
      if (!response.ok) {
        log(`WFP Nepal answered HTTP ${response.status}.`);
        return null;
      }
      let csv: string;
      try {
        csv = await response.text();
      } catch {
        log('WFP Nepal returned an unreadable response.');
        return null;
      }
      const prices = parseWfpNepalCsv(csv, now());
      if (prices.length === 0) {
        log('WFP Nepal returned no usable prices.');
        return null;
      }
      return prices;
    },
  };
}

// ---------------------------------------------------------------------------
// Fallback chain
// ---------------------------------------------------------------------------

/**
 * Try the primary provider, then the fallback, returning whichever
 * answered with its own source label. Only when both fail does the
 * caller show the plain "not available" fallback.
 */
export function createFallbackRegionalPriceProvider(
  primary: RegionalPriceProvider,
  fallback: RegionalPriceProvider,
  options: { logger?: (message: string) => void } = {}
): RegionalPriceProvider {
  const log =
    options.logger ??
    ((message: string) => console.warn(`[regionalPrices] ${message}`));

  async function tryProvider(
    provider: RegionalPriceProvider
  ): Promise<RegionalPriceFetchResult | null> {
    try {
      return normalizeFetchResult(provider, await provider.fetchPrices());
    } catch (error) {
      log(
        `${provider.source} failed (${
          error instanceof Error ? error.name : 'unknown error'
        }).`
      );
      return null;
    }
  }

  return {
    currency: primary.currency,
    source: primary.source,
    sourceUrl: primary.sourceUrl,
    async fetchPrices(): Promise<RegionalPriceFetchResult | null> {
      const first = await tryProvider(primary);
      if (first) return first;
      log(
        `Primary reference-price source unavailable; trying fallback (${fallback.source}).`
      );
      return tryProvider(fallback);
    },
  };
}

/**
 * Register the built-in providers: USD from BLS, falling back to
 * FRED's mirror of the same series when BLS cannot be reached;
 * NPR from WFP market prices for Nepal via HDX. The BLS key is
 * optional and read from the server environment only; without it
 * the no-key BLS API is used. FRED and WFP/HDX need no key.
 */
export function registerDefaultRegionalPriceProviders(
  apiKey: string | undefined = process.env.BLS_API_KEY
): void {
  registerRegionalPriceProvider(
    createFallbackRegionalPriceProvider(
      createBlsProvider({ apiKey: apiKey || undefined }),
      createFredProvider()
    )
  );
  registerRegionalPriceProvider(createWfpNepalProvider());
}
