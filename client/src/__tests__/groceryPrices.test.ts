import { describe, it, expect, beforeEach } from 'vitest';
import {
  convertGroceryPrice,
  formatGroceryPrice,
  groceryPriceTotals,
  groceryRateNotes,
  groceryPricesStorageKey,
  loadGroceryPrices,
  parseGroceryPrice,
  saveGroceryPriceCurrency,
  saveGroceryPrices,
} from '@/lib/groceryPrices';
import type { GroceryItem } from '@/types';

function item(_id: string, category: GroceryItem['category']): GroceryItem {
  return { _id, ingredient: _id, category, checked: false };
}

describe('groceryPrices', () => {
  beforeEach(() => localStorage.clear());

  it('parses typed prices, clears on empty, rejects invalid', () => {
    expect(parseGroceryPrice('3.5')).toBe(3.5);
    expect(parseGroceryPrice('$3.999')).toBe(4);
    expect(parseGroceryPrice('0')).toBe(0);
    expect(parseGroceryPrice('  ')).toBeNull();
    expect(parseGroceryPrice('-1')).toBeUndefined();
    expect(parseGroceryPrice('abc')).toBeUndefined();
  });

  it('saves and loads prices per list, keeping each entered currency', () => {
    saveGroceryPrices('list-a', {
      i1: { amount: 2.5, currency: 'USD' },
      i2: { amount: 500, currency: 'NPR' },
    });
    saveGroceryPrices('list-b', { i1: { amount: 9, currency: 'EUR' } });
    expect(loadGroceryPrices('list-a')).toEqual({
      i1: { amount: 2.5, currency: 'USD' },
      i2: { amount: 500, currency: 'NPR' },
    });
    expect(loadGroceryPrices('list-b')).toEqual({
      i1: { amount: 9, currency: 'EUR' },
    });
    expect(loadGroceryPrices('list-c')).toEqual({});
    localStorage.setItem(groceryPricesStorageKey('bad'), 'not json');
    expect(loadGroceryPrices('bad')).toEqual({});
    localStorage.setItem(
      groceryPricesStorageKey('mixed'),
      JSON.stringify({
        ok: { amount: 1.234, currency: 'EUR' },
        neg: { amount: -2, currency: 'USD' },
        text: '3',
        badCurrency: { amount: 3, currency: 'GBP' },
      })
    );
    expect(loadGroceryPrices('mixed')).toEqual({
      ok: { amount: 1.23, currency: 'EUR' },
    });
  });

  it('labels legacy bare amounts with the list currency they were entered under', () => {
    saveGroceryPriceCurrency('legacy', 'NPR');
    localStorage.setItem(
      groceryPricesStorageKey('legacy'),
      JSON.stringify({ i1: 500 })
    );
    expect(loadGroceryPrices('legacy')).toEqual({
      i1: { amount: 500, currency: 'NPR' },
    });
  });

  it('converts totals instead of relabelling amounts', () => {
    const items = [item('i1', 'produce'), item('i2', 'dairy')];
    const prices = {
      i1: { amount: 133, currency: 'NPR' as const },
      i2: { amount: 2, currency: 'USD' as const },
    };
    const usd = groceryPriceTotals(items, prices, 'USD');
    expect(usd.total).toBe(3);
    expect(usd.converted).toBe(true);
    const npr = groceryPriceTotals(items, prices, 'NPR');
    expect(npr.total).toBe(399);
    expect(convertGroceryPrice(500, 'NPR', 'NPR')).toBe(500);
  });

  it('totals priced items with store-section subtotals', () => {
    const items = [
      item('i1', 'produce'),
      item('i2', 'produce'),
      item('i3', 'dairy'),
      item('i4', 'meat'),
    ];
    const totals = groceryPriceTotals(items, { i1: 2.5, i2: 1.25, i3: 4, gone: 99 });
    expect(totals.total).toBe(7.75);
    expect(totals.pricedCount).toBe(3);
    expect(totals.byCategory.get('produce')).toEqual({ subtotal: 3.75, pricedCount: 2 });
    expect(totals.byCategory.get('dairy')).toEqual({ subtotal: 4, pricedCount: 1 });
    expect(totals.byCategory.has('meat')).toBe(false);
    expect(formatGroceryPrice(totals.total)).toBe('$7.75');
  });
});

describe('groceryRateNotes', () => {
  it('shows rate, source and effective date for each non-USD currency involved', () => {
    const notes = groceryRateNotes('USD', ['NPR', 'EUR', 'NPR']);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain('1 USD ≈ 133 NPR');
    expect(notes[0]).toContain("MealMate's built-in approximate rate");
    expect(notes[0]).toContain('from 24 Dec 2026');
    expect(notes[0]).toContain('not a live exchange rate');
    // Grocery notes convert the user's own prices, so no
    // sustainability regional-pricing caveat.
    expect(notes[0]).not.toContain('not a Nepal price estimate');
    expect(notes[1]).toContain('1 USD ≈ 0.92 EUR');
  });

  it('is empty when everything is in USD', () => {
    expect(groceryRateNotes('USD', ['USD'])).toEqual([]);
    expect(groceryRateNotes('NPR', ['USD'])).toHaveLength(1);
  });
});
