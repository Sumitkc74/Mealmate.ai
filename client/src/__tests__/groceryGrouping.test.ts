import { describe, it, expect } from 'vitest';
import {
  formatGroceryAmount,
  groceryAmountLabel,
  pantryAmountLabel,
} from '@/lib/groceryGrouping';
import type { GroceryItem } from '@/types';

function item(quantity: number, unit?: string): GroceryItem {
  return {
    _id: 'g',
    ingredient: 'oil',
    category: 'pantry',
    checked: false,
    quantity,
    unit,
  };
}

describe('groceryAmountLabel friendly units (display only)', () => {
  it('converts clean ml amounts to tsp, tbsp, and cups', () => {
    expect(groceryAmountLabel(item(5, 'ml'))).toBe('1 tsp');
    expect(groceryAmountLabel(item(10, 'ml'))).toBe('2 tsp');
    expect(groceryAmountLabel(item(15, 'ml'))).toBe('1 tbsp');
    expect(groceryAmountLabel(item(30, 'ml'))).toBe('2 tbsp');
    expect(groceryAmountLabel(item(120, 'ml'))).toBe('0.5 cups');
    expect(groceryAmountLabel(item(180, 'ml'))).toBe('0.75 cups');
    expect(groceryAmountLabel(item(240, 'ml'))).toBe('1 cup');
    expect(groceryAmountLabel(item(480, 'ml'))).toBe('2 cups');
  });

  it('converts 1000 ml and up to liters when clean', () => {
    expect(groceryAmountLabel(item(1000, 'ml'))).toBe('1 L');
    expect(groceryAmountLabel(item(1500, 'ml'))).toBe('1.5 L');
    expect(groceryAmountLabel(item(1234, 'ml'))).toBe('1234 ml');
  });

  it('keeps ml amounts that do not convert cleanly', () => {
    expect(groceryAmountLabel(item(7, 'ml'))).toBe('7 ml');
    expect(groceryAmountLabel(item(200, 'ml'))).toBe('200 ml');
    // Exact spoon steps still convert for any ingredient.
    expect(groceryAmountLabel(item(20, 'ml'))).toBe('4 tsp');
    expect(groceryAmountLabel(item(7.5, 'ml'))).toBe('1.5 tsp');
    expect(groceryAmountLabel(item(37.5, 'ml'))).toBe('2.5 tbsp');
  });

  it('shows spoon-measured ingredients as tbsp/tsp after portion scaling', () => {
    const sugar = { ...item(22.5, 'ml'), ingredient: 'sugar' };
    expect(groceryAmountLabel(sugar)).toBe('1.5 tbsp');
    const sesame = { ...item(3.75, 'ml'), ingredient: 'sesame seeds' };
    expect(groceryAmountLabel(sesame)).toBe('0.75 tsp');
    // Non-clean spoon amounts round to the nearest quarter, marked ~.
    expect(formatGroceryAmount(11, 'ml', 'brown sugar')).toBe('~2.25 tsp');
    expect(formatGroceryAmount(50, 'ml', 'sesame seeds')).toBe('~3.25 tbsp');
    expect(formatGroceryAmount(50, 'ml', 'milk')).toBe('50 ml');
    // Pantry split uses the same spoon display.
    expect(
      pantryAmountLabel(
        [{ required: 22.5, pantry: 7.5, remaining: 15, unit: 'ml' }],
        'sugar'
      )
    ).toBe('Need 1.5 tbsp · In pantry 1.5 tsp · Buy 1 tbsp');
  });

  it('converts 1000 g and up to kg when clean', () => {
    expect(groceryAmountLabel(item(1000, 'g'))).toBe('1 kg');
    expect(groceryAmountLabel(item(1500, 'g'))).toBe('1.5 kg');
    expect(groceryAmountLabel(item(1250, 'g'))).toBe('1.25 kg');
    expect(groceryAmountLabel(item(1234, 'g'))).toBe('1234 g');
    expect(groceryAmountLabel(item(300, 'g'))).toBe('300 g');
  });

  it('leaves other units and unitless amounts unchanged', () => {
    expect(groceryAmountLabel(item(4, 'cloves'))).toBe('4 cloves');
    expect(groceryAmountLabel(item(2, 'cups'))).toBe('2 cups');
    expect(groceryAmountLabel(item(3))).toBe('3');
  });

  it('converts each part of a merged multi-unit line', () => {
    const garlic: GroceryItem = {
      _id: 'g',
      ingredient: 'garlic',
      category: 'produce',
      checked: false,
      quantity: 5,
      unit: 'ml',
      sources: [
        { title: 'Thukpa', quantity: 4, unit: 'cloves' },
        { title: 'Sauce', quantity: 5, unit: 'ml' },
      ],
    };
    expect(groceryAmountLabel(garlic)).toBe('1 tsp + 4 cloves');
  });

  it('converts portion-scaled amounts in both portion views', () => {
    const oil: GroceryItem = {
      ...item(480, 'ml'),
      portions: 2,
      portionAmounts: [{ quantity: 240, unit: 'ml' }],
    };
    expect(groceryAmountLabel(oil, 'total')).toBe('2 cups');
    expect(groceryAmountLabel(oil, 'one')).toBe('1 cup');
  });
});

describe('pantryAmountLabel (partial pantry quantities)', () => {
  it('shows need, pantry, and buy amounts', () => {
    expect(
      pantryAmountLabel([{ required: 500, pantry: 200, remaining: 300, unit: 'g' }])
    ).toBe('Need 500 g · In pantry 200 g · Buy 300 g');
    expect(
      pantryAmountLabel([
        { required: 4, pantry: 2, remaining: 2, unit: 'cloves' },
        { required: 5, pantry: 5, remaining: 0, unit: 'ml' },
      ])
    ).toBe('Need 4 cloves + 1 tsp · In pantry 2 cloves + 1 tsp · Buy 2 cloves');
  });

  it('is empty when fully covered, unstocked, or unknown', () => {
    expect(pantryAmountLabel([{ required: 500, pantry: 500, remaining: 0, unit: 'g' }])).toBe('');
    expect(pantryAmountLabel([{ required: 500, pantry: 0, remaining: 500, unit: 'g' }])).toBe('');
    expect(pantryAmountLabel(undefined)).toBe('');
  });
});
