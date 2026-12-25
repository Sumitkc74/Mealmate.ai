import { describe, it, expect } from 'vitest';
import { rankRecipeAlternatives } from '@/lib/recipeAlternatives';
import type { Recipe } from '@/types';

function recipe(id: string, overrides: Partial<Recipe> = {}): Recipe {
  return {
    id,
    slug: id,
    title: `Recipe ${id}`,
    description: '',
    ingredients: [{ name: 'salt' }],
    instructions: ['cook'],
    prepTime: 5,
    cookTime: 10,
    servings: 2,
    cuisine: 'Italian',
    tags: ['dinner'],
    difficulty: 'easy',
    ...overrides,
  };
}

describe('rankRecipeAlternatives', () => {
  it('never relaxes saved allergies or hard dietary rules', () => {
    const ranked = rankRecipeAlternatives(
      [
        recipe('safe', {
          title: 'Mushroom Rice',
          ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
        }),
        recipe('peanut', {
          title: 'Mushroom Rice Peanut Bowl',
          ingredients: [{ name: 'mushroom' }, { name: 'rice' }, { name: 'peanut' }],
        }),
        recipe('beef', {
          title: 'Mushroom Rice Beef Bowl',
          ingredients: [{ name: 'mushroom' }, { name: 'rice' }, { name: 'beef' }],
        }),
        // Implied allergen: pecorino is cheese even though the name
        // never says so.
        recipe('pecorino', {
          title: 'Mushroom Rice Pecorino',
          ingredients: [{ name: 'mushroom' }, { name: 'rice' }, { name: 'pecorino romano' }],
        }),
      ],
      {
        query: 'mushroom rice',
        savedAllergies: ['peanuts', 'dairy'],
        savedDietaryPreferences: ['vegetarian'],
      }
    );
    expect(ranked.map((r) => r.recipe.id)).toEqual(['safe']);
  });

  it('keeps hard rules named in the search words, even when unsaved', () => {
    const ranked = rankRecipeAlternatives(
      [
        recipe('veg', { title: 'Curry', ingredients: [{ name: 'lentil' }] }),
        recipe('chicken', { title: 'Chicken Curry', ingredients: [{ name: 'chicken' }] }),
      ],
      { query: 'meatless curry' }
    );
    expect(ranked.map((r) => r.recipe.id)).toEqual(['veg']);
  });

  it('labels relaxed preferences in plain English instead of dropping them silently', () => {
    const ranked = rankRecipeAlternatives(
      [
        recipe('slow-thai', {
          title: 'Mushroom Rice Soup',
          cuisine: 'Thai',
          prepTime: 20,
          cookTime: 40,
          ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
        }),
      ],
      { query: 'mushroom rice', cuisine: 'Italian', maxTotalMinutes: 30 }
    );
    expect(ranked).toHaveLength(1);
    expect(ranked[0]!.relaxed.map((r) => r.label)).toEqual([
      'Not Italian cuisine',
      'May take longer than 30 minutes in total',
    ]);
  });

  it('ranks a recipe meeting every preference above an equally relevant relaxed one', () => {
    const ranked = rankRecipeAlternatives(
      [
        recipe('thai', {
          title: 'Mushroom Rice',
          cuisine: 'Thai',
          ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
        }),
        recipe('italian', {
          title: 'Mushroom Rice',
          cuisine: 'Italian',
          ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
        }),
      ],
      { query: 'mushroom rice', cuisine: 'Italian' }
    );
    expect(ranked.map((r) => r.recipe.id)).toEqual(['italian', 'thai']);
    expect(ranked[0]!.relaxed).toEqual([]);
  });

  it('weights title matches over ingredient-only matches and ignores substrings', () => {
    const ranked = rankRecipeAlternatives(
      [
        recipe('ingredient-only', {
          title: 'Weeknight Bowl',
          ingredients: [{ name: 'rice' }],
        }),
        recipe('title', { title: 'Rice Bowl', ingredients: [{ name: 'salt' }] }),
        // "rice" inside "price" is not a match.
        recipe('substring', { title: 'Pricey Bowl', ingredients: [{ name: 'salt' }] }),
      ],
      { query: 'rice bowl' }
    );
    expect(ranked[0]!.recipe.id).toBe('title');
    expect(ranked[ranked.length - 1]!.recipe.id).toBe('substring');
    expect(ranked.find((r) => r.recipe.id === 'substring')!.relevance).toBe(10);
  });

  it('relaxes a soft diet with a label but never a selected hard diet', () => {
    const recipes = [
      recipe('plain', { title: 'Rice Bowl', ingredients: [{ name: 'rice' }] }),
      recipe('beefy', { title: 'Beef Rice Bowl', ingredients: [{ name: 'beef' }, { name: 'rice' }] }),
    ];
    const keto = rankRecipeAlternatives(recipes, { query: 'rice bowl', diet: 'keto' });
    expect(keto.map((r) => r.recipe.id)).toContain('plain');
    expect(keto.find((r) => r.recipe.id === 'plain')!.relaxed.map((r) => r.label)).toEqual([
      'Not marked keto',
    ]);
    const vegan = rankRecipeAlternatives(recipes, { query: 'rice bowl', diet: 'vegan' });
    expect(vegan.map((r) => r.recipe.id)).toEqual(['plain']);
    expect(vegan[0]!.relaxed).toEqual([]);
  });

  it('dedupes recipes and respects the limit', () => {
    const many = Array.from({ length: 10 }, (_, i) =>
      recipe(`r${i}`, { title: `Rice ${i}`, ingredients: [{ name: 'rice' }] })
    );
    const ranked = rankRecipeAlternatives([...many, many[0]!], {
      query: 'rice',
      limit: 6,
    });
    expect(ranked).toHaveLength(6);
    expect(new Set(ranked.map((r) => r.recipe.id)).size).toBe(6);
  });
});
