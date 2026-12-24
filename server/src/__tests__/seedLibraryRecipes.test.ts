import {
  loadAllLibraryRecipes,
  loadLibraryRecipeFile,
  loadLibraryRecipes,
  validateLibraryRecipes,
} from '../scripts/seedLibraryRecipes';

describe('library recipe seed data', () => {
  const recipes = loadLibraryRecipes();

  it('contains 10 complete recipes in cuisines the library did not cover', () => {
    expect(recipes).toHaveLength(10);
    expect(new Set(recipes.map((r) => r.cuisine)).size).toBe(10);
    for (const recipe of recipes) {
      expect(recipe.description).toBeTruthy();
      expect(recipe.ingredients.length).toBeGreaterThanOrEqual(8);
      expect(recipe.instructions.length).toBeGreaterThanOrEqual(5);
      expect(recipe.tags.length).toBeGreaterThanOrEqual(3);
      expect(recipe.prepTime).toBeGreaterThan(0);
      expect(recipe.cookTime).toBeGreaterThan(0);
      expect(recipe.servings).toBeGreaterThanOrEqual(4);
    }
  });

  it('gives every recipe a Wikimedia Commons photo with a complete credit', () => {
    for (const recipe of recipes) {
      const url = new URL(recipe.imageUrl);
      expect(url.protocol).toBe('https:');
      expect(url.hostname).toBe('upload.wikimedia.org');
      expect(recipe.imageCredit.title).toBeTruthy();
      expect(recipe.imageCredit.creator).toBeTruthy();
      expect(recipe.imageCredit.license).toBeTruthy();
      expect(recipe.imageCredit.licenseUrl).toMatch(/^https:\/\//);
      expect(recipe.imageCredit.sourceUrl).toMatch(
        /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/
      );
    }
  });

  it('rejects a recipe without a Wikimedia image or credit', () => {
    const [first] = recipes;
    expect(() =>
      validateLibraryRecipes([{ ...first, imageUrl: 'https://image.pollinations.ai/prompt/x' }])
    ).toThrow();
    expect(() =>
      validateLibraryRecipes([{ ...first, imageCredit: { ...first?.imageCredit, creator: '' } }])
    ).toThrow();
  });

  it('rejects duplicate slugs and ingredients without quantities', () => {
    const [first] = recipes;
    expect(() => validateLibraryRecipes([first, first])).toThrow(/Duplicate slug/);
    expect(() =>
      validateLibraryRecipes([
        {
          ...first,
          ingredients: first?.ingredients.map(({ name }) => ({ name })),
        },
      ])
    ).toThrow(/quantity and unit/);
  });
});

describe('second library recipe seed file (libraryRecipes2.json)', () => {
  const first = loadLibraryRecipes();
  const second = loadLibraryRecipeFile('libraryRecipes2.json');

  it('contains 30 complete recipes, each in a different cuisine', () => {
    expect(second).toHaveLength(30);
    expect(new Set(second.map((r) => r.cuisine)).size).toBe(30);
    for (const recipe of second) {
      expect(recipe.description).toBeTruthy();
      expect(recipe.ingredients.length).toBeGreaterThanOrEqual(8);
      expect(recipe.instructions.length).toBeGreaterThanOrEqual(5);
      expect(recipe.tags.length).toBeGreaterThanOrEqual(3);
      expect(recipe.prepTime).toBeGreaterThan(0);
      expect(recipe.cookTime).toBeGreaterThan(0);
      expect(recipe.servings).toBeGreaterThanOrEqual(4);
      for (const field of [
        'calories',
        'protein',
        'carbs',
        'fat',
        'fiber',
        'sugar',
        'sodium',
      ] as const) {
        expect(recipe.nutrition?.[field]).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('includes vegetarian, vegan, snack, drink and dessert variety', () => {
    const tags = new Set(second.flatMap((r) => r.tags));
    for (const tag of ['vegetarian', 'vegan', 'snack', 'drink', 'dessert']) {
      expect(tags.has(tag)).toBe(true);
    }
  });

  it('gives every recipe a Wikimedia Commons photo with a complete credit', () => {
    for (const recipe of second) {
      const url = new URL(recipe.imageUrl);
      expect(url.protocol).toBe('https:');
      expect(url.hostname).toBe('upload.wikimedia.org');
      expect(recipe.imageCredit.title).toBeTruthy();
      expect(recipe.imageCredit.creator).toBeTruthy();
      expect(recipe.imageCredit.license).toBeTruthy();
      expect(recipe.imageCredit.licenseUrl).toMatch(/^https:\/\//);
      expect(recipe.imageCredit.sourceUrl).toMatch(
        /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/
      );
    }
  });

  it('does not overlap the first file by slug or title', () => {
    const firstSlugs = new Set(first.map((r) => r.slug));
    const firstTitles = new Set(first.map((r) => r.title.toLowerCase()));
    for (const recipe of second) {
      expect(firstSlugs.has(recipe.slug)).toBe(false);
      expect(firstTitles.has(recipe.title.toLowerCase())).toBe(false);
    }
    expect(new Set(second.map((r) => r.slug)).size).toBe(30);
    expect(new Set(second.map((r) => r.title.toLowerCase())).size).toBe(30);
  });

  it('loads all files together as 70 unique recipes', () => {
    const all = loadAllLibraryRecipes();
    expect(all).toHaveLength(70);
    expect(new Set(all.map((r) => r.slug)).size).toBe(70);
    expect(new Set(all.map((r) => r.title.toLowerCase())).size).toBe(70);
  });
});

describe('third library recipe seed file (libraryRecipes3.json)', () => {
  const earlier = [
    ...loadLibraryRecipes(),
    ...loadLibraryRecipeFile('libraryRecipes2.json'),
  ];
  const third = loadLibraryRecipeFile('libraryRecipes3.json');

  it('contains 30 complete vegan or vegetarian international recipes', () => {
    expect(third).toHaveLength(30);
    expect(new Set(third.map((r) => r.cuisine)).size).toBe(30);
    const vegan = third.filter((r) => r.tags.includes('vegan'));
    const vegetarian = third.filter((r) => r.tags.includes('vegetarian'));
    expect(vegan.length).toBeGreaterThanOrEqual(15);
    expect(vegetarian.length).toBeGreaterThanOrEqual(8);
    for (const recipe of third) {
      expect(
        recipe.tags.includes('vegan') || recipe.tags.includes('vegetarian')
      ).toBe(true);
      expect(recipe.description).toBeTruthy();
      expect(recipe.ingredients.length).toBeGreaterThanOrEqual(8);
      expect(recipe.instructions.length).toBeGreaterThanOrEqual(5);
      expect(recipe.tags.length).toBeGreaterThanOrEqual(3);
      expect(recipe.prepTime).toBeGreaterThan(0);
      expect(recipe.cookTime).toBeGreaterThan(0);
      expect(recipe.servings).toBeGreaterThanOrEqual(4);
      for (const field of [
        'calories',
        'protein',
        'carbs',
        'fat',
        'fiber',
        'sugar',
        'sodium',
      ] as const) {
        expect(recipe.nutrition?.[field]).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('gives every recipe a Wikimedia Commons photo with a complete credit', () => {
    for (const recipe of third) {
      const url = new URL(recipe.imageUrl);
      expect(url.protocol).toBe('https:');
      expect(url.hostname).toBe('upload.wikimedia.org');
      expect(recipe.imageCredit.title).toBeTruthy();
      expect(recipe.imageCredit.creator).toBeTruthy();
      expect(recipe.imageCredit.license).toBeTruthy();
      expect(recipe.imageCredit.licenseUrl).toMatch(/^https:\/\//);
      expect(recipe.imageCredit.sourceUrl).toMatch(
        /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/
      );
    }
    // No photo is reused inside the batch.
    expect(new Set(third.map((r) => r.imageUrl)).size).toBe(30);
  });

  it('does not overlap the earlier files by slug or title', () => {
    const earlierSlugs = new Set(earlier.map((r) => r.slug));
    const earlierTitles = new Set(earlier.map((r) => r.title.toLowerCase()));
    for (const recipe of third) {
      expect(earlierSlugs.has(recipe.slug)).toBe(false);
      expect(earlierTitles.has(recipe.title.toLowerCase())).toBe(false);
    }
  });
});
