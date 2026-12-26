import { getApiBaseUrl } from '@/lib/api';
import {
  currencyInfo,
  formatRateEffectiveDate,
  staticRateNote,
  type SustainabilityCurrency,
} from '@/lib/sustainability';

/**
 * Live currency conversion rates from the MealMate server
 * (`GET /grocery/exchange-rates`, Frankfurter daily reference rates,
 * free/no-key). Cached in this browser for 12 hours; when the server
 * or source is unreachable, conversion falls back to MealMate's
 * built-in static approximate rates and the label says so plainly —
 * a converted amount always names its rate, source, and date.
 */

export type ExchangeCurrency = SustainabilityCurrency;

export interface ExchangeRates {
  ratesFromUsd: Record<ExchangeCurrency, number>;
  live: boolean;
  stale: boolean;
  source: string;
  sourceUrl?: string;
  /** Date the rates are for, `YYYY-MM-DD`. */
  rateDate: string;
  retrievedAt?: string;
}

export const EXCHANGE_RATES_STORAGE_KEY = 'mealmate.exchangeRates.v1';
export const EXCHANGE_RATES_CACHE_MS = 12 * 60 * 60 * 1000;

export function staticExchangeRates(): ExchangeRates {
  return {
    ratesFromUsd: {
      USD: 1,
      NPR: currencyInfo('NPR').rateFromUsd,
      EUR: currencyInfo('EUR').rateFromUsd,
    },
    live: false,
    stale: false,
    source: currencyInfo('EUR').rateSource,
    rateDate: currencyInfo('EUR').rateEffectiveDate,
  };
}

function isUsableRates(value: unknown): value is ExchangeRates {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const rates = v.ratesFromUsd as Record<string, unknown> | undefined;
  return (
    !!rates &&
    typeof rates.EUR === 'number' &&
    rates.EUR > 0.5 &&
    rates.EUR < 1.5 &&
    typeof rates.NPR === 'number' &&
    rates.NPR > 50 &&
    rates.NPR < 300 &&
    typeof v.rateDate === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(v.rateDate) &&
    typeof v.source === 'string'
  );
}

interface CachedRates {
  savedAtMs: number;
  rates: ExchangeRates;
}

function readCache(nowMs: number): ExchangeRates | null {
  try {
    const raw = localStorage.getItem(EXCHANGE_RATES_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedRates;
    if (
      typeof parsed?.savedAtMs !== 'number' ||
      nowMs - parsed.savedAtMs >= EXCHANGE_RATES_CACHE_MS ||
      !isUsableRates(parsed.rates)
    ) {
      return null;
    }
    return parsed.rates;
  } catch {
    return null;
  }
}

function writeCache(rates: ExchangeRates, nowMs: number): void {
  try {
    localStorage.setItem(
      EXCHANGE_RATES_STORAGE_KEY,
      JSON.stringify({ savedAtMs: nowMs, rates } satisfies CachedRates)
    );
  } catch {
    // Storage unavailable — rates just refetch next visit.
  }
}

/** Fetch rates; never throws — failures become the static fallback. */
export async function fetchExchangeRates(
  fetchFn: typeof fetch = fetch,
  now: Date = new Date()
): Promise<ExchangeRates> {
  const cached = readCache(now.getTime());
  if (cached) return cached;
  try {
    const response = await fetchFn(`${getApiBaseUrl()}/grocery/exchange-rates`, {
      credentials: 'include',
    });
    if (!response.ok) throw new Error('exchange rates unavailable');
    const body = (await response.json()) as { exchangeRates?: unknown };
    if (!isUsableRates(body.exchangeRates)) {
      throw new Error('exchange rates unusable');
    }
    const rates: ExchangeRates = {
      ...body.exchangeRates,
      ratesFromUsd: { ...body.exchangeRates.ratesFromUsd, USD: 1 },
      live: body.exchangeRates.live === true,
      stale: body.exchangeRates.stale === true,
    };
    // Only cache live rates; a static fallback must not pin itself
    // for 12 hours after the source recovers.
    if (rates.live) writeCache(rates, now.getTime());
    return rates;
  } catch {
    return staticExchangeRates();
  }
}

/** Convert between supported currencies at the given rates. */
export function convertWithRates(
  amount: number,
  from: ExchangeCurrency,
  to: ExchangeCurrency,
  rates: ExchangeRates
): number {
  if (from === to) return amount;
  return (amount / rates.ratesFromUsd[from]) * rates.ratesFromUsd[to];
}

function formatRate(rate: number, code: ExchangeCurrency): string {
  return code === 'NPR' ? rate.toFixed(1) : rate.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * Plain-English rate note naming rate, source, and date, e.g.
 * "Converted at 1 USD ≈ 0.8611 EUR — Frankfurter daily reference
 * rates …, rate date 25 Dec 2026." Static fallback keeps the exact
 * built-in wording (including "not a live exchange rate").
 */
export function exchangeRateNote(
  code: ExchangeCurrency,
  rates: ExchangeRates | null,
  options?: { includeRegionalNote?: boolean }
): string {
  if (!rates || !rates.live) return staticRateNote(code, options);
  if (code === 'USD') return currencyInfo(code).regionalNote;
  const note =
    `Converted at 1 USD ≈ ${formatRate(rates.ratesFromUsd[code], code)} ${code} — ` +
    `${rates.source}, rate date ${formatRateEffectiveDate(rates.rateDate)}.` +
    (rates.stale
      ? ' Showing the last rates we could load; a refresh failed.'
      : '');
  return options?.includeRegionalNote === false
    ? note
    : `${note} ${currencyInfo(code).regionalNote}`;
}
