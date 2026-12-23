import { describe, it, expect, beforeEach } from 'vitest';
import {
  formatGroceryPrice,
  groceryPriceTotals,
  groceryPricesStorageKey,
  loadGroceryPrices,
  parseGroceryPrice,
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

  it('saves and loads prices per list in localStorage', () => {
    saveGroceryPrices('list-a', { i1: 2.5, i2: 1 });
    saveGroceryPrices('list-b', { i1: 9 });
    expect(loadGroceryPrices('list-a')).toEqual({ i1: 2.5, i2: 1 });
    expect(loadGroceryPrices('list-b')).toEqual({ i1: 9 });
    expect(loadGroceryPrices('list-c')).toEqual({});
    localStorage.setItem(groceryPricesStorageKey('bad'), 'not json');
    expect(loadGroceryPrices('bad')).toEqual({});
    localStorage.setItem(
      groceryPricesStorageKey('mixed'),
      JSON.stringify({ ok: 1.234, neg: -2, text: '3' })
    );
    expect(loadGroceryPrices('mixed')).toEqual({ ok: 1.23 });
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
