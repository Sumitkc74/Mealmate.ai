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
          // Still has the named mushroom: lacking it would screen
          // the recipe out entirely, however quick it is.
          ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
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


describe('rankRecipeAlternatives mandatory ingredient + hard rules', () => {
  it('chicken dinner under 20: relaxes time, never the chicken', () => {
    const ranked = rankRecipeAlternatives(
      [
        recipe('salmon', {
          title: 'Lemon Garlic Salmon', prepTime: 7, cookTime: 15,
          ingredients: [{ name: 'salmon fillets' }, { name: 'lemon' }],
        }),
        recipe('tofu', {
          title: 'Teriyaki Tofu Rice Bowl', prepTime: 10, cookTime: 15,
          ingredients: [{ name: 'tofu' }, { name: 'rice' }],
        }),
        recipe('beef-tacos', {
          title: 'Beef Tacos', prepTime: 15, cookTime: 15,
          ingredients: [{ name: 'ground beef' }, { name: 'tortilla' }],
        }),
        recipe('mapo', {
          title: 'Chinese Mapo Tofu', prepTime: 15, cookTime: 20,
          ingredients: [{ name: 'tofu' }, { name: 'chicken or vegetable stock' }],
        }),
        recipe('souvlaki', {
          title: 'Greek Chicken Souvlaki', prepTime: 20, cookTime: 20,
          ingredients: [{ name: 'chicken breast' }, { name: 'lemon' }],
        }),
        recipe('choila', {
          title: 'Chicken Choila', prepTime: 15, cookTime: 25,
          ingredients: [{ name: 'chicken' }, { name: 'onion' }],
        }),
      ],
      { query: 'Chicken dinner in under 20 minutes' }
    );
    // No salmon/tofu/beef-taco padding, and stock-only "chicken"
    // does not count. Chicken recipes are offered with the time
    // limit relaxed and labelled, kept ingredient stated.
    expect(ranked.map((r) => r.recipe.id).sort()).toEqual(['choila', 'souvlaki']);
    for (const alt of ranked) {
      expect(alt.kept).toContain('Has chicken');
      expect(alt.relaxed.map((r) => r.key)).toContain('max-total-time');
      expect(alt.relaxed[0]!.label).toMatch(/over your 20-minute limit/);
    }
  });

  it('"under 20" labels exactly-20 as relaxed; "within 20" does not', () => {
    const recipes = [
      recipe('exact', {
        title: 'Exact Chicken Dinner', prepTime: 10, cookTime: 10,
        ingredients: [{ name: 'chicken' }, { name: 'rice' }],
      }),
      recipe('fast', {
        title: 'Fast Chicken Dinner', prepTime: 9, cookTime: 10,
        ingredients: [{ name: 'chicken' }, { name: 'rice' }],
      }),
    ];
    const under = rankRecipeAlternatives(recipes, {
      query: 'chicken dinner under 20 minutes',
    });
    const exactUnder = under.find((r) => r.recipe.id === 'exact')!;
    expect(exactUnder.relaxed).toEqual([
      {
        key: 'max-total-time',
        label: 'Takes about 20 minutes in total (not under your 20-minute limit)',
        degree: 1,
      },
    ]);
    expect(under.find((r) => r.recipe.id === 'fast')!.relaxed).toEqual([]);
    // Time kept strictly: exactly-20 is not offered at all.
    expect(
      rankRecipeAlternatives(recipes, {
        query: 'chicken dinner under 20 minutes',
        relaxable: ['cuisine'],
      }).map((r) => r.recipe.id)
    ).toEqual(['fast']);
    const within = rankRecipeAlternatives(recipes, {
      query: 'chicken dinner within 20 minutes',
    });
    expect(within.find((r) => r.recipe.id === 'exact')!.relaxed).toEqual([]);
    // An inclusive filter cap cannot widen the exclusive query cap.
    const capped = rankRecipeAlternatives(recipes, {
      query: 'chicken dinner under 20 minutes',
      maxTotalMinutes: 20,
    });
    expect(capped.find((r) => r.recipe.id === 'exact')!.relaxed.map((r) => r.key)).toEqual([
      'max-total-time',
    ]);
  });

  it('vegan dinner without soy under 5: time relaxes, vegan/no-soy never do', () => {
    const ranked = rankRecipeAlternatives(
      [
        recipe('vegan-slow', {
          title: 'Lentil Dinner Stew', prepTime: 15, cookTime: 30,
          ingredients: [{ name: 'lentils' }, { name: 'tomato' }, { name: 'onion' }],
        }),
        recipe('vegan-slower', {
          title: 'Chickpea Dinner Curry', prepTime: 10, cookTime: 40,
          ingredients: [{ name: 'chickpeas' }, { name: 'coconut milk' }],
        }),
        // Quick but contains soy (tofu/soy sauce): never offered.
        recipe('tofu-quick', {
          title: 'Tofu Dinner', prepTime: 2, cookTime: 3,
          ingredients: [{ name: 'tofu' }, { name: 'soy sauce' }],
        }),
        // Quick and soy-free but not vegan: never offered.
        recipe('egg-quick', {
          title: 'Egg Dinner', prepTime: 2, cookTime: 3,
          ingredients: [{ name: 'egg' }, { name: 'rice' }],
        }),
        recipe('honey', {
          title: 'Honey Glazed Carrot Dinner', prepTime: 5, cookTime: 20,
          ingredients: [{ name: 'carrot' }, { name: 'honey' }],
        }),
        recipe('fish-sauce', {
          title: 'Vegetable Dinner', prepTime: 5, cookTime: 20,
          ingredients: [{ name: 'broccoli' }, { name: 'fish sauce' }],
        }),
      ],
      { query: 'Vegan dinner without soy in under 5 minutes' }
    );
    expect(ranked.map((r) => r.recipe.id).sort()).toEqual([
      'vegan-slow',
      'vegan-slower',
    ]);
    for (const alt of ranked) {
      expect(alt.kept).toEqual(expect.arrayContaining(['Keeps vegan', 'Keeps soy-free']));
      expect(alt.relaxed.map((r) => r.key)).toContain('max-total-time');
      expect(alt.relaxed[0]!.label).toMatch(/over your 5-minute limit/);
    }
  });

  it('saved allergies still screen alternatives with a named ingredient', () => {
    const ranked = rankRecipeAlternatives(
      [
        recipe('peanut-chicken', {
          title: 'Peanut Chicken Dinner', prepTime: 10, cookTime: 30,
          ingredients: [{ name: 'chicken' }, { name: 'peanut' }],
        }),
        recipe('plain-chicken', {
          title: 'Herb Chicken Dinner', prepTime: 10, cookTime: 30,
          ingredients: [{ name: 'chicken' }, { name: 'parsley' }],
        }),
      ],
      { query: 'chicken dinner in under 20 minutes', savedAllergies: ['peanuts'] }
    );
    expect(ranked.map((r) => r.recipe.id)).toEqual(['plain-chicken']);
    expect(ranked[0]!.kept).toContain('Avoids your saved allergies');
  });

  it('keeps cuisine and time strictly when the user did not allow relaxing them', () => {
    const recipes = [
      recipe('thai', {
        title: 'Mushroom Rice Soup', cuisine: 'Thai',
        ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
      }),
      recipe('slow-italian', {
        title: 'Mushroom Rice Bake', cuisine: 'Italian',
        prepTime: 20, cookTime: 40,
        ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
      }),
    ];
    const options = { query: 'mushroom rice', cuisine: 'Italian', maxTotalMinutes: 30 };
    // Only time may relax: the Thai recipe is not offered at all.
    expect(
      rankRecipeAlternatives(recipes, { ...options, relaxable: ['time'] }).map(
        (r) => r.recipe.id
      )
    ).toEqual(['slow-italian']);
    // Only cuisine may relax: the slow recipe is not offered.
    expect(
      rankRecipeAlternatives(recipes, { ...options, relaxable: ['cuisine'] }).map(
        (r) => r.recipe.id
      )
    ).toEqual(['thai']);
    // Relax nothing: neither is offered.
    expect(rankRecipeAlternatives(recipes, { ...options, relaxable: [] })).toEqual([]);
  });

  it('relaxes a named main ingredient only when the user allowed it, and labels it', () => {
    const recipes = [
      recipe('salmon', {
        title: 'Salmon Dinner', ingredients: [{ name: 'salmon' }],
      }),
    ];
    // Default and time/cuisine-only: chicken was named, so no salmon.
    expect(rankRecipeAlternatives(recipes, { query: 'chicken dinner' })).toEqual([]);
    expect(
      rankRecipeAlternatives(recipes, {
        query: 'chicken dinner',
        relaxable: ['time', 'cuisine'],
      })
    ).toEqual([]);
    const ranked = rankRecipeAlternatives(recipes, {
      query: 'chicken dinner',
      relaxable: ['time', 'cuisine', 'main-ingredient'],
    });
    expect(ranked.map((r) => r.recipe.id)).toEqual(['salmon']);
    expect(ranked[0]!.relaxed.map((r) => r.label)).toEqual([
      'Does not have the main ingredient you named (chicken)',
    ]);
    expect(ranked[0]!.kept).not.toContain('Has chicken');
  });

  it('never relaxes allergies even when every relax option is allowed', () => {
    const ranked = rankRecipeAlternatives(
      [
        recipe('peanut', {
          title: 'Peanut Rice', ingredients: [{ name: 'peanut' }, { name: 'rice' }],
        }),
      ],
      {
        query: 'chicken rice',
        savedAllergies: ['peanuts'],
        relaxable: ['time', 'cuisine', 'main-ingredient'],
      }
    );
    expect(ranked).toEqual([]);
  });
});
