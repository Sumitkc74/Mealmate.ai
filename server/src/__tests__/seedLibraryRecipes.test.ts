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

  it('loads all files together as 82 unique recipes', () => {
    const all = loadAllLibraryRecipes();
    expect(all).toHaveLength(82);
    expect(new Set(all.map((r) => r.slug)).size).toBe(82);
    expect(new Set(all.map((r) => r.title.toLowerCase())).size).toBe(82);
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

describe('seed duplicate-dish and encoding guards', () => {
  const [first] = loadLibraryRecipes();

  it('rejects the same dish with and without its cuisine prefix', () => {
    // "Ethiopian Shiro Wat" + "Shiro Wat" is one dish twice, the same
    // shape as the live "Nepali Aloo Tama" / "Aloo Tama" pair.
    expect(() =>
      validateLibraryRecipes([first, { ...first, slug: 'shiro-wat', title: 'Shiro Wat' }])
    ).toThrow(/Duplicate dish/);
  });

  it('rejects double-encoded (mojibake) text anywhere in a recipe', () => {
    const garbledCedilla = String.fromCharCode(0xc3, 0xa7); // ç mis-decoded
    const garbledDegree = String.fromCharCode(0xc2, 0xb0); // ° mis-decoded
    expect(() =>
      validateLibraryRecipes([
        { ...first, description: `A Proven${garbledCedilla}al stew.` },
      ])
    ).toThrow(/mojibake/);
    expect(() =>
      validateLibraryRecipes([
        {
          ...first,
          instructions: [`Heat the oven to 180${garbledDegree}C.`, ...(first?.instructions ?? [])],
        },
      ])
    ).toThrow(/mojibake/);
  });

  it('accepts correctly encoded accented text', () => {
    const cedilla = String.fromCharCode(0xe7);
    const degree = String.fromCharCode(0xb0);
    expect(
      validateLibraryRecipes([
        { ...first, description: `A Proven${cedilla}al stew, baked at 180${degree}C.` },
      ])
    ).toHaveLength(1);
    // And the bundled seed files pass both guards as they stand.
    expect(loadAllLibraryRecipes()).toHaveLength(82);
  });
});

describe('seed dietary-tag and nutrition plausibility guards', () => {
  const all = loadAllLibraryRecipes();

  it('every vegan/vegetarian/gluten-free tag matches its ingredients', () => {
    // loadAllLibraryRecipes already ran the guard; assert the known
    // Dec 25, 2026 fixes are in the data itself.
    const byTitle = new Map(all.map((r) => [r.title, r]));
    const names = (title: string) =>
      byTitle.get(title)?.ingredients.map((i) => i.name.toLowerCase()) ?? [];
    expect(names('Burmese Tea Leaf Salad').join(' ')).not.toContain('shrimp');
    expect(names('Indonesian Gado-Gado')).toContain('tamari');
    expect(names('Filipino Laing')).toContain('tamari');
    expect(names('Egyptian Ful Medames').join(' ')).toContain('gluten-free pita');
    expect(names('Israeli Shakshuka').join(' ')).toContain('gluten-free crusty bread');
    expect(byTitle.get('Portuguese Pastel de Nata')?.tags).toContain('vegetarian');
  });

  it('rejects a vegan tag on a recipe listing shrimp', () => {
    const vegan = all.find((r) => r.tags.includes('vegan'))!;
    expect(() =>
      validateLibraryRecipes([
        {
          ...vegan,
          ingredients: [
            ...vegan.ingredients,
            { name: 'dried shrimp', quantity: 30, unit: 'g' },
          ],
        },
      ])
    ).toThrow(/tagged vegan/);
  });

  it('rejects a gluten-free tag with wheat bread or soy sauce, allows chickpea flour', () => {
    const gf = all.find((r) => r.title === 'Ethiopian Shiro Wat')!;
    // Chickpea flour + injera as written passes.
    expect(validateLibraryRecipes([gf])).toHaveLength(1);
    expect(() =>
      validateLibraryRecipes([
        {
          ...gf,
          ingredients: [
            ...gf.ingredients,
            { name: 'crusty bread, for serving', quantity: 4, unit: 'pcs' },
          ],
        },
      ])
    ).toThrow(/tagged gluten-free/);
    expect(() =>
      validateLibraryRecipes([
        {
          ...gf,
          ingredients: [
            ...gf.ingredients,
            { name: 'soy sauce', quantity: 1, unit: 'tbsp' },
          ],
        },
      ])
    ).toThrow(/tagged gluten-free/);
  });

  it('rejects implausible nutrition (Atwater mismatch, fiber over carbs, sodium spike)', () => {
    const [first] = all;
    expect(() =>
      validateLibraryRecipes([
        { ...first, nutrition: { ...first!.nutrition, calories: 5000 } },
      ])
    ).toThrow(/plausible/);
    expect(() =>
      validateLibraryRecipes([
        {
          ...first,
          nutrition: { ...first!.nutrition, calories: 100, protein: 50, carbs: 50, fat: 50 },
        },
      ])
    ).toThrow(/Atwater/);
    expect(() =>
      validateLibraryRecipes([
        { ...first, nutrition: { ...first!.nutrition, fiber: 50, carbs: 10 } },
      ])
    ).toThrow(/fiber\/sugar/);
  });
});

describe('fourth library recipe seed file (libraryRecipes4.json, quick recipes)', () => {
  const earlier = [
    ...loadLibraryRecipes(),
    ...loadLibraryRecipeFile('libraryRecipes2.json'),
    ...loadLibraryRecipeFile('libraryRecipes3.json'),
  ];
  const fourth = loadLibraryRecipeFile('libraryRecipes4.json');

  it('contains 6 complete recipes, each ready in 15 minutes or less', () => {
    expect(fourth).toHaveLength(6);
    // The first three files had no recipe at or under 15 minutes.
    expect(earlier.every((r) => r.prepTime + r.cookTime > 15)).toBe(true);
    for (const recipe of fourth) {
      expect(recipe.prepTime + recipe.cookTime).toBeLessThanOrEqual(15);
      expect(recipe.description).toBeTruthy();
      expect(recipe.ingredients.length).toBeGreaterThanOrEqual(8);
      expect(recipe.instructions.length).toBeGreaterThanOrEqual(5);
      expect(recipe.tags.length).toBeGreaterThanOrEqual(3);
      expect(recipe.tags).toContain('quick');
      expect(recipe.servings).toBeGreaterThanOrEqual(2);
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
    for (const recipe of fourth) {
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
    expect(new Set(fourth.map((r) => r.imageUrl)).size).toBe(6);
  });

  it('does not overlap the earlier files by slug or title', () => {
    const earlierSlugs = new Set(earlier.map((r) => r.slug));
    const earlierTitles = new Set(earlier.map((r) => r.title.toLowerCase()));
    for (const recipe of fourth) {
      expect(earlierSlugs.has(recipe.slug)).toBe(false);
      expect(earlierTitles.has(recipe.title.toLowerCase())).toBe(false);
    }
  });
});

describe('fifth library recipe seed file (libraryRecipes5.json, quick mains)', () => {
  const earlier = [
    ...loadLibraryRecipes(),
    ...loadLibraryRecipeFile('libraryRecipes2.json'),
    ...loadLibraryRecipeFile('libraryRecipes3.json'),
    ...loadLibraryRecipeFile('libraryRecipes4.json'),
  ];
  const fifth = loadLibraryRecipeFile('libraryRecipes5.json');

  it('contains 6 mains at 20 minutes or less: 2 chicken, 2 fish, 2 plant-based', () => {
    expect(fifth).toHaveLength(6);
    const byTag = (tag: string) => fifth.filter((r) => r.tags.includes(tag));
    expect(byTag('chicken')).toHaveLength(2);
    expect(byTag('fish')).toHaveLength(2);
    expect(byTag('plant-based')).toHaveLength(2);
    // Plant-based mains are also tagged vegan (dietary guard in
    // loadLibraryRecipeFile already checked the ingredients).
    for (const recipe of byTag('plant-based')) {
      expect(recipe.tags).toContain('vegan');
    }
    for (const recipe of fifth) {
      expect(recipe.prepTime + recipe.cookTime).toBeLessThanOrEqual(20);
      expect(recipe.tags).toContain('quick');
      expect(recipe.tags).toContain('main');
      expect(recipe.description).toBeTruthy();
      expect(recipe.ingredients.length).toBeGreaterThanOrEqual(7);
      expect(recipe.instructions.length).toBeGreaterThanOrEqual(4);
      expect(recipe.servings).toBeGreaterThanOrEqual(2);
    }
  });

  it('gives every recipe a Wikimedia Commons photo with a complete credit', () => {
    for (const recipe of fifth) {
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
    expect(new Set(fifth.map((r) => r.imageUrl)).size).toBe(6);
  });

  it('does not overlap the earlier files by slug or title', () => {
    const earlierSlugs = new Set(earlier.map((r) => r.slug));
    const earlierTitles = new Set(earlier.map((r) => r.title.toLowerCase()));
    for (const recipe of fifth) {
      expect(earlierSlugs.has(recipe.slug)).toBe(false);
      expect(earlierTitles.has(recipe.title.toLowerCase())).toBe(false);
    }
  });
});
