import { describe, it, expect, vi } from 'vitest';
import {
  estimateLinePrice,
  fetchRegionalReferencePrices,
  formatPricePeriod,
  matchReferencePrice,
  regionalPriceSourceLabel,
  regionalPriceSuggestions,
  type RegionalReferencePrice,
} from '@/lib/regionalPrices';
import type { GroceryItem } from '@/types';

const prices: RegionalReferencePrice[] = [
  { key: 'rice', label: 'Rice', price: 1.1, unit: 'lb', currency: 'USD', period: '2026-11', seriesId: 'APU0000701312' },
  { key: 'eggs', label: 'Eggs', price: 2.4, unit: 'dozen', currency: 'USD', period: '2026-11', seriesId: 'APU0000708111' },
  { key: 'milk', label: 'Milk', price: 4.0, unit: 'gallon', currency: 'USD', period: '2026-11', seriesId: 'APU0000709112' },
  { key: 'chicken-breast', label: 'Chicken breast', price: 4.0, unit: 'lb', currency: 'USD', period: '2026-11', seriesId: 'APU0000FF1101' },
  { key: 'chicken-whole', label: 'Chicken, whole', price: 2.0, unit: 'lb', currency: 'USD', period: '2026-11', seriesId: 'APU0000706111' },
];

function item(ingredient: string, quantity?: number, unit?: string): GroceryItem {
  return { _id: ingredient, ingredient, quantity, unit, category: 'other', checked: false };
}

describe('regionalPrices', () => {
  it('matches ingredients by word, most specific first', () => {
    expect(matchReferencePrice('Basmati rice', prices)?.key).toBe('rice');
    expect(matchReferencePrice('Chicken breast', prices)?.key).toBe('chicken-breast');
    expect(matchReferencePrice('Chicken', prices)?.key).toBe('chicken-whole');
    expect(matchReferencePrice('Eggs', prices)?.key).toBe('eggs');
    // Look-alikes must not match.
    expect(matchReferencePrice('Eggplant', prices)).toBeNull();
    expect(matchReferencePrice('Coconut milk', prices)).toBeNull();
    expect(matchReferencePrice('Rice flour', prices)).toBeNull();
    expect(matchReferencePrice('Tofu', prices)).toBeNull();
  });

  it('estimates line prices only for convertible amounts', () => {
    const rice = prices[0]!;
    expect(estimateLinePrice(item('rice', 2, 'lb'), rice)).toBe(2.2);
    expect(estimateLinePrice(item('rice', 453.592, 'g'), rice)).toBe(1.1);
    expect(estimateLinePrice(item('rice', 1, 'kg'), rice)).toBe(2.43);
    expect(estimateLinePrice(item('rice', 2, 'cup'), rice)).toBeNull();
    expect(estimateLinePrice(item('rice'), rice)).toBeNull();
    expect(estimateLinePrice(item('eggs', 12), prices[1]!)).toBe(2.4);
    expect(estimateLinePrice(item('eggs', 6, 'pc'), prices[1]!)).toBe(1.2);
    expect(estimateLinePrice(item('milk', 1, 'l'), prices[2]!)).toBe(1.06);
  });

  it('builds suggestions for matching lines only', () => {
    const suggestions = regionalPriceSuggestions(
      [item('rice', 1, 'lb'), item('tofu', 1, 'lb'), item('milk')],
      prices
    );
    expect(suggestions.map((s) => s.item.ingredient)).toEqual(['rice', 'milk']);
    expect(suggestions[0]?.estimatedLinePrice).toBe(1.1);
    // No amount on the line: per-unit reference only, no invented total.
    expect(suggestions[1]?.estimatedLinePrice).toBeNull();
  });

  it('labels source and date in plain English', () => {
    expect(formatPricePeriod('2026-11')).toBe('November 2026');
    const label = regionalPriceSourceLabel({
      available: true,
      currency: 'USD',
      source: 'U.S. Bureau of Labor Statistics',
      retrievedAt: '2026-12-23T12:00:00.000Z',
      prices,
    });
    expect(label).toContain('Source: U.S. Bureau of Labor Statistics');
    expect(label).toContain('November 2026 prices');
    expect(label).toContain('retrieved Dec 23, 2026');
    expect(label).toContain('your store may charge more or less');
    const stale = regionalPriceSourceLabel({
      available: true,
      currency: 'USD',
      source: 'S',
      stale: true,
      prices,
    });
    expect(stale).toContain('last prices we could load');
  });

  it('fetch falls back plainly when the server cannot help', async () => {
    const failing = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const result = await fetchRegionalReferencePrices('USD', failing);
    expect(result.available).toBe(false);
    expect(result.prices).toEqual([]);
    expect(result.message).toMatch(/not available right now/);

    const ok = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        referencePrices: {
          available: false,
          currency: 'NPR',
          prices: [],
          message: 'Online reference prices for Nepal are not available yet.',
        },
      }),
    })) as unknown as typeof fetch;
    const npr = await fetchRegionalReferencePrices('NPR', ok);
    expect(npr.available).toBe(false);
    expect(npr.message).toMatch(/Nepal/);
  });
});

import { formatReferenceUnitPrice } from '@/lib/regionalPrices';

describe('NPR reference prices', () => {
  const npr: RegionalReferencePrice[] = [
    { key: 'rice', label: 'Rice (medium grain)', price: 105, unit: 'kg', currency: 'NPR', period: '2026-10', seriesId: 'wfp-npl:Rice (medium grain)' },
    { key: 'mustard-oil', label: 'Mustard oil', price: 320, unit: 'L', currency: 'NPR', period: '2026-10', seriesId: 'wfp-npl:Oil (mustard)' },
    { key: 'lentils', label: 'Lentils (broken)', price: 170, unit: 'kg', currency: 'NPR', period: '2026-10', seriesId: 'wfp-npl:Lentils (broken)' },
  ];
  it('matches and converts kg/L lines', () => {
    expect(matchReferencePrice('Basmati rice', npr)?.key).toBe('rice');
    expect(matchReferencePrice('Mustard oil', npr)?.key).toBe('mustard-oil');
    expect(matchReferencePrice('Dal', npr)?.key).toBe('lentils');
    expect(estimateLinePrice(item('rice', 500, 'g'), npr[0]!)).toBe(52.5);
    expect(estimateLinePrice(item('oil', 250, 'ml'), npr[1]!)).toBe(80);
    expect(formatReferenceUnitPrice(npr[0]!)).toBe('Rs 105.00 per kg');
  });
});
