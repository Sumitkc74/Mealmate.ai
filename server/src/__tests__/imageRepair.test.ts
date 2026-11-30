import { promises as fs } from 'node:fs';
import path from 'node:path';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { Recipe } from '../models/Recipe';
import { IMAGE_CACHE_DIR } from '../services/imageCache';
import { repairLegacyRecipeImages } from '../services/imageRepair';

const MISSING_FILE = '7cef9ed1c496220b74550505.jpg';
const PRESENT_FILE = '8811a666951d6c570a709838.jpg';

describe('repairLegacyRecipeImages', () => {
  beforeAll(async () => {
    await connectInMemoryDB();
    await Recipe.syncIndexes();
    await fs.mkdir(IMAGE_CACHE_DIR, { recursive: true });
    // The "present" fixture really exists on disk, like a cache file that
    // survived a deploy; the "missing" one does not.
    await fs.writeFile(path.join(IMAGE_CACHE_DIR, PRESENT_FILE), Buffer.from('fake-jpeg'));
  });

  afterEach(async () => {
    await clearDB();
  });

  afterAll(async () => {
    await fs.rm(path.join(IMAGE_CACHE_DIR, PRESENT_FILE), { force: true });
    await disconnectInMemoryDB();
  });

  it('rewrites only missing-file legacy URLs and leaves the rest alone', async () => {
    const missing = await Recipe.create({
      title: 'Lemon Garlic Salmon',
      cuisine: 'american',
      ingredients: [
        { name: 'salmon', quantity: 200, unit: 'g' },
        { name: 'lemon', quantity: 1 },
      ],
      instructions: ['Cook the salmon.', 'Serve with lemon.'],
      prepTime: 5,
      cookTime: 15,
      servings: 2,
      imageUrl: `/static/recipe-images/${MISSING_FILE}`,
      imageSource: undefined,
      source: 'ai-generated',
    });
    const present = await Recipe.create({
      title: 'Chicken Tikka Masala',
      ingredients: [{ name: 'chicken', quantity: 300, unit: 'g' }],
      instructions: ['Cook.'],
      prepTime: 10,
      cookTime: 20,
      servings: 2,
      imageUrl: `/static/recipe-images/${PRESENT_FILE}`,
      source: 'ai-generated',
    });
    const remote = await Recipe.create({
      title: 'Momo',
      ingredients: [{ name: 'flour', quantity: 200, unit: 'g' }],
      instructions: ['Steam.'],
      prepTime: 10,
      cookTime: 20,
      servings: 2,
      imageUrl: 'https://image.pollinations.ai/prompt/Momo',
      imageSource: 'pollinations',
      source: 'ai-generated',
    });
    const oddName = await Recipe.create({
      title: 'Odd Soup',
      ingredients: [{ name: 'water', quantity: 500, unit: 'ml' }],
      instructions: ['Boil.'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      imageUrl: '/static/recipe-images/abc.jpg',
      source: 'ai-generated',
    });

    const result = await repairLegacyRecipeImages();
    expect(result).toEqual({ checked: 3, repaired: 1, skipped: 2 });

    const fixed = await Recipe.findById(missing._id).lean();
    expect(fixed?.imageUrl).toContain('https://image.pollinations.ai/prompt/Lemon%20Garlic%20Salmon');
    expect(fixed?.imageUrl).toContain('width=600&height=400&nologo=true&seed=');
    expect(fixed?.imageSource).toBe('pollinations');

    expect((await Recipe.findById(present._id).lean())?.imageUrl).toBe(
      `/static/recipe-images/${PRESENT_FILE}`
    );
    expect((await Recipe.findById(remote._id).lean())?.imageUrl).toBe(
      'https://image.pollinations.ai/prompt/Momo'
    );
    expect((await Recipe.findById(oddName._id).lean())?.imageUrl).toBe(
      '/static/recipe-images/abc.jpg'
    );

    // Idempotent: the rewritten recipe no longer matches the legacy
    // prefix, so a second run repairs nothing.
    const again = await repairLegacyRecipeImages();
    expect(again).toEqual({ checked: 2, repaired: 0, skipped: 2 });
  });
});
