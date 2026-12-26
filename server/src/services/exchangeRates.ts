/**
 * Currency conversion rates (USD -> EUR / NPR) from Frankfurter
 * (https://frankfurter.dev): free, no key, no signup, daily reference
 * rates blended from central banks and other official sources
 * (including the ECB). These are daily reference rates, not live
 * market quotes — the UI labels them with source and rate date.
 *
 * Reliability rules, mirroring regionalPrices.ts:
 * - 12-hour in-memory cache (rates publish at most a few times a day).
 * - Stale-on-error: a failed refresh keeps serving the last good
 *   rates, flagged `stale`, with a 5-minute failure cache so the
 *   free source is not hammered.
 * - Cold-start fallback: MealMate's built-in static approximate
 *   rates, clearly labelled as built-in (never presented as live).
 * - Sanity bounds: an implausible rate is treated as a bad response,
 *   not shown.
 */

export type ExchangeCurrency = 'USD' | 'EUR' | 'NPR';

export interface ExchangeRatesResult {
  /** Units of each currency per 1 USD. */
  ratesFromUsd: Record<ExchangeCurrency, number>;
  /** True when the rates came from Frankfurter (fresh or stale). */
  live: boolean;
  /** True when a refresh failed and older live rates are shown. */
  stale: boolean;
  source: string;
  sourceUrl: string;
  /** Date the rates are for, `YYYY-MM-DD`. */
  rateDate: string;
  retrievedAt: string;
}

export const FRANKFURTER_SOURCE =
  'Frankfurter (daily reference rates from central banks, including the European Central Bank)';
export const FRANKFURTER_SOURCE_URL = 'https://frankfurter.dev';
export const STATIC_RATE_SOURCE =
  "MealMate's built-in approximate rate (set in the app, not a bank or live market rate)";
/** Must match the client's static rates (client/src/lib/sustainability.ts). */
export const STATIC_RATES_FROM_USD: Record<ExchangeCurrency, number> = {
  USD: 1,
  NPR: 133,
  EUR: 0.92,
};
export const STATIC_RATE_DATE = '2026-12-24';

const FRANKFURTER_URL =
  'https://api.frankfurter.dev/v2/rates?base=USD&quotes=EUR,NPR';
const CACHE_MS = 12 * 60 * 60 * 1000;
const FAILURE_CACHE_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8_000;

/** Plausible USD->quote ranges; outside means a bad response. */
const SANITY: Record<'EUR' | 'NPR', { min: number; max: number }> = {
  EUR: { min: 0.5, max: 1.5 },
  NPR: { min: 50, max: 300 },
};

type FetchFn = typeof fetch;

interface CacheEntry {
  result: ExchangeRatesResult;
  fetchedAtMs: number;
}

let cache: CacheEntry | null = null;
let lastFailureAtMs = 0;

/** Test seam: clear cache/failure state between cases. */
export function resetExchangeRatesCacheForTests(): void {
  cache = null;
  lastFailureAtMs = 0;
}

function staticFallback(now: Date): ExchangeRatesResult {
  return {
    ratesFromUsd: { ...STATIC_RATES_FROM_USD },
    live: false,
    stale: false,
    source: STATIC_RATE_SOURCE,
    sourceUrl: '',
    rateDate: STATIC_RATE_DATE,
    retrievedAt: now.toISOString(),
  };
}

/** Parse a Frankfurter v2 `/rates` array; null when unusable. */
export function parseFrankfurterRates(
  body: unknown,
  now: Date
): ExchangeRatesResult | null {
  if (!Array.isArray(body)) return null;
  const rates: Partial<Record<'EUR' | 'NPR', number>> = {};
  let rateDate = '';
  for (const row of body as Array<Record<string, unknown>>) {
    const quote = row?.quote;
    const rate = row?.rate;
    const date = row?.date;
    if (quote !== 'EUR' && quote !== 'NPR') continue;
    if (typeof rate !== 'number' || !Number.isFinite(rate)) return null;
    const bounds = SANITY[quote];
    if (rate < bounds.min || rate > bounds.max) return null;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return null;
    }
    rates[quote] = rate;
    if (date > rateDate) rateDate = date;
  }
  if (rates.EUR == null || rates.NPR == null || !rateDate) return null;
  return {
    ratesFromUsd: { USD: 1, EUR: rates.EUR, NPR: rates.NPR },
    live: true,
    stale: false,
    source: FRANKFURTER_SOURCE,
    sourceUrl: FRANKFURTER_SOURCE_URL,
    rateDate,
    retrievedAt: now.toISOString(),
  };
}

/**
 * Current rates; never throws. Fresh cache wins, then a live fetch,
 * then stale live rates, then the labelled static fallback.
 */
export async function getExchangeRates(
  fetchFn: FetchFn = fetch,
  now: Date = new Date()
): Promise<ExchangeRatesResult> {
  const nowMs = now.getTime();
  if (cache && nowMs - cache.fetchedAtMs < CACHE_MS) return cache.result;
  if (nowMs - lastFailureAtMs < FAILURE_CACHE_MS) {
    return cache ? { ...cache.result, stale: true } : staticFallback(now);
  }
  try {
    const response = await fetchFn(FRANKFURTER_URL, {
      headers: { 'User-Agent': 'MealMate/1.0 (exchange rates)' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error('exchange rates unavailable');
    const parsed = parseFrankfurterRates(await response.json(), now);
    if (!parsed) throw new Error('exchange rates unusable');
    cache = { result: parsed, fetchedAtMs: nowMs };
    return parsed;
  } catch {
    lastFailureAtMs = nowMs;
    return cache ? { ...cache.result, stale: true } : staticFallback(now);
  }
}
