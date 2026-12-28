/**
 * Search alternatives relaxation (task 15): the caller chooses which
 * non-safety preferences may relax (`relax: ['time', 'cuisine']`);
 * allergies, dietary rules and named ingredients are never
 * relaxable, even when explicitly requested.
 */
import request from 'supertest';

jest.mock('../services/aiClient', () => ({
  getRecommendations: jest.fn(),
  getSimilarRecipes: jest.fn(),
  searchRecipesByMeaning: jest.fn(),
  generateWeekPlan: jest.fn(),
  getAssistantReply: jest.fn(),
  parsePantryText: jest.fn(),
  getCapabilities: jest.fn(),
  getKnowledgeSubstitutes: jest.fn(),
  getKnowledgePairings: jest.fn(),
  getRecipeFootprint: jest.fn(),
  computeRecipeFootprints: jest.fn(),
  ragQuery: jest.fn(),
  ragSuggest: jest.fn(),
  agentChat: jest.fn(),
}));
jest.mock('../services/chatActions', () => ({ applyChatActions: jest.fn() }));

import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { Recipe } from '../models/Recipe';
import { searchRecipesByMeaning } from '../services/aiClient';
import {
  evaluateSoftConstraints,
  keptLabels,
  missesOnlyRelaxed,
  normalizeRelaxRequest,
  parseRelaxQuery,
} from '../utils/searchAlternatives';
import { keywordRank } from '../utils/semanticFallback';

const mockedSearch = searchRecipesByMeaning as jest.MockedFunction<typeof searchRecipesByMeaning>;
const app = createApp();

beforeAll(async () => {
  await connectInMemoryDB();
});
afterEach(async () => {
  await clearDB();
  jest.clearAllMocks();
});
afterAll(async () => {
  await disconnectInMemoryDB();
});

describe('normalizeRelaxRequest', () => {
  it('accepts canonical keys and aliases, de-duplicated', () => {
    expect(normalizeRelaxRequest(['time', 'max_total_time', 'Cuisine', 'tag'])).toEqual({
      applied: ['time', 'cuisine', 'tag'],
      ignored: [],
    });
    expect(normalizeRelaxRequest(undefined)).toEqual({ applied: [], ignored: [] });
    expect(normalizeRelaxRequest(['', '  '])).toEqual({ applied: [], ignored: [] });
  });

  it('never relaxes allergies or dietary rules; main-ingredient is explicit-only', () => {
    const { applied, ignored } = normalizeRelaxRequest([
      'allergies',
      'allergen',
      'dietary',
      'vegan',
      'gluten-free',
      'main-ingredient',
      'time',
    ]);
    expect(applied).toEqual(['main-ingredient', 'time']);
    expect(ignored.map((entry) => entry.key)).toEqual([
      'allergies',
      'allergen',
      'dietary',
      'vegan',
      'gluten-free',
    ]);
    for (const entry of ignored) {
      expect(entry.reason).toMatch(/never relaxed/);
    }
  });

  it('parses the client query form: ?relax=time,cuisine and ?relax=none', () => {
    expect(parseRelaxQuery('time,cuisine')).toEqual(['time', 'cuisine']);
    expect(parseRelaxQuery('none')).toEqual([]);
    expect(parseRelaxQuery(['time', 'cuisine'])).toEqual(['time', 'cuisine']);
    expect(parseRelaxQuery(undefined)).toBeUndefined();
    expect(normalizeRelaxRequest(['none'])).toEqual({ applied: [], ignored: [] });
    expect(normalizeRelaxRequest(['time,cuisine']).applied).toEqual(['time', 'cuisine']);
  });

  it('ignores unknown keys instead of guessing', () => {
    const { applied, ignored } = normalizeRelaxRequest(['price', 'time']);
    expect(applied).toEqual(['time']);
    expect(ignored).toEqual([
      { key: 'price', reason: 'This preference cannot be relaxed in search.' },
    ]);
  });
});

describe('evaluateSoftConstraints / keptLabels', () => {
  it('labels misses with degree; unknown time is a plain miss', () => {
    const slow = evaluateSoftConstraints(
      { cuisine: 'italian', difficulty: 'hard', tags: [], prepTime: 30, cookTime: 30 },
      { maxTotalMinutes: 20, cuisine: 'thai', difficulty: 'easy', tag: 'dinner' }
    );
    expect(slow.relaxed.map((entry) => entry.key)).toEqual([
      'tag',
      'difficulty',
      'cuisine',
      'time',
    ]);
    expect(slow.relaxed.find((entry) => entry.key === 'time')).toMatchObject({
      degree: 3,
      label: expect.stringContaining('60 minutes'),
    });
    expect(slow.relaxed.find((entry) => entry.key === 'difficulty')?.degree).toBe(2);
    expect(slow.violation).toBeGreaterThan(0);

    const unknown = evaluateSoftConstraints({}, { maxTotalMinutes: 20 });
    expect(unknown.relaxed).toEqual([
      {
        key: 'time',
        label: 'May take longer than 20 minutes in total',
        degree: 1,
      },
    ]);
    // A quick tag is evidence when no minutes are recorded.
    expect(evaluateSoftConstraints({ tags: ['quick'] }, { maxTotalMinutes: 20 }).relaxed).toEqual(
      []
    );
  });

  it('exactly-20 misses an exclusive "under 20" cap, meets an inclusive one', () => {
    const exact = { prepTime: 10, cookTime: 10 };
    const exclusive = evaluateSoftConstraints(exact, {
      maxTotalMinutes: 20,
      maxTotalMinutesExclusive: true,
    });
    expect(exclusive.relaxed).toEqual([
      {
        key: 'time',
        label: 'Takes about 20 minutes in total (not under your 20-minute limit)',
        degree: 1,
      },
    ]);
    expect(
      evaluateSoftConstraints(exact, { maxTotalMinutes: 20, maxTotalMinutesExclusive: false })
        .relaxed
    ).toEqual([]);
    expect(evaluateSoftConstraints(exact, { maxTotalMinutes: 20 }).relaxed).toEqual([]);
    expect(
      evaluateSoftConstraints(
        { prepTime: 9, cookTime: 10 },
        { maxTotalMinutes: 20, maxTotalMinutesExclusive: true }
      ).relaxed
    ).toEqual([]);
  });

  it('missesOnlyRelaxed requires every miss to be allowed', () => {
    const evaluation = evaluateSoftConstraints(
      { cuisine: 'italian', prepTime: 40, cookTime: 20 },
      { cuisine: 'thai', maxTotalMinutes: 20 }
    );
    expect(missesOnlyRelaxed(evaluation, ['time', 'cuisine'])).toBe(true);
    expect(missesOnlyRelaxed(evaluation, ['time'])).toBe(false);
    expect(missesOnlyRelaxed(evaluation, [])).toBe(false);
    expect(missesOnlyRelaxed({ relaxed: [], violation: 0 }, [])).toBe(true);
  });

  it('kept labels name only essential asks (soft diets are not kept)', () => {
    expect(
      keptLabels({
        allergies: ['peanut'],
        dietaryPreferences: ['vegetarian', 'keto', 'Vegetarian'],
        requiredIngredients: [['chicken']],
      })
    ).toEqual(['Has chicken', 'Keeps vegetarian', 'Avoids your saved allergies']);
    expect(keptLabels({})).toEqual([]);
  });

  it('keyword fallback relaxTime still enforces allergies and named ingredients', () => {
    const recipes = [
      { title: 'Slow Chicken Dinner', ingredients: ['chicken'], prepTime: 40, cookTime: 20 },
      {
        title: 'Quick Peanut Chicken',
        ingredients: ['chicken', 'peanut'],
        prepTime: 5,
        cookTime: 10,
      },
      { title: 'Quick Salmon Dinner', ingredients: ['salmon'], prepTime: 5, cookTime: 10 },
    ];
    const query = 'chicken dinner in under 20 minutes';
    expect(keywordRank(recipes, query, 10, { allergies: ['peanut'] })).toEqual([]);
    expect(
      keywordRank(recipes, query, 10, { allergies: ['peanut'], relaxTime: true }).map(
        (entry) => entry.recipe.title
      )
    ).toEqual(['Slow Chicken Dinner']);
    // Main ingredient relaxed explicitly: salmon may appear, peanut
    // (allergy) still never does.
    const mainRelaxed = keywordRank(recipes, query, 10, {
      allergies: ['peanut'],
      relaxMainIngredient: true,
    }).map((entry) => entry.recipe.title);
    expect(mainRelaxed).toContain('Quick Salmon Dinner');
    expect(mainRelaxed).not.toContain('Quick Peanut Chicken');
  });
});

describe('POST /api/ai/recipes/search relaxation', () => {
  const mk = (
    title: string,
    slug: string,
    cuisine: string,
    ingredients: string[],
    prepTime: number,
    cookTime: number
  ) => ({
    title,
    slug,
    cuisine,
    difficulty: 'easy' as const,
    ingredients: ingredients.map((name) => ({ name })),
    instructions: ['cook'],
    prepTime,
    cookTime,
    servings: 2,
    tags: ['dinner'],
  });

  async function seed() {
    await Recipe.create([
      mk('Quick Thai Chicken', 'quick-thai-chicken', 'thai', ['chicken breast', 'basil'], 5, 10),
      mk('Slow Thai Chicken', 'slow-thai-chicken', 'thai', ['chicken breast', 'basil'], 20, 40),
      mk(
        'Quick Italian Chicken',
        'quick-italian-chicken',
        'italian',
        ['chicken breast', 'pasta'],
        5,
        10
      ),
      mk(
        'Quick Thai Peanut Chicken',
        'peanut-chicken',
        'thai',
        ['chicken breast', 'peanut'],
        5,
        10
      ),
      mk('Quick Thai Beef', 'thai-beef', 'thai', ['beef', 'basil'], 5, 10),
    ]);
  }

  const body = {
    query: 'chicken dinner in under 20 minutes',
    cuisine: 'thai',
    allergies: ['peanut'],
    dietary_preferences: ['dairy-free'],
  };

  it('relax=[time] offers the slow match labelled; safety asks are refused', async () => {
    await seed();
    // Meaning ranking prefers the slow recipe; exact matches must
    // still come first once relaxation is in play.
    mockedSearch.mockResolvedValueOnce({
      success: true,
      count: 2,
      query: body.query,
      results: [
        {
          recipe_id: 'slow-thai-chicken',
          title: 'Slow Thai Chicken',
          score: 0.99,
          reason: 'meaning',
          matched_ingredients: [],
        },
        {
          recipe_id: 'quick-thai-chicken',
          title: 'Quick Thai Chicken',
          score: 0.5,
          reason: 'meaning',
          matched_ingredients: [],
        },
      ],
    });
    const res = await request(app)
      .post('/api/ai/recipes/search')
      .send({ ...body, relax: ['time', 'allergies', 'dietary', 'vegan'] });
    expect(res.status).toBe(200);
    expect(res.body.appliedRelax).toEqual(['time']);
    expect(res.body.ignoredRelax.map((entry: { key: string }) => entry.key)).toEqual([
      'allergies',
      'dietary',
      'vegan',
    ]);
    // Only safety-screened, cuisine-matching recipes were rankable:
    // peanut (allergy), beef (no chicken) and italian
    // (cuisine not relaxed) never reached the AI service, and the
    // allergy/dietary constraints were still sent with the request.
    const sent = mockedSearch.mock.calls[0]?.[0];
    expect((sent?.recipes as Array<{ id: string }>).map((r) => r.id).sort()).toEqual([
      'quick-thai-chicken',
      'slow-thai-chicken',
    ]);
    expect(sent?.allergies).toEqual(['peanut']);
    expect(sent?.dietary_preferences).toContain('dairy-free');

    expect(res.body.items.map((item: { title: string }) => item.title)).toEqual([
      'Quick Thai Chicken',
      'Slow Thai Chicken',
    ]);
    expect(res.body.items[0].relaxed).toEqual([]);
    expect(res.body.items[1].relaxed).toEqual([
      {
        key: 'time',
        label: 'Takes about 60 minutes in total (over your 20-minute limit)',
        degree: 3,
      },
    ]);
    expect(res.body.items[1].kept).toEqual([
      'Has chicken',
      'Keeps dairy-free',
      'Avoids your saved allergies',
    ]);
  });

  it('relax=[cuisine] keeps the time limit hard', async () => {
    await seed();
    mockedSearch.mockResolvedValueOnce({
      success: true,
      count: 2,
      query: body.query,
      results: [
        {
          recipe_id: 'quick-italian-chicken',
          title: 'Quick Italian Chicken',
          score: 0.99,
          reason: 'meaning',
          matched_ingredients: [],
        },
        {
          recipe_id: 'quick-thai-chicken',
          title: 'Quick Thai Chicken',
          score: 0.5,
          reason: 'meaning',
          matched_ingredients: [],
        },
      ],
    });
    const res = await request(app)
      .post('/api/ai/recipes/search')
      .send({ ...body, relax: ['cuisine'] });
    expect(res.status).toBe(200);
    const sent = mockedSearch.mock.calls[0]?.[0];
    expect((sent?.recipes as Array<{ id: string }>).map((r) => r.id).sort()).toEqual([
      'quick-italian-chicken',
      'quick-thai-chicken',
    ]);
    expect(res.body.items.map((item: { title: string }) => item.title)).toEqual([
      'Quick Thai Chicken',
      'Quick Italian Chicken',
    ]);
    expect(res.body.items[1].relaxed).toEqual([
      { key: 'cuisine', label: 'Not thai cuisine', degree: 1 },
    ]);
  });

  it('without relax, soft preferences screen exactly as before', async () => {
    await seed();
    mockedSearch.mockResolvedValueOnce({
      success: true,
      count: 1,
      query: body.query,
      results: [
        {
          recipe_id: 'quick-thai-chicken',
          title: 'Quick Thai Chicken',
          score: 0.9,
          reason: 'meaning',
          matched_ingredients: [],
        },
      ],
    });
    const res = await request(app).post('/api/ai/recipes/search').send(body);
    expect(res.status).toBe(200);
    const sent = mockedSearch.mock.calls[0]?.[0];
    expect((sent?.recipes as Array<{ id: string }>).map((r) => r.id)).toEqual([
      'quick-thai-chicken',
    ]);
    // Plain search payload is unchanged: no relaxation fields.
    expect(res.body.appliedRelax).toBeUndefined();
    expect(res.body.items[0].relaxed).toBeUndefined();
  });

  it('"under 20 minutes" screens exactly-20 out; relax=[time] labels it an alternative', async () => {
    await Recipe.create([
      mk('Exact Thai Chicken', 'exact-thai-chicken', 'thai', ['chicken breast', 'basil'], 10, 10),
      mk('Fast Thai Chicken', 'fast-thai-chicken', 'thai', ['chicken breast', 'basil'], 9, 10),
    ]);
    const query = 'chicken dinner under 20 minutes';
    const hit = (id: string, title: string, score: number) => ({
      recipe_id: id,
      title,
      score,
      reason: 'meaning',
      matched_ingredients: [],
    });
    // No relaxation: exactly-20 never reaches the AI service.
    mockedSearch.mockResolvedValueOnce({
      success: true,
      count: 1,
      query,
      results: [hit('fast-thai-chicken', 'Fast Thai Chicken', 0.5)],
    });
    const strict = await request(app).post('/api/ai/recipes/search').send({ query });
    expect(strict.status).toBe(200);
    expect(
      (mockedSearch.mock.calls[0]?.[0]?.recipes as Array<{ id: string }>).map((r) => r.id)
    ).toEqual(['fast-thai-chicken']);
    expect(strict.body.items.map((item: { title: string }) => item.title)).toEqual([
      'Fast Thai Chicken',
    ]);

    // Time may relax: exactly-20 is offered, labelled as missing the
    // exclusive bound, after the exact match.
    mockedSearch.mockResolvedValueOnce({
      success: true,
      count: 2,
      query,
      results: [
        hit('exact-thai-chicken', 'Exact Thai Chicken', 0.99),
        hit('fast-thai-chicken', 'Fast Thai Chicken', 0.5),
      ],
    });
    const relaxed = await request(app)
      .post('/api/ai/recipes/search')
      .send({ query, relax: ['time'] });
    expect(relaxed.status).toBe(200);
    expect(relaxed.body.items.map((item: { title: string }) => item.title)).toEqual([
      'Fast Thai Chicken',
      'Exact Thai Chicken',
    ]);
    expect(relaxed.body.items[0].relaxed).toEqual([]);
    expect(relaxed.body.items[1].relaxed).toEqual([
      {
        key: 'time',
        label: 'Takes about 20 minutes in total (not under your 20-minute limit)',
        degree: 1,
      },
    ]);

    // "within 20 minutes" is inclusive: exactly-20 is an exact match.
    mockedSearch.mockResolvedValueOnce({
      success: true,
      count: 2,
      query: 'chicken dinner within 20 minutes',
      results: [
        hit('exact-thai-chicken', 'Exact Thai Chicken', 0.99),
        hit('fast-thai-chicken', 'Fast Thai Chicken', 0.5),
      ],
    });
    const inclusive = await request(app)
      .post('/api/ai/recipes/search')
      .send({ query: 'chicken dinner within 20 minutes', relax: ['time'] });
    expect(inclusive.status).toBe(200);
    expect(inclusive.body.items.map((item: { title: string }) => item.title)).toEqual([
      'Exact Thai Chicken',
      'Fast Thai Chicken',
    ]);
    expect(inclusive.body.items[0].relaxed).toEqual([]);
  });

  it('keyword fallback honours the same relaxation and safety rules', async () => {
    await seed();
    mockedSearch.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    const res = await request(app)
      .post('/api/ai/recipes/search')
      .send({ ...body, relax: ['time', 'cuisine', 'allergies'] });
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('keyword-fallback');
    const titles = res.body.items.map((item: { title: string }) => item.title);
    expect(titles).toContain('Quick Thai Chicken');
    expect(titles).toContain('Slow Thai Chicken');
    expect(titles).toContain('Quick Italian Chicken');
    expect(titles).not.toContain('Quick Thai Peanut Chicken');
    expect(titles).not.toContain('Quick Thai Beef');
    // Exact match first; the slow alternative is labelled in the reason.
    expect(titles[0]).toBe('Quick Thai Chicken');
    const slow = res.body.items.find(
      (item: { title: string }) => item.title === 'Slow Thai Chicken'
    );
    expect(slow.searchReason).toMatch(/60 minutes/);
    expect(slow.relaxed.map((entry: { key: string }) => entry.key)).toEqual(['time']);
  });
  it('client contract: ?relax=time,cuisine plus body relax is honoured', async () => {
    await seed();
    mockedSearch.mockResolvedValueOnce({
      success: true,
      count: 3,
      query: body.query,
      results: [
        {
          recipe_id: 'slow-thai-chicken',
          title: 'Slow Thai Chicken',
          score: 0.99,
          reason: 'meaning',
          matched_ingredients: [],
        },
        {
          recipe_id: 'quick-italian-chicken',
          title: 'Quick Italian Chicken',
          score: 0.9,
          reason: 'meaning',
          matched_ingredients: [],
        },
        {
          recipe_id: 'quick-thai-chicken',
          title: 'Quick Thai Chicken',
          score: 0.5,
          reason: 'meaning',
          matched_ingredients: [],
        },
      ],
    });
    const res = await request(app)
      .post('/api/ai/recipes/search?relax=time,cuisine')
      .send({ ...body, relax: ['time', 'cuisine'] });
    expect(res.status).toBe(200);
    expect(res.body.appliedRelax).toEqual(['time', 'cuisine']);
    expect(res.body.ignoredRelax).toEqual([]);
    expect(res.body.items[0].title).toBe('Quick Thai Chicken');
    const slow = res.body.items.find(
      (item: { title: string }) => item.title === 'Slow Thai Chicken'
    );
    expect(slow.relaxed.map((entry: { key: string }) => entry.key)).toEqual(['time']);
  });

  it('client contract: ?relax=none relaxes nothing, even with a body list', async () => {
    await seed();
    mockedSearch.mockResolvedValueOnce({
      success: true,
      count: 1,
      query: body.query,
      results: [
        {
          recipe_id: 'quick-thai-chicken',
          title: 'Quick Thai Chicken',
          score: 0.9,
          reason: 'meaning',
          matched_ingredients: [],
        },
      ],
    });
    const res = await request(app)
      .post('/api/ai/recipes/search?relax=none')
      .send({ ...body, relax: ['time', 'cuisine'] });
    expect(res.status).toBe(200);
    expect(res.body.appliedRelax).toEqual([]);
    const sent = mockedSearch.mock.calls[0]?.[0];
    expect((sent?.recipes as Array<{ id: string }>).map((r) => r.id)).toEqual([
      'quick-thai-chicken',
    ]);
    expect(res.body.items[0].relaxed).toEqual([]);
  });

  it('relax=[main-ingredient] offers non-chicken labelled; allergy still screens', async () => {
    await seed();
    mockedSearch.mockResolvedValueOnce({
      success: true,
      count: 2,
      query: body.query,
      results: [
        {
          recipe_id: 'thai-beef',
          title: 'Quick Thai Beef',
          score: 0.99,
          reason: 'meaning',
          matched_ingredients: [],
        },
        {
          recipe_id: 'quick-thai-chicken',
          title: 'Quick Thai Chicken',
          score: 0.5,
          reason: 'meaning',
          matched_ingredients: [],
        },
      ],
    });
    const res = await request(app)
      .post('/api/ai/recipes/search?relax=main-ingredient,allergies,dietary')
      .send({ ...body, relax: ['main-ingredient', 'allergies', 'dietary'] });
    expect(res.status).toBe(200);
    expect(res.body.appliedRelax).toEqual(['main-ingredient']);
    expect(res.body.ignoredRelax.map((entry: { key: string }) => entry.key)).toEqual([
      'allergies',
      'dietary',
    ]);
    const sent = mockedSearch.mock.calls[0]?.[0];
    const sentIds = (sent?.recipes as Array<{ id: string }>).map((r) => r.id);
    expect(sentIds).toContain('thai-beef');
    expect(sentIds).not.toContain('peanut-chicken');
    expect(sent?.allergies).toEqual(['peanut']);
    // Exact chicken match first; beef is a labelled alternative and
    // does not claim to keep the chicken ask.
    expect(res.body.items.map((item: { title: string }) => item.title)).toEqual([
      'Quick Thai Chicken',
      'Quick Thai Beef',
    ]);
    expect(res.body.items[1].relaxed).toEqual([
      { key: 'main-ingredient', label: 'Does not have chicken', degree: 1 },
    ]);
    expect(res.body.items[1].kept).not.toContain('Has chicken');
    expect(res.body.items[1].kept).toContain('Avoids your saved allergies');
  });
});
