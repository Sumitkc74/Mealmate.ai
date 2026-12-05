import { describe, it, expect } from 'vitest';
import {
  canonicalIngredientName,
  ingredientsMatch,
  deductFromPantry,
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

  it('removes whole item when quantities are not comparable', () => {
    const next = deductFromPantry(pantry, [
      { pantryIndex: 2, recipeQuantity: 1, recipeUnit: 'tsp' },
    ]);
    expect(next.map((i) => i.ingredient)).toEqual(['eggs', 'rice']);
  });
});
