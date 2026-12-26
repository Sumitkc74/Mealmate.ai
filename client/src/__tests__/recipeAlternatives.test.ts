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
      'Takes about 60 minutes in total (over your 30-minute limit)',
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

describe('rankRecipeAlternatives screening and degree ranking', () => {
  it('screens out recipes with no real connection to the search words', () => {
    const ranked = rankRecipeAlternatives(
      [
        recipe('risotto', {
          title: 'Mushroom Risotto',
          ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
        }),
        // No mushroom/rice anywhere: unrelated, however the old list
        // would have padded the alternatives with it.
        recipe('stew', { title: 'Beef Stew', ingredients: [{ name: 'beef' }] }),
        // Description-only mention is not a connection.
        recipe('described', {
          title: 'Garden Salad',
          description: 'Serve with mushroom rice on the side.',
          ingredients: [{ name: 'lettuce' }],
        }),
      ],
      { query: 'creamy mushroom rice' }
    );
    expect(ranked.map((r) => r.recipe.id)).toEqual(['risotto']);
  });

  it('never offers an ingredient the search words excluded', () => {
    const recipes = [
      recipe('mushroom', {
        title: 'Mushroom Rice',
        ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
      }),
      recipe('plain', { title: 'Herb Rice', ingredients: [{ name: 'rice' }, { name: 'parsley' }] }),
    ];
    for (const query of ['rice no mushroom', 'rice without mushroom', 'mushroom-free rice']) {
      const ranked = rankRecipeAlternatives(recipes, { query });
      expect(ranked.map((r) => r.recipe.id)).toEqual(['plain']);
    }
  });

  it('screens explicitly other-meal-tagged recipes, keeps untagged as a labelled miss', () => {
    const recipes = [
      recipe('breakfast', { title: 'Rice Pancakes', tags: ['breakfast'], ingredients: [{ name: 'rice' }] }),
      recipe('dinner', { title: 'Rice Pancakes', tags: ['dinner'], ingredients: [{ name: 'rice' }] }),
      recipe('untagged', { title: 'Rice Pancakes', tags: [], ingredients: [{ name: 'rice' }] }),
    ];
    // Selected filter and meal named in the search words both screen.
    for (const options of [
      { query: 'rice pancakes', mealType: 'breakfast' },
      { query: 'breakfast rice pancakes' },
    ]) {
      const ranked = rankRecipeAlternatives(recipes, options);
      expect(ranked.map((r) => r.recipe.id)).toEqual(['breakfast', 'untagged']);
      expect(ranked[1]!.relaxed.map((r) => r.key)).toContain('meal-type');
    }
  });

  it('ranks by degree of time violation, not just over/under', () => {
    const ranked = rankRecipeAlternatives(
      [
        recipe('way-over', {
          title: 'Mushroom Rice', prepTime: 30, cookTime: 150,
          ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
        }),
        recipe('just-over', {
          title: 'Mushroom Rice', prepTime: 10, cookTime: 25,
          ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
        }),
        recipe('within', {
          title: 'Mushroom Rice', prepTime: 10, cookTime: 15,
          ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
        }),
      ],
      { query: 'mushroom rice', maxTotalMinutes: 30 }
    );
    expect(ranked.map((r) => r.recipe.id)).toEqual(['within', 'just-over', 'way-over']);
    expect(ranked[0]!.violation).toBe(0);
    expect(ranked[1]!.relaxed[0]!.degree).toBeCloseTo(35 / 30, 2);
    expect(ranked[2]!.relaxed[0]!.degree).toBe(6);
    expect(ranked[2]!.violation).toBeGreaterThan(ranked[1]!.violation);
    expect(ranked[2]!.relaxed[0]!.label).toContain('180 minutes');
  });

  it('a large violation outweighs higher relevance; a near miss does not', () => {
    const ranked = rankRecipeAlternatives(
      [
        recipe('relevant-but-slow', {
          title: 'Mushroom Rice Bowl', prepTime: 60, cookTime: 120,
          ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
        }),
        recipe('plain-but-quick', {
          title: 'Weeknight Bowl', prepTime: 5, cookTime: 10,
          ingredients: [{ name: 'rice' }],
        }),
      ],
      { query: 'mushroom rice bowl', maxTotalMinutes: 30 }
    );
    expect(ranked[0]!.recipe.id).toBe('plain-but-quick');
  });

  it('degrees difficulty distance and pantry-missing share', () => {
    const recipes = [
      recipe('hard', { title: 'Rice Bowl', difficulty: 'hard', ingredients: [{ name: 'rice' }] }),
      recipe('medium', { title: 'Rice Bowl', difficulty: 'medium', ingredients: [{ name: 'rice' }] }),
    ];
    const byDifficulty = rankRecipeAlternatives(recipes, {
      query: 'rice bowl', difficulty: 'easy',
    });
    expect(byDifficulty.map((r) => r.recipe.id)).toEqual(['medium', 'hard']);
    expect(byDifficulty[0]!.relaxed[0]!.degree).toBe(1);
    expect(byDifficulty[1]!.relaxed[0]!.degree).toBe(2);

    const missing = new Map([['hard', 0.9], ['medium', 0.1]]);
    const byPantry = rankRecipeAlternatives(recipes, {
      query: 'rice bowl',
      cookableOnly: true,
      isCookable: () => false,
      pantryMissingFraction: (r) => missing.get(r.id) ?? null,
    });
    expect(byPantry.map((r) => r.recipe.id)).toEqual(['medium', 'hard']);
    expect(byPantry[1]!.violation).toBeGreaterThan(byPantry[0]!.violation);
    expect(byPantry[1]!.relaxed[0]!.label).toContain('90%');
  });
});
