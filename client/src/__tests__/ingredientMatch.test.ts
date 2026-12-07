import { describe, it, expect } from 'vitest';
import {
  canonicalIngredientName,
  ingredientsMatch,
  deductFromPantry,
  normalizeUnit,
  parsePantryQuantity,
} from '@/lib/ingredientMatch';

describe('canonicalIngredientName / ingredientsMatch', () => {
  it('never substring-matches distinct foods', () => {
    expect(ingredientsMatch('egg', 'eggplant')).toBe(false);
    expect(ingredientsMatch('butter', 'peanut butter')).toBe(false);
    expect(ingredientsMatch('milk', 'coconut milk')).toBe(false);
    expect(ingredientsMatch('onion', 'green onion')).toBe(false);
  });

  it('matches plurals, descriptors and aliases like grocery canonicalization', () => {
    expect(ingredientsMatch('Eggs', 'egg')).toBe(true);
    expect(ingredientsMatch('fresh chopped cilantro', 'cilantro')).toBe(true);
    expect(ingredientsMatch('chicken breast', 'chicken')).toBe(true);
    expect(ingredientsMatch('scallions', 'green onion')).toBe(true);
    expect(canonicalIngredientName('Tomatoes')).toBe('tomato');
  });
});

describe('deductFromPantry', () => {
  const pantry = [
    { ingredient: 'eggs', quantity: '12', unit: 'pcs' },
    { ingredient: 'rice', quantity: '500', unit: 'g' },
    { ingredient: 'salt' },
  ];

  it('deducts only the recipe quantity when units match', () => {
    const next = deductFromPantry(pantry, [
      { pantryIndex: 0, recipeQuantity: 2, recipeUnit: 'pcs' },
    ]);
    expect(next[0]).toEqual(expect.objectContaining({ ingredient: 'eggs', quantity: '10' }));
    expect(next).toHaveLength(3);
  });

  it('removes the item when the recipe uses it all up', () => {
    const next = deductFromPantry(pantry, [
      { pantryIndex: 1, recipeQuantity: 600, recipeUnit: 'g' },
    ]);
    expect(next.map((i) => i.ingredient)).toEqual(['eggs', 'salt']);
  });

  it('removes whole item when the pantry quantity is unknown', () => {
    const next = deductFromPantry(pantry, [
      { pantryIndex: 2, recipeQuantity: 1, recipeUnit: 'tsp' },
    ]);
    expect(next.map((i) => i.ingredient)).toEqual(['eggs', 'rice']);
  });

  it('keeps the entry when both quantities are known but units are incomparable', () => {
    const next = deductFromPantry(
      [{ ingredient: 'chicken', quantity: '2', unit: 'pcs' }],
      [{ pantryIndex: 0, recipeQuantity: 500, recipeUnit: 'g' }]
    );
    expect(next).toEqual([{ ingredient: 'chicken', quantity: '2', unit: 'pcs' }]);
  });

  it('converts convertible units instead of deleting the entry', () => {
    const next = deductFromPantry(
      [{ ingredient: 'rice', quantity: '1', unit: 'kg' }],
      [{ pantryIndex: 0, recipeQuantity: 250, recipeUnit: 'g' }]
    );
    expect(next[0]?.quantity).toBe('0.75');
    expect(next[0]?.unit).toBe('kg');
  });

  it('duplicate entries share one recipe amount (no double-deduct)', () => {
    const dup = [
      { ingredient: 'eggs', quantity: '6', unit: 'pcs' },
      { ingredient: 'eggs', quantity: '6', unit: 'pcs' },
    ];
    const next = deductFromPantry(dup, [
      { pantryIndex: 0, recipeQuantity: 2, recipeUnit: 'pcs' },
      { pantryIndex: 1, recipeQuantity: 2, recipeUnit: 'pcs' },
    ]);
    // 2 eggs total come off, not 2 from each entry.
    expect(next.map((i) => i.quantity)).toEqual(['4', '6']);
    // Allocation spills to the second entry only when the first runs out.
    const spill = deductFromPantry(
      [
        { ingredient: 'eggs', quantity: '1', unit: 'pcs' },
        { ingredient: 'eggs', quantity: '6', unit: 'pcs' },
      ],
      [
        { pantryIndex: 0, recipeQuantity: 2, recipeUnit: 'pcs' },
        { pantryIndex: 1, recipeQuantity: 2, recipeUnit: 'pcs' },
      ]
    );
    expect(spill.map((i) => i.quantity)).toEqual(['5']);
  });

  it('duplicate recipe lines: comparable amounts sum, incomparable do not shadow', () => {
    // Garlic 2 cloves + 100 g against 500 g in the pantry: the gram
    // line deducts even though the first line is in cloves.
    const grams = deductFromPantry(
      [{ ingredient: 'garlic', quantity: '500', unit: 'g' }],
      [
        {
          pantryIndex: 0,
          recipeAmounts: [
            { quantity: 2, unit: 'cloves' },
            { quantity: 100, unit: 'g' },
          ],
        },
      ]
    );
    expect(grams[0]?.quantity).toBe('400');
    // Same lines against cloves: only the clove line deducts.
    const cloves = deductFromPantry(
      [{ ingredient: 'garlic', quantity: '10', unit: 'cloves' }],
      [
        {
          pantryIndex: 0,
          recipeAmounts: [
            { quantity: 2, unit: 'cloves' },
            { quantity: 100, unit: 'g' },
          ],
        },
      ]
    );
    expect(cloves[0]?.quantity).toBe('8');
    // Convertible duplicates sum in base units (500 g + 0.25 kg).
    const summed = deductFromPantry(
      [{ ingredient: 'rice', quantity: '1', unit: 'kg' }],
      [
        {
          pantryIndex: 0,
          recipeAmounts: [
            { quantity: 500, unit: 'g' },
            { quantity: 0.25, unit: 'kg' },
          ],
        },
      ]
    );
    expect(summed[0]?.quantity).toBe('0.25');
    // No comparable amount at all: entry kept unchanged.
    const kept = deductFromPantry(
      [{ ingredient: 'chicken', quantity: '2', unit: 'pcs' }],
      [
        {
          pantryIndex: 0,
          recipeAmounts: [
            { quantity: 500, unit: 'g' },
            { quantity: 1, unit: 'cup' },
          ],
        },
      ]
    );
    expect(kept).toEqual([{ ingredient: 'chicken', quantity: '2', unit: 'pcs' }]);
  });

  it('parses fraction quantities and folds count-unit aliases', () => {
    expect(parsePantryQuantity('1/2')).toBe(0.5);
    expect(parsePantryQuantity('1 1/2')).toBe(1.5);
    expect(normalizeUnit('bunches')).toBe(normalizeUnit('bunch'));
    expect(normalizeUnit('boxes')).toBe(normalizeUnit('box'));
    expect(normalizeUnit('loaves')).toBe(normalizeUnit('loaf'));
    const next = deductFromPantry(
      [{ ingredient: 'milk', quantity: '1/2', unit: 'cup' }],
      [{ pantryIndex: 0, recipeQuantity: 60, recipeUnit: 'ml' }]
    );
    expect(next[0]?.quantity).toBe('0.25');
  });
});
