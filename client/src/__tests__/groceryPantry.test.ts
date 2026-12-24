import { describe, it, expect } from 'vitest';
import { assessItemsPantryWithAmounts } from '@/lib/groceryPantry';
import type { GroceryItem } from '@/types';

function line(ingredient: string, quantity: number, unit?: string): GroceryItem {
  return {
    _id: `${ingredient}-${quantity}`,
    ingredient,
    category: 'other',
    checked: false,
    quantity,
    unit,
    portions: 1,
    portionAmounts: [{ quantity, unit }],
  };
}

describe('assessItemsPantryWithAmounts (partial pantry quantities)', () => {
  it('reports required/pantry/remaining for a partly covered line', () => {
    const [chicken] = assessItemsPantryWithAmounts(
      [line('chicken', 500, 'g')],
      [{ ingredient: 'chicken', quantity: '0.2', unit: 'kg' }]
    );
    expect(chicken?.inPantry).toBe(false);
    expect(chicken?.pantryStatus).toBe('insufficient');
    expect(chicken?.pantryAmounts).toEqual([
      { required: 500, pantry: 200, remaining: 300, unit: 'g' },
    ]);
  });

  it('caps the pantry share at the requirement when fully covered', () => {
    const [rice] = assessItemsPantryWithAmounts(
      [line('rice', 500, 'g')],
      [{ ingredient: 'rice', quantity: '2', unit: 'kg' }]
    );
    expect(rice?.inPantry).toBe(true);
    expect(rice?.pantryAmounts).toEqual([{ required: 500, pantry: 500, remaining: 0, unit: 'g' }]);
  });

  it('allocates partial stock so a later line cannot reuse it', () => {
    const out = assessItemsPantryWithAmounts(
      [line('chicken', 150, 'g'), line('chicken', 80, 'g')],
      [{ ingredient: 'chicken', quantity: '100', unit: 'g' }]
    );
    expect(out.map((i) => i.inPantry)).toEqual([false, false]);
    expect(out[0]?.pantryAmounts).toEqual([
      { required: 150, pantry: 100, remaining: 50, unit: 'g' },
    ]);
    expect(out[1]?.pantryAmounts).toEqual([{ required: 80, pantry: 0, remaining: 80, unit: 'g' }]);
  });

  it('gives no split for unknown, expired-only, or incomparable stock', () => {
    const unknown = assessItemsPantryWithAmounts(
      [line('rice', 500, 'g')],
      [{ ingredient: 'rice' }]
    );
    expect(unknown[0]?.inPantry).toBe(true);
    expect(unknown[0]?.pantryAmounts).toBeUndefined();

    const expired = assessItemsPantryWithAmounts(
      [line('milk', 500, 'ml')],
      [
        {
          ingredient: 'milk',
          quantity: '1000',
          unit: 'ml',
          expiresAt: new Date(Date.now() - 1000).toISOString(),
        },
      ]
    );
    expect(expired[0]?.inPantry).toBe(false);
    expect(expired[0]?.pantryStatus).toBe('expired');
    expect(expired[0]?.pantryAmounts).toBeUndefined();

    const incomparable = assessItemsPantryWithAmounts(
      [line('chicken', 500, 'g')],
      [{ ingredient: 'chicken', quantity: '2', unit: 'pcs' }]
    );
    expect(incomparable[0]?.inPantry).toBe(true);
    expect(incomparable[0]?.pantryAmounts).toBeUndefined();
  });
});

describe('pantry quantities/expiry consistency', () => {
  const now = new Date('2026-12-24T12:00:00Z');

  it('counts only the fresh row when expired and fresh stock coexist', () => {
    const [milk] = assessItemsPantryWithAmounts(
      [line('milk', 500, 'ml')],
      [
        { ingredient: 'milk', quantity: '400', unit: 'ml', expiresAt: '2026-12-20T00:00:00Z' },
        { ingredient: 'milk', quantity: '200', unit: 'ml', expiresAt: '2026-12-30T00:00:00Z' },
      ],
      now
    );
    expect(milk?.inPantry).toBe(false);
    expect(milk?.pantryStatus).toBe('insufficient');
    expect(milk?.pantryAmounts).toEqual([
      { required: 500, pantry: 200, remaining: 300, unit: 'ml' },
    ]);
    expect(milk?.pantryPercent).toBe(40);
  });

  it('sums duplicate pantry rows across convertible units', () => {
    const [rice] = assessItemsPantryWithAmounts(
      [line('rice', 500, 'g')],
      [
        { ingredient: 'rice', quantity: '100', unit: 'g' },
        { ingredient: 'rice', quantity: '0.2', unit: 'kg' },
      ],
      now
    );
    expect(rice?.pantryAmounts).toEqual([
      { required: 500, pantry: 300, remaining: 200, unit: 'g' },
    ]);
    expect(rice?.pantryPercent).toBe(60);
  });

  it('treats stock expiring exactly now as expired, and zero quantity as no coverage', () => {
    const [milk] = assessItemsPantryWithAmounts(
      [line('milk', 500, 'ml')],
      [{ ingredient: 'milk', quantity: '1000', unit: 'ml', expiresAt: now.toISOString() }],
      now
    );
    expect(milk?.pantryStatus).toBe('expired');
    expect(milk?.pantryPercent).toBe(0);

    const [rice] = assessItemsPantryWithAmounts(
      [line('rice', 500, 'g')],
      [{ ingredient: 'rice', quantity: '0', unit: 'g' }],
      now
    );
    expect(rice?.inPantry).toBe(false);
    expect(rice?.pantryPercent).toBe(0);
    expect(rice?.pantryAmounts).toEqual([
      { required: 500, pantry: 0, remaining: 500, unit: 'g' },
    ]);
  });
});
