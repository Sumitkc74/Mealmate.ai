import { loadLibraryRecipes, validateLibraryRecipes } from '../scripts/seedLibraryRecipes';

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
      expect(recipe.imageCredit.sourceUrl).toMatch(/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
    }
  });

  it('rejects a recipe without a Wikimedia image or credit', () => {
    const [first] = recipes;
    expect(() =>
      validateLibraryRecipes([{ ...first, imageUrl: 'https://image.pollinations.ai/prompt/x' }])
    ).toThrow();
    expect(() =>
      validateLibraryRecipes([
        { ...first, imageCredit: { ...first?.imageCredit, creator: '' } },
      ])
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
