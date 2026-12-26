import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  convertWithRates,
  exchangeRateNote,
  fetchExchangeRates,
  staticExchangeRates,
  EXCHANGE_RATES_STORAGE_KEY,
  type ExchangeRates,
} from '@/lib/exchangeRates';
import { groceryPriceTotals, groceryRateNotes } from '@/lib/groceryPrices';
import type { GroceryItem } from '@/types';

const LIVE: ExchangeRates = {
  ratesFromUsd: { USD: 1, EUR: 0.8611, NPR: 142.5 },
  live: true,
  stale: false,
  source:
    'Frankfurter (daily reference rates from central banks, including the European Central Bank)',
  sourceUrl: 'https://frankfurter.dev',
  rateDate: '2026-12-24',
};

function fetchReturning(body: unknown, ok = true) {
  return vi.fn(async () => ({
    ok,
    json: async () => body,
  })) as unknown as typeof fetch;
}

beforeEach(() => localStorage.clear());

describe('exchange rates (client)', () => {
  it('fetches live rates, caches them, and reuses the cache', async () => {
    const fetchFn = fetchReturning({ exchangeRates: LIVE });
    const first = await fetchExchangeRates(fetchFn);
    const second = await fetchExchangeRates(fetchFn);
    expect(first).toMatchObject({ live: true, rateDate: '2026-12-24' });
    expect(second.ratesFromUsd.EUR).toBe(0.8611);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(EXCHANGE_RATES_STORAGE_KEY)).toBeTruthy();
  });

  it('falls back to labelled static rates when the server is unreachable', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('down');
    }) as unknown as typeof fetch;
    const result = await fetchExchangeRates(fetchFn);
    expect(result.live).toBe(false);
    expect(result.ratesFromUsd).toEqual({ USD: 1, NPR: 133, EUR: 0.92 });
    // Static fallback is not cached, so recovery is not pinned out.
    expect(localStorage.getItem(EXCHANGE_RATES_STORAGE_KEY)).toBeNull();
  });

  it('rejects implausible server rates instead of showing them', async () => {
    const fetchFn = fetchReturning({
      exchangeRates: { ...LIVE, ratesFromUsd: { USD: 1, EUR: 99, NPR: 142.5 } },
    });
    const result = await fetchExchangeRates(fetchFn);
    expect(result.live).toBe(false);
    expect(result.ratesFromUsd.EUR).toBe(0.92);
  });

  it('converts with live rates and labels source + rate date', () => {
    expect(convertWithRates(100, 'USD', 'EUR', LIVE)).toBeCloseTo(86.11);
    expect(convertWithRates(142.5, 'NPR', 'USD', LIVE)).toBeCloseTo(1);
    const note = exchangeRateNote('EUR', LIVE, { includeRegionalNote: false });
    expect(note).toContain('1 USD ≈ 0.8611 EUR');
    expect(note).toContain('Frankfurter');
    expect(note).toContain('24 Dec 2026');
    expect(note).not.toContain('not a live exchange rate');
  });

  it('static note keeps the built-in, not-live wording', () => {
    const note = exchangeRateNote('NPR', staticExchangeRates(), {
      includeRegionalNote: false,
    });
    expect(note).toContain('1 USD ≈ 133 NPR');
    expect(note).toContain('built-in approximate');
    expect(note).toContain('not a live exchange rate');
  });

  it('grocery totals and notes use the same live rates', () => {
    const items = [
      { _id: 'a', category: 'produce' },
      { _id: 'b', category: 'produce' },
    ] as unknown as GroceryItem[];
    const prices = {
      a: { amount: 100, currency: 'USD' as const },
      b: { amount: 142.5, currency: 'NPR' as const },
    };
    const totals = groceryPriceTotals(items, prices, 'EUR', LIVE);
    // (100 + 1) USD at 0.8611 EUR/USD.
    expect(totals.total).toBeCloseTo(86.97, 2);
    expect(totals.converted).toBe(true);
    const notes = groceryRateNotes('EUR', ['USD', 'NPR'], LIVE);
    expect(notes).toHaveLength(2);
    expect(notes.join(' ')).toContain('Frankfurter');
  });
});
