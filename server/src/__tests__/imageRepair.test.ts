// SSRF guard resolves hostnames before fetching; tests must not depend
// on real DNS. Every host resolves to a public address here — the
// guard's private-address blocking is covered in ssrfGuard.test.ts.
jest.mock('node:dns/promises', () => ({
  lookup: jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
}));
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { Recipe } from '../models/Recipe';
import { IMAGE_CACHE_DIR } from '../services/imageCache';
import {
  repairLegacyRecipeImages,
  normalizePollinationsImageUrls,
  stripPollinationsQuery,
} from '../services/imageRepair';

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
    // Bare prompt URL now — no query params (the param form flakily 402s
    // on Pollinations' anonymous endpoint).
    expect(fixed?.imageUrl).toBe(
      'https://image.pollinations.ai/prompt/Lemon%20Garlic%20Salmon%2C%20american%20cuisine%2C%20salmon%2C%20food%20photography%2C%20professional%20plating%2C%20top%20down%2C%20natural%20light'
    );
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

describe('stripPollinationsQuery', () => {
  it('strips the query string off a Pollinations URL and leaves the rest alone', () => {
    expect(
      stripPollinationsQuery(
        'https://image.pollinations.ai/prompt/Good%20Soup?width=600&height=400&nologo=true&seed=123'
      )
    ).toBe('https://image.pollinations.ai/prompt/Good%20Soup');
    expect(stripPollinationsQuery('https://image.pollinations.ai/prompt/Good%20Soup')).toBe(
      'https://image.pollinations.ai/prompt/Good%20Soup'
    );
    expect(stripPollinationsQuery('https://example.com/x.jpg?foo=1')).toBe(
      'https://example.com/x.jpg?foo=1'
    );
    expect(stripPollinationsQuery('not a url')).toBe('not a url');
  });
});

describe('normalizePollinationsImageUrls', () => {
  beforeAll(async () => {
    await connectInMemoryDB();
  });

  afterEach(async () => {
    await clearDB();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await disconnectInMemoryDB();
  });

  async function makeRecipe(title: string, imageUrl: string) {
    return Recipe.create({
      title,
      ingredients: [{ name: 'water', quantity: 500, unit: 'ml' }],
      instructions: ['Boil.'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      imageUrl,
      source: 'ai-generated',
    });
  }

  function mockHeads() {
    // The bare form loads for Good Soup, 402s for Bad Soup, and throws
    // for Flaky Soup — everything else loads. Records how fetch was
    // called so the test can prove the check uses GET (HEAD is not proof:
    // Pollinations answers HEAD 200 for images whose GET 402s).
    const calls: { url: string; method: string | undefined }[] = [];
    const spy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ url, method: init?.method });
      if (url.includes('Flaky%20Soup')) throw new Error('network down');
      if (url.includes('Bad%20Soup')) return { ok: false, status: 402 } as Response;
      return { ok: true, status: 200 } as Response;
    });
    return { spy, calls };
  }

  it('rewrites param URLs whose bare form loads and leaves the rest alone', async () => {
    const good = await makeRecipe(
      'Good Soup',
      'https://image.pollinations.ai/prompt/Good%20Soup?width=600&height=400&nologo=true&seed=123'
    );
    const bad = await makeRecipe(
      'Bad Soup',
      'https://image.pollinations.ai/prompt/Bad%20Soup?width=600&height=400&nologo=true&seed=456'
    );
    const flaky = await makeRecipe(
      'Flaky Soup',
      'https://image.pollinations.ai/prompt/Flaky%20Soup?width=600&height=400&nologo=true&seed=789'
    );
    const bare = await makeRecipe('Bare Soup', 'https://image.pollinations.ai/prompt/Bare%20Soup');
    const other = await makeRecipe('Other Soup', 'https://example.com/soup.jpg?foo=1');

    const { spy: fetchSpy, calls } = mockHeads();
    const result = await normalizePollinationsImageUrls();
    fetchSpy.mockRestore();
    expect(result).toEqual({ checked: 3, normalized: 1, stillBroken: 2 });
    // The check fetches with GET (default method) — never HEAD.
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.method).toBeUndefined();
      expect(call.url).not.toContain('?');
    }

    expect((await Recipe.findById(good._id).lean())?.imageUrl).toBe(
      'https://image.pollinations.ai/prompt/Good%20Soup'
    );
    expect((await Recipe.findById(good._id).lean())?.imageSource).toBe('pollinations');
    // Bare form did not load (or the check threw): original left alone.
    expect((await Recipe.findById(bad._id).lean())?.imageUrl).toContain('seed=456');
    expect((await Recipe.findById(flaky._id).lean())?.imageUrl).toContain('seed=789');
    expect((await Recipe.findById(bare._id).lean())?.imageUrl).toBe(
      'https://image.pollinations.ai/prompt/Bare%20Soup'
    );
    expect((await Recipe.findById(other._id).lean())?.imageUrl).toBe(
      'https://example.com/soup.jpg?foo=1'
    );
  });

  it('is a no-op on a second run once every param URL is normalized', async () => {
    await makeRecipe(
      'Good Soup',
      'https://image.pollinations.ai/prompt/Good%20Soup?width=600&height=400&nologo=true&seed=123'
    );
    const { spy: fetchSpy } = mockHeads();
    await normalizePollinationsImageUrls();
    const again = await normalizePollinationsImageUrls();
    fetchSpy.mockRestore();
    expect(again).toEqual({ checked: 0, normalized: 0, stillBroken: 0 });
  });

  it('does not overwrite an imageUrl changed during the check, and bumps __v on heal', async () => {
    const changing = await makeRecipe(
      'Changing Soup',
      'https://image.pollinations.ai/prompt/Changing%20Soup?seed=1'
    );
    const spy = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      await Recipe.updateOne(
        { _id: changing._id },
        { $set: { imageUrl: 'https://example.com/new.jpg' }, $inc: { __v: 1 } }
      );
      return { ok: true, status: 200 } as Response;
    });
    const result = await normalizePollinationsImageUrls();
    spy.mockRestore();
    expect(result.normalized).toBe(0);
    const stored = await Recipe.findById(changing._id).lean();
    expect(stored?.imageUrl).toBe('https://example.com/new.jpg');
  });
});
