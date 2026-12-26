/**
 * Tests for the AI proxy routes (/api/ai/*).
 *
 * The Python AI service is mocked at the aiClient module level so these tests
 * are pure unit tests of the Express layer — auth gating, validation, profile
 * fallback, hydration, error mapping.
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

jest.mock('../services/chatActions', () => ({
  applyChatActions: jest.fn(),
}));

import { createApp } from '../app';
import { applyChatActions } from '../services/chatActions';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { Recipe } from '../models/Recipe';
import {
  generateWeekPlan,
  getAssistantReply,
  getCapabilities,
  getKnowledgePairings,
  getKnowledgeSubstitutes,
  getRecipeFootprint,
  computeRecipeFootprints,
  getRecommendations,
  getSimilarRecipes,
  searchRecipesByMeaning,
  parsePantryText,
  ragQuery,
  agentChat,
} from '../services/aiClient';

const mockedRecommend = getRecommendations as jest.MockedFunction<typeof getRecommendations>;
const mockedSimilar = getSimilarRecipes as jest.MockedFunction<typeof getSimilarRecipes>;
const mockedSearch = searchRecipesByMeaning as jest.MockedFunction<typeof searchRecipesByMeaning>;
const mockedWeek = generateWeekPlan as jest.MockedFunction<typeof generateWeekPlan>;
const mockedChat = getAssistantReply as jest.MockedFunction<typeof getAssistantReply>;
const mockedParse = parsePantryText as jest.MockedFunction<typeof parsePantryText>;
const mockedCaps = getCapabilities as jest.MockedFunction<typeof getCapabilities>;
const mockedSubstitutes = getKnowledgeSubstitutes as jest.MockedFunction<
  typeof getKnowledgeSubstitutes
>;
const mockedPairings = getKnowledgePairings as jest.MockedFunction<typeof getKnowledgePairings>;
const mockedFootprint = getRecipeFootprint as jest.MockedFunction<typeof getRecipeFootprint>;
const mockedFootprintBatch = computeRecipeFootprints as jest.MockedFunction<
  typeof computeRecipeFootprints
>;
const mockedRagQuery = ragQuery as jest.MockedFunction<typeof ragQuery>;
const mockedAgentChat = agentChat as jest.MockedFunction<typeof agentChat>;
const mockedApplyChatActions = applyChatActions as jest.MockedFunction<typeof applyChatActions>;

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

async function authedToken(): Promise<string> {
  const res = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Eve',
      email: 'eve@example.com',
      password: 'longpass123',
      termsAccepted: true,
      dietaryConsent: true,
    });
  return tokenFromCookie(res);
}

describe('AI routes', () => {
  describe('POST /api/ai/recipes/recommend', () => {
    it('rejects guests for AI-scope recommendations (AI needs sign-in)', async () => {
      const res = await request(app)
        .post('/api/ai/recipes/recommend')
        .send({ ingredients: ['rice'] });
      expect(res.status).toBe(401);
      expect(mockedRecommend).not.toHaveBeenCalled();

      const aiScope = await request(app)
        .post('/api/ai/recipes/recommend')
        .send({ scope: 'ai', ingredients: ['rice'] });
      expect(aiScope.status).toBe(401);
      expect(mockedRecommend).not.toHaveBeenCalled();
    });

    it('screens database suggestions by expanded guest allergies', async () => {
      const seed = (title: string, slug: string, names: string[]) =>
        Recipe.create({
          title,
          slug,
          ingredients: names.map((name) => ({ name })),
          instructions: ['cook'],
          prepTime: 5,
          cookTime: 5,
          servings: 1,
          difficulty: 'easy',
        });
      await seed('Cheese Rice', 'cheese-rice', ['rice', 'cheddar cheese']);
      await seed('Coconut Rice', 'coconut-rice', ['rice', 'coconut milk']);
      await seed('Eggplant Rice', 'eggplant-rice', ['rice', 'eggplant']);
      await seed('Egg Rice', 'egg-rice', ['rice', 'egg']);
      await seed('Peanut Rice', 'peanut-rice', ['rice', 'peanut butter']);
      await seed('Garlic Rice', 'garlic-rice', ['rice', 'garlic']);
      await seed('Almond Rice', 'almond-rice', ['rice', 'almond']);

      const res = await request(app)
        .post('/api/ai/recipes/recommend')
        .send({
          scope: 'database',
          ingredients: ['rice'],
          allergies: ['dairy', 'eggs', 'peanuts', 'alliums', 'tree-nuts'],
          top_k: 10,
        });
      expect(res.status).toBe(200);
      const titles = res.body.results.map((r: { title: string }) => r.title);
      // dairy->cheese, eggs->egg, peanuts->peanut, alliums->garlic,
      // tree-nuts->almond all excluded; coconut milk / eggplant kept.
      expect(titles).toEqual(expect.arrayContaining(['Coconut Rice', 'Eggplant Rice']));
      expect(titles).not.toContain('Cheese Rice');
      expect(titles).not.toContain('Egg Rice');
      expect(titles).not.toContain('Peanut Rice');
      expect(titles).not.toContain('Garlic Rice');
      expect(titles).not.toContain('Almond Rice');
    });

    it('loads profile allergies even when pantry and prefs are supplied', async () => {
      const token = await authedToken();
      await User.findOneAndUpdate({ email: 'eve@example.com' }, { $set: { allergies: ['dairy'] } });
      await Recipe.create({
        title: 'Cheese Rice',
        slug: 'cheese-rice',
        ingredients: [{ name: 'rice' }, { name: 'mozzarella' }],
        instructions: ['cook'],
        prepTime: 5,
        cookTime: 5,
        servings: 1,
        difficulty: 'easy',
      });
      await Recipe.create({
        title: 'Plain Rice',
        slug: 'plain-rice',
        ingredients: [{ name: 'rice' }],
        instructions: ['cook'],
        prepTime: 5,
        cookTime: 5,
        servings: 1,
        difficulty: 'easy',
      });
      const res = await request(app)
        .post('/api/ai/recipes/recommend')
        .set('Authorization', `Bearer ${token}`)
        .send({ scope: 'database', ingredients: ['rice'], dietary_preferences: ['vegetarian'] });
      expect(res.status).toBe(200);
      const titles = res.body.results.map((r: { title: string }) => r.title);
      expect(titles).toContain('Plain Rice');
      expect(titles).not.toContain('Cheese Rice');
    });

    it('serves guests: returns starter recipes for database scope with no inputs', async () => {
      await Recipe.create({
        title: 'Quick Oats',
        slug: 'quick-oats',
        ingredients: [{ name: 'oats' }],
        instructions: ['boil'],
        prepTime: 5,
        cookTime: 5,
        servings: 1,
        difficulty: 'easy',
      });

      const res = await request(app).post('/api/ai/recipes/recommend').send({ scope: 'database' });

      expect(res.status).toBe(200);
      expect(res.body.strategy).toBe('starter');
      expect(res.body.results.length).toBeGreaterThan(0);
      expect(res.body.results[0].title).toBe('Quick Oats');
      // Starters have no computed match: no placeholder score.
      expect(res.body.results[0].score).toBeNull();
      expect(mockedRecommend).not.toHaveBeenCalled();
    });

    it('ranks database recipes by pantry overlap instead of a flat score', async () => {
      await Recipe.create({
        title: 'Tomato Soup',
        slug: 'tomato-soup',
        ingredients: [{ name: 'tomato' }, { name: 'onion' }],
        instructions: ['boil'],
        prepTime: 5,
        cookTime: 10,
        servings: 2,
        difficulty: 'easy',
      });
      await Recipe.create({
        title: 'Plain Rice',
        slug: 'plain-rice',
        ingredients: [{ name: 'rice' }],
        instructions: ['boil'],
        prepTime: 5,
        cookTime: 10,
        servings: 2,
        difficulty: 'easy',
      });

      const res = await request(app)
        .post('/api/ai/recipes/recommend')
        .send({ scope: 'database', ingredients: ['tomato'] });

      expect(res.status).toBe(200);
      expect(res.body.strategy).toBe('database');
      const results = res.body.results as Array<{ title: string; score: number }>;
      const tomatoSoup = results.find((r) => r.title === 'Tomato Soup')?.score;
      // Score IS the shared pantry percent: 1 of 2 ingredients = 50%.
      // A 0%-availability recipe is not a "From your pantry"
      // suggestion and is excluded entirely.
      expect(tomatoSoup).toBe(0.5);
      expect(results.map((r) => r.title)).not.toContain('Plain Rice');
      expect(mockedRecommend).not.toHaveBeenCalled();
    });

    it('database suggestions use quantity-aware partial credit (same % as card)', async () => {
      await Recipe.create({
        title: 'Rice Salt Egg',
        slug: 'rice-salt-egg',
        ingredients: [
          { name: 'rice', quantity: 500, unit: 'g' },
          { name: 'salt', quantity: 1, unit: 'tsp' },
          { name: 'egg', quantity: 2, unit: 'pcs' },
        ],
        instructions: ['cook'],
        prepTime: 5,
        cookTime: 5,
        servings: 2,
        difficulty: 'easy',
      });
      const res = await request(app)
        .post('/api/ai/recipes/recommend')
        .send({
          scope: 'database',
          pantry: [
            { ingredient: 'rice', quantity: '200', unit: 'g' },
            { ingredient: 'salt', quantity: '2', unit: 'tsp' },
          ],
        });
      expect(res.status).toBe(200);
      // (200/500 + 1 + 0) / 3 = 47% — identical to pantryMatchFor.
      expect(res.body.results[0].coverage).toBe(0.47);
      expect(res.body.results[0].score).toBe(0.47);
      expect(res.body.results[0].reason).toContain('47%');
    });

    it('hard-excludes allergy conflicts returned by the AI recommender', async () => {
      const token = await authedToken();
      await User.findOneAndUpdate(
        { email: 'eve@example.com' },
        { $set: { allergies: ['peanuts'] } }
      );
      await Recipe.create({
        title: 'Peanut Noodles',
        slug: 'peanut-noodles',
        ingredients: [{ name: 'peanut butter' }, { name: 'noodles' }],
        instructions: ['cook'],
        prepTime: 5,
        cookTime: 5,
        servings: 2,
        difficulty: 'easy',
      });
      const safe = await Recipe.create({
        title: 'Rice Bowl',
        slug: 'rice-bowl',
        ingredients: [{ name: 'rice' }],
        instructions: ['cook'],
        prepTime: 5,
        cookTime: 5,
        servings: 2,
        difficulty: 'easy',
      });
      mockedRecommend.mockResolvedValueOnce({
        success: true,
        count: 2,
        strategy: 'hybrid',
        results: [
          {
            recipe_id: 'peanut-noodles',
            title: 'Peanut Noodles',
            score: 0.99,
            matched_ingredients: ['noodles'],
            reason: 'matches',
          },
          {
            recipe_id: 'rice-bowl',
            title: 'Rice Bowl',
            score: 0.8,
            matched_ingredients: ['rice'],
            reason: 'matches',
          },
        ],
      });
      const res = await request(app)
        .post('/api/ai/recipes/recommend')
        .set('Authorization', `Bearer ${token}`)
        .send({ ingredients: ['rice'] });
      expect(res.status).toBe(200);
      expect(res.body.results.map((r: { title: string }) => r.title)).toEqual(['Rice Bowl']);
      expect(res.body.results[0]._id).toBe(String(safe._id));
    });

    it('falls back to user pantry when no ingredients provided', async () => {
      const token = await authedToken();
      await User.findOneAndUpdate(
        { email: 'eve@example.com' },
        { $set: { pantry: [{ ingredient: 'tomato' }, { ingredient: 'garlic' }] } }
      );
      mockedRecommend.mockResolvedValueOnce({
        success: true,
        count: 1,
        strategy: 'hybrid',
        results: [
          {
            recipe_id: 'tomato-pasta',
            title: 'Tomato Basil Pasta',
            score: 0.9,
            matched_ingredients: ['tomato'],
            reason: 'matches',
          },
        ],
      });

      const res = await request(app)
        .post('/api/ai/recipes/recommend')
        .set('Authorization', `Bearer ${token}`)
        .send({ usePantry: true });

      expect(res.status).toBe(200);
      expect(mockedRecommend).toHaveBeenCalledWith(
        expect.objectContaining({ ingredients: ['tomato', 'garlic'] })
      );
    });

    it('returns 503 when AI service throws', async () => {
      const token = await authedToken();
      mockedRecommend.mockRejectedValueOnce(new Error('boom'));
      const res = await request(app)
        .post('/api/ai/recipes/recommend')
        .set('Authorization', `Bearer ${token}`)
        .send({ ingredients: ['rice'] });
      expect(res.status).toBe(503);
    });

    it('hydrates recommendation results with Mongo _id and metadata', async () => {
      const token = await authedToken();
      const seeded = await Recipe.create({
        title: 'Tomato Basil Pasta',
        slug: 'tomato-pasta',
        ingredients: [{ name: 'tomato' }],
        instructions: ['cook'],
        prepTime: 12,
        cookTime: 18,
        servings: 4,
        difficulty: 'easy',
        tags: ['italian'],
      });

      mockedRecommend.mockResolvedValueOnce({
        success: true,
        count: 1,
        strategy: 'hybrid',
        results: [
          {
            recipe_id: 'tomato-pasta',
            title: 'Tomato Basil Pasta',
            score: 0.95,
            matched_ingredients: ['tomato'],
            reason: 'matches',
          },
        ],
      });

      const res = await request(app)
        .post('/api/ai/recipes/recommend')
        .set('Authorization', `Bearer ${token}`)
        .send({ ingredients: ['tomato'] });

      expect(res.status).toBe(200);
      expect(res.body.results[0]._id).toBe(String(seeded._id));
      expect(res.body.results[0].prepTime).toBe(12);
      expect(res.body.results[0].cookTime).toBe(18);
    });

    it('returns starter recommendations when pantry and preferences are completely empty', async () => {
      const token = await authedToken();
      await Recipe.create({
        title: 'Quick Oats',
        slug: 'quick-oats',
        ingredients: [{ name: 'oats' }],
        instructions: ['boil'],
        prepTime: 5,
        cookTime: 5,
        servings: 1,
        difficulty: 'easy',
      });

      const res = await request(app)
        .post('/api/ai/recipes/recommend')
        .set('Authorization', `Bearer ${token}`)
        .send({ usePantry: false });

      expect(res.status).toBe(200);
      expect(res.body.strategy).toBe('starter');
      expect(res.body.results.length).toBeGreaterThan(0);
      expect(res.body.results[0].title).toBe('Quick Oats');
    });

    it('allows recommendations with dietary preferences when pantry is empty', async () => {
      const token = await authedToken();
      mockedRecommend.mockResolvedValueOnce({
        success: true,
        count: 1,
        strategy: 'hybrid',
        results: [
          {
            recipe_id: 'vegan-bowl',
            title: 'Vegan Bowl',
            score: 0.88,
            matched_ingredients: [],
            reason: 'matches vegan',
          },
        ],
      });

      const res = await request(app)
        .post('/api/ai/recipes/recommend')
        .set('Authorization', `Bearer ${token}`)
        .send({ usePantry: false, dietary_preferences: ['vegan'] });

      expect(res.status).toBe(200);
      expect(mockedRecommend).toHaveBeenCalledWith(
        expect.objectContaining({ dietary_preferences: ['vegan'] })
      );
    });
  });


  describe('POST /api/ai/recipes/search (search by meaning)', () => {
    async function seedTwo() {
      await Recipe.create([
        {
          title: 'Spicy Noodle Soup',
          slug: 'spicy-noodle-soup',
          ingredients: [{ name: 'noodles' }, { name: 'chili' }],
          instructions: ['cook'],
          prepTime: 5,
          cookTime: 10,
          servings: 2,
          difficulty: 'easy',
          tags: ['soup', 'spicy'],
        },
        {
          title: 'Peanut Noodles',
          slug: 'peanut-noodles',
          ingredients: [{ name: 'noodles' }, { name: 'peanut' }],
          instructions: ['cook'],
          prepTime: 5,
          cookTime: 10,
          servings: 2,
          difficulty: 'easy',
          tags: ['noodles'],
        },
      ]);
    }

    it('serves guests and returns ranked library recipes with scores', async () => {
      await seedTwo();
      mockedSearch.mockResolvedValueOnce({
        success: true,
        count: 1,
        query: 'hot soup with noodles',
        results: [
          {
            recipe_id: 'spicy-noodle-soup',
            title: 'Spicy Noodle Soup',
            score: 0.82,
            matched_ingredients: ['noodles'],
            reason: 'Matches the meaning of your search',
          },
        ],
      });

      const res = await request(app)
        .post('/api/ai/recipes/search')
        .send({ query: 'hot soup with noodles' });

      expect(res.status).toBe(200);
      expect(res.body.mode).toBe('meaning');
      expect(res.body.count).toBe(1);
      expect(res.body.items[0].title).toBe('Spicy Noodle Soup');
      expect(res.body.items[0].searchScore).toBe(0.82);
      // The AI service only ever sees library recipes.
      const sent = mockedSearch.mock.calls[0]?.[0];
      expect(sent?.recipes).toHaveLength(2);
    });

    it('screens out recipes that conflict with guest allergies', async () => {
      await seedTwo();
      mockedSearch.mockResolvedValueOnce({
        success: true,
        count: 0,
        query: 'noodles',
        results: [],
      });

      const res = await request(app)
        .post('/api/ai/recipes/search')
        .send({ query: 'noodles', allergies: ['peanut'] });

      expect(res.status).toBe(200);
      const sent = mockedSearch.mock.calls[0]?.[0];
      const sentIds = (sent?.recipes as Array<{ id: string }>).map((r) => r.id);
      expect(sentIds).toEqual(['spicy-noodle-soup']);
    });

    it('falls back to keyword matches when the AI service is down', async () => {
      await seedTwo();
      mockedSearch.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

      const res = await request(app)
        .post('/api/ai/recipes/search')
        .send({ query: 'spicy soup' });

      expect(res.status).toBe(200);
      expect(res.body.mode).toBe('keyword-fallback');
      expect(res.body.items[0].title).toBe('Spicy Noodle Soup');
      expect(res.body.note).toMatch(/keyword matches/);
    });

    it('falls back to keyword matches when meaning search times out (cold AI service)', async () => {
      await seedTwo();
      // Shape of the aiClient 10s ranking timeout rejection.
      mockedSearch.mockRejectedValueOnce(
        Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' })
      );

      const res = await request(app)
        .post('/api/ai/recipes/search')
        .send({ query: 'spicy soup' });

      expect(res.status).toBe(200);
      expect(res.body.mode).toBe('keyword-fallback');
      expect(res.body.items[0].title).toBe('Spicy Noodle Soup');
    });

    it('"quick meatless dinner" hard-excludes meat/fish/slow before ranking and in fallback', async () => {
      const mk = (title: string, slug: string, ing: string, prepTime: number, cookTime: number) => ({
        title, slug, ingredients: [{ name: ing }], instructions: ['cook'],
        prepTime, cookTime, servings: 2, difficulty: 'easy', tags: ['dinner'],
      });
      await Recipe.create([
        mk('Beef Dinner', 'beef-dinner', 'beef', 5, 10),
        mk('Chicken Dinner', 'chicken-dinner', 'chicken breast', 5, 10),
        mk('Salmon Dinner', 'salmon-dinner', 'salmon', 5, 10),
        mk('Slow Tofu Dinner', 'slow-tofu-dinner', 'tofu', 40, 50),
        mk('Tofu Dinner', 'tofu-dinner', 'tofu', 10, 15),
      ]);
      mockedSearch.mockResolvedValueOnce({
        success: true, count: 0, query: 'quick meatless dinner', results: [],
      });
      const res = await request(app)
        .post('/api/ai/recipes/search')
        .send({ query: 'quick meatless dinner' });
      expect(res.status).toBe(200);
      const sent = mockedSearch.mock.calls[0]?.[0];
      const sentIds = (sent?.recipes as Array<{ id: string }>).map((r) => r.id);
      expect(sentIds).toEqual(['tofu-dinner']);
      expect(sent?.dietary_preferences).toContain('vegetarian');

      // Keyword fallback applies the same hard filters.
      mockedSearch.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
      const fallback = await request(app)
        .post('/api/ai/recipes/search')
        .send({ query: 'quick meatless dinner' });
      expect(fallback.body.mode).toBe('keyword-fallback');
      expect(fallback.body.items.map((i: { title: string }) => i.title)).toEqual([
        'Tofu Dinner',
      ]);
    });

    it('"chicken dinner in under 20 minutes" never sends salmon/tofu/beef to ranking', async () => {
      const mk = (title: string, slug: string, ing: string, prepTime: number, cookTime: number) => ({
        title, slug, ingredients: [{ name: ing }], instructions: ['cook'],
        prepTime, cookTime, servings: 2, difficulty: 'easy', tags: ['dinner'],
      });
      await Recipe.create([
        mk('Lemon Garlic Salmon', 'salmon-dinner', 'salmon', 5, 12),
        mk('Teriyaki Tofu Bowl', 'tofu-dinner', 'tofu', 5, 15),
        mk('Beef Tacos', 'beef-tacos', 'ground beef', 10, 10),
        mk('Greek Chicken Souvlaki', 'chicken-souvlaki', 'chicken breast', 20, 20),
        mk('Quick Chicken Stir Fry', 'quick-chicken', 'chicken breast', 5, 10),
      ]);
      mockedSearch.mockResolvedValueOnce({
        success: true, count: 0,
        query: 'Chicken dinner in under 20 minutes', results: [],
      });
      const res = await request(app)
        .post('/api/ai/recipes/search')
        .send({ query: 'Chicken dinner in under 20 minutes' });
      expect(res.status).toBe(200);
      const sent = mockedSearch.mock.calls[0]?.[0];
      const sentIds = (sent?.recipes as Array<{ id: string }>).map((r) => r.id);
      // Only chicken inside the time limit is even rankable; the
      // slower chicken recipe is left for labelled alternatives.
      expect(sentIds).toEqual(['quick-chicken']);

      mockedSearch.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
      const fallback = await request(app)
        .post('/api/ai/recipes/search')
        .send({ query: 'Chicken dinner in under 20 minutes' });
      expect(fallback.body.mode).toBe('keyword-fallback');
      expect(fallback.body.items.map((i: { title: string }) => i.title)).toEqual([
        'Quick Chicken Stir Fry',
      ]);
      expect(fallback.body.items[0].searchReason).toMatch(/has chicken/);
      expect(fallback.body.items[0].searchReason).toMatch(/20-minute limit/);
    });

    it('rejects an empty query with a plain message', async () => {
      const res = await request(app).post('/api/ai/recipes/search').send({ query: '  ' });
      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/ai/recipes/:slug/similar', () => {
    it('hydrates results with Mongo _id when seeded', async () => {
      const token = await authedToken();
      const seeded = await Recipe.create({
        title: 'Tomato Basil Pasta',
        slug: 'tomato-pasta',
        ingredients: [{ name: 'tomato' }],
        instructions: ['cook'],
        prepTime: 10,
        cookTime: 10,
        servings: 2,
        difficulty: 'easy',
        tags: ['italian'],
      });

      mockedSimilar.mockResolvedValueOnce({
        success: true,
        recipe_id: 'pesto-pasta',
        count: 1,
        strategy: 'tfidf',
        results: [
          {
            recipe_id: 'tomato-pasta',
            title: 'Tomato Basil Pasta',
            score: 0.5,
            matched_ingredients: [],
            reason: 'similar',
          },
        ],
      });

      const res = await request(app)
        .post('/api/ai/recipes/pesto-pasta/similar')
        .set('Authorization', `Bearer ${token}`)
        .send({ top_k: 5 });

      expect(res.status).toBe(200);
      expect(res.body.results[0]._id).toBe(String(seeded._id));
      expect(mockedSimilar).toHaveBeenCalledWith('pesto-pasta', 5, 'tfidf', {
        allergies: [],
        dietary_preferences: [],
      });
    });

    it('returns empty results when AI service returns 404', async () => {
      const token = await authedToken();
      const err = Object.assign(new Error('not found'), {
        response: { status: 404 },
        isAxiosError: true,
      });
      mockedSimilar.mockRejectedValueOnce(err);

      const res = await request(app)
        .post('/api/ai/recipes/unknown/similar')
        .set('Authorization', `Bearer ${token}`)
        .send({});
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ count: 0, results: [] });
    });

    it('serves guests without a token', async () => {
      mockedSimilar.mockResolvedValueOnce({
        success: true,
        recipe_id: 'pesto-pasta',
        count: 0,
        strategy: 'tfidf',
        results: [],
      });

      const res = await request(app).post('/api/ai/recipes/pesto-pasta/similar').send({ top_k: 5 });

      expect(res.status).toBe(200);
      expect(mockedSimilar).toHaveBeenCalledWith('pesto-pasta', 5, 'tfidf', {
        allergies: [],
        dietary_preferences: [],
      });
    });

    it('filters similar results conflicting with guest allergies', async () => {
      await Recipe.create({
        title: 'Peanut Noodles',
        slug: 'peanut-noodles',
        ingredients: [{ name: 'peanut butter' }],
        instructions: ['cook'],
        prepTime: 5,
        cookTime: 5,
        servings: 1,
        difficulty: 'easy',
      });
      mockedSimilar.mockResolvedValueOnce({
        success: true,
        recipe_id: 'noodles',
        count: 2,
        strategy: 'tfidf',
        results: [
          {
            recipe_id: 'peanut-noodles',
            title: 'Peanut Noodles',
            score: 0.9,
            matched_ingredients: [],
            reason: 'similar',
          },
          {
            recipe_id: 'sesame-noodles',
            title: 'Sesame Noodles',
            score: 0.8,
            matched_ingredients: [],
            reason: 'similar',
          },
        ],
      });
      const res = await request(app)
        .post('/api/ai/recipes/noodles/similar')
        .send({ top_k: 5, allergies: ['peanuts'] });
      expect(res.status).toBe(200);
      expect(res.body.results.map((r: { title: string }) => r.title)).toEqual(['Sesame Noodles']);
    });
  });

  describe('POST /api/ai/plan/week', () => {
    it('uses the user profile when useProfile=true and hydrates _ids', async () => {
      const token = await authedToken();
      await User.findOneAndUpdate(
        { email: 'eve@example.com' },
        {
          $set: {
            pantry: [{ ingredient: 'rice' }],
            dietaryPreferences: ['vegetarian'],
            allergies: ['peanut'],
          },
        }
      );
      const seeded = await Recipe.create({
        title: 'Tomato Basil Pasta',
        slug: 'tomato-pasta',
        ingredients: [{ name: 'tomato' }],
        instructions: ['cook'],
        prepTime: 10,
        cookTime: 10,
        servings: 2,
        difficulty: 'easy',
      });

      mockedWeek.mockResolvedValueOnce({
        success: true,
        strategy: 'heuristic',
        days: [
          {
            day: 'monday',
            meals: [
              {
                slot: 'breakfast',
                recipe_id: 'tomato-pasta',
                title: 'Tomato Basil Pasta',
                tags: [],
              },
              { slot: 'lunch', recipe_id: 'unseeded-recipe', title: 'Other', tags: [] },
              { slot: 'drinks', recipe_id: 'tomato-pasta', title: 'Tomato Basil Pasta', tags: [] },
              { slot: 'snack', recipe_id: 'tomato-pasta', title: 'Tomato Basil Pasta', tags: [] },
            ],
          },
        ],
      });

      const res = await request(app)
        .post('/api/ai/plan/week')
        .set('Authorization', `Bearer ${token}`)
        .send({ useProfile: true, include_snacks: true, include_drinks: true });

      expect(res.status).toBe(200);
      expect(res.body.strategy).toBe('heuristic');
      expect(res.body.days[0].meals[0]._id).toBe(String(seeded._id));
      // The unseeded AI meal is substituted with a library recipe so the
      // client can actually assign it.
      expect(res.body.days[0].meals[1]._id).toBe(String(seeded._id));
      expect(res.body.days[0].meals[1].title).toBe('Tomato Basil Pasta');
      expect(res.body.days[0].meals[1].recipe_id).toBe('tomato-pasta');
      // Single-per-slot AI meals are wrapped into slot-box arrays;
      // the drink lands in dinner (no drinks box).
      expect(res.body.days[0].breakfast).toHaveLength(1);
      expect(res.body.days[0].lunch).toHaveLength(1);
      expect(res.body.days[0].dinner).toHaveLength(1);
      expect(res.body.days[0].drinks).toEqual([]);
      expect(res.body.days[0].snacks).toHaveLength(1);
      expect(mockedWeek).toHaveBeenCalledWith({
        ingredients: ['rice'],
        dietary_preferences: ['vegetarian'],
        allergies: ['peanut'],
        use_llm: false,
        objective: 'balanced',
        weights: undefined,
        include_snacks: true,
        include_drinks: true,
        duration_days: 7,
        start_date: undefined,
      });
    });

    it('forwards duration up to 7 days, caps returned days, rejects over a week', async () => {
      const token = await authedToken();
      const day = (d: string) => ({
        day: d,
        meals: [{ slot: 'dinner', recipe_id: 'x', title: 'X', tags: [] }],
      });
      mockedWeek.mockResolvedValueOnce({
        success: true,
        strategy: 'heuristic',
        days: [day('wednesday'), day('thursday'), day('friday')],
      });
      // Future date: a hardcoded date goes stale and the route
      // correctly rejects past start dates.
      const startDate = new Date(Date.now() + 86400000)
        .toISOString()
        .slice(0, 10);
      const res = await request(app)
        .post('/api/ai/plan/week')
        .set('Authorization', `Bearer ${token}`)
        .send({ duration_days: 2, start_date: startDate });
      expect(res.status).toBe(200);
      expect(res.body.days).toHaveLength(2);
      expect(mockedWeek).toHaveBeenCalledWith(
        expect.objectContaining({ duration_days: 2, start_date: startDate })
      );
      const over = await request(app)
        .post('/api/ai/plan/week')
        .set('Authorization', `Bearer ${token}`)
        .send({ duration_days: 8 });
      expect(over.status).toBe(400);
    });

    it('substitutes unhydrated AI meals from the library, rotating without adjacent repeats', async () => {
      const token = await authedToken();
      const seed = (title: string, slug: string) =>
        Recipe.create({
          title,
          slug,
          ingredients: [{ name: 'rice' }],
          instructions: ['cook'],
          prepTime: 5,
          cookTime: 5,
          servings: 2,
          difficulty: 'easy',
        });
      await seed('Alpha Bowl', 'alpha-bowl');
      await seed('Beta Bowl', 'beta-bowl');
      await seed('Gamma Bowl', 'gamma-bowl');

      mockedWeek.mockResolvedValueOnce({
        success: true,
        strategy: 'llm',
        days: [
          {
            day: 'monday',
            meals: [
              { slot: 'breakfast', recipe_id: 'ai-only-1', title: 'AI One', tags: [] },
              { slot: 'lunch', recipe_id: 'ai-only-2', title: 'AI Two', tags: [] },
              { slot: 'dinner', recipe_id: 'ai-only-3', title: 'AI Three', tags: [] },
            ],
          },
          {
            day: 'tuesday',
            meals: [{ slot: 'breakfast', recipe_id: 'ai-only-4', title: 'AI Four', tags: [] }],
          },
        ],
      });

      const res = await request(app)
        .post('/api/ai/plan/week')
        .set('Authorization', `Bearer ${token}`)
        .send({
          useProfile: true,
          // Tomorrow, so today's passed-meal skipping cannot drop
          // breakfast/lunch depending on the time tests run.
          start_date: new Date(Date.now() + 86400000)
            .toISOString()
            .slice(0, 10),
        });

      expect(res.status).toBe(200);
      const meals = res.body.days.flatMap(
        (d: { meals: Array<{ _id?: string; title: string; recipe_id: string }> }) => d.meals
      );
      expect(meals).toHaveLength(4);
      for (const meal of meals) {
        expect(meal._id).toBeTruthy();
        // Title and recipe_id describe the substituted library recipe.
        expect(['Alpha Bowl', 'Beta Bowl', 'Gamma Bowl']).toContain(meal.title);
        expect(meal.recipe_id).toBe(meal.title.toLowerCase().replace(' ', '-'));
      }
      for (let i = 1; i < meals.length; i += 1) {
        expect(meals[i]._id).not.toBe(meals[i - 1]._id);
      }
    });

    it('never substitutes a library recipe that conflicts with user allergies', async () => {
      const token = await authedToken();
      await User.findOneAndUpdate(
        { email: 'eve@example.com' },
        { $set: { allergies: ['peanut'] } }
      );
      await Recipe.create({
        title: 'Peanut Noodles',
        slug: 'peanut-noodles',
        ingredients: [{ name: 'peanut butter' }, { name: 'noodles' }],
        instructions: ['cook'],
        prepTime: 5,
        cookTime: 5,
        servings: 2,
        difficulty: 'easy',
      });
      const safe = await Recipe.create({
        title: 'Rice Bowl',
        slug: 'rice-bowl',
        ingredients: [{ name: 'rice' }],
        instructions: ['cook'],
        prepTime: 5,
        cookTime: 5,
        servings: 2,
        difficulty: 'easy',
      });

      mockedWeek.mockResolvedValueOnce({
        success: true,
        strategy: 'heuristic',
        days: [
          {
            day: 'monday',
            meals: [
              { slot: 'breakfast', recipe_id: 'ai-only-1', title: 'AI One', tags: [] },
              { slot: 'lunch', recipe_id: 'ai-only-2', title: 'AI Two', tags: [] },
            ],
          },
        ],
      });

      const res = await request(app)
        .post('/api/ai/plan/week')
        .set('Authorization', `Bearer ${token}`)
        .send({ useProfile: true });

      expect(res.status).toBe(200);
      for (const meal of res.body.days[0].meals) {
        expect(meal._id).toBe(String(safe._id));
        expect(meal.title).toBe('Rice Bowl');
      }
    });

    it('replaces a hydrated AI meal that conflicts with saved allergies', async () => {
      const token = await authedToken();
      await User.findOneAndUpdate(
        { email: 'eve@example.com' },
        { $set: { allergies: ['peanut'] } }
      );
      await Recipe.create({
        title: 'Peanut Noodles',
        slug: 'peanut-noodles',
        ingredients: [{ name: 'peanut butter' }, { name: 'noodles' }],
        instructions: ['cook'],
        prepTime: 5,
        cookTime: 5,
        servings: 2,
        difficulty: 'easy',
      });
      const safe = await Recipe.create({
        title: 'Rice Bowl',
        slug: 'rice-bowl',
        ingredients: [{ name: 'rice' }],
        instructions: ['cook'],
        prepTime: 5,
        cookTime: 5,
        servings: 2,
        difficulty: 'easy',
      });
      // AI service returns the allergen recipe itself (hydrated) —
      // the server must not pass it through to the plan.
      mockedWeek.mockResolvedValueOnce({
        success: true,
        strategy: 'heuristic',
        days: [
          {
            day: 'monday',
            meals: [
              { slot: 'dinner', recipe_id: 'peanut-noodles', title: 'Peanut Noodles', tags: [] },
            ],
          },
        ],
      });
      const res = await request(app)
        .post('/api/ai/plan/week')
        .set('Authorization', `Bearer ${token}`)
        .send({ useProfile: true });
      expect(res.status).toBe(200);
      expect(res.body.days[0].meals[0]._id).toBe(String(safe._id));
      expect(res.body.days[0].meals[0].title).toBe('Rice Bowl');
    });

    it('adds no snacks or drinks by default, and fills them from the library when opted in', async () => {
      const token = await authedToken();
      const seed = (title: string, slug: string, tags: string[], calories?: number) =>
        Recipe.create({
          title, slug, tags,
          ingredients: [{ name: 'rice' }], instructions: ['cook'],
          prepTime: 5, cookTime: 5, servings: 1, difficulty: 'easy',
          ...(calories ? { nutrition: { calories } } : {}),
        });
      await seed('Rice Bowl', 'rice-bowl', ['dinner'], 600);
      const lassi = await seed('Mango Lassi', 'mango-lassi', ['drink'], 180);
      const nuts = await seed('Trail Mix', 'trail-mix', ['snack'], 200);
      await seed('Heavy Stew', 'heavy-stew', ['dinner'], 800);
      const aiPlan = {
        success: true, strategy: 'heuristic' as const,
        days: [{ day: 'monday', meals: [
          { slot: 'dinner', recipe_id: 'rice-bowl', title: 'Rice Bowl', tags: ['dinner'] },
          { slot: 'drinks', recipe_id: 'mango-lassi', title: 'Mango Lassi', tags: ['drink'] },
          { slot: 'snacks', recipe_id: 'heavy-stew', title: 'Heavy Stew', tags: ['dinner'] },
        ] }],
      };
      mockedWeek.mockResolvedValueOnce(aiPlan);
      const off = await request(app).post('/api/ai/plan/week')
        .set('Authorization', `Bearer ${token}`).send({});
      expect(off.status).toBe(200);
      expect(off.body.days[0].meals.map((m: { slot: string }) => m.slot)).toEqual(['dinner']);
      expect(off.body.days[0].snacks).toEqual([]);

      mockedWeek.mockResolvedValueOnce({
        success: true, strategy: 'heuristic' as const,
        days: [{ day: 'monday', meals: [
          { slot: 'dinner', recipe_id: 'rice-bowl', title: 'Rice Bowl', tags: ['dinner'] },
        ] }],
      });
      const on = await request(app).post('/api/ai/plan/week')
        .set('Authorization', `Bearer ${token}`)
        .send({ include_snacks: true, include_drinks: true });
      expect(on.status).toBe(200);
      // Drink substituted from library into dinner; light snack only.
      expect(on.body.days[0].dinner.map((m: { _id?: string }) => m._id)).toContain(String(lassi._id));
      expect(on.body.days[0].snacks).toHaveLength(1);
      expect(on.body.days[0].snacks[0]._id).toBe(String(nuts._id));
    });

    it('returns 503 when AI service is unreachable', async () => {
      const token = await authedToken();
      mockedWeek.mockRejectedValueOnce(new Error('boom'));
      const res = await request(app)
        .post('/api/ai/plan/week')
        .set('Authorization', `Bearer ${token}`)
        .send({});
      expect(res.status).toBe(503);
    });
  });

  describe('POST /api/ai/chat', () => {
    it('returns 401 when unauthenticated', async () => {
      const res = await request(app)
        .post('/api/ai/chat')
        .send({ messages: [{ role: 'user', content: 'What can I make?' }] });
      expect(res.status).toBe(401);
    });

    it('forwards profile context (pantry / prefs / allergies)', async () => {
      const token = await authedToken();
      await User.findOneAndUpdate(
        { email: 'eve@example.com' },
        {
          $set: {
            pantry: [{ ingredient: 'tomato' }, { ingredient: 'rice' }],
            dietaryPreferences: ['vegetarian'],
            allergies: ['peanut'],
          },
        }
      );
      mockedChat.mockResolvedValueOnce({
        success: true,
        reply: 'Try tomato rice.',
        strategy: 'llm',
        suggestions: [],
      });
      const res = await request(app)
        .post('/api/ai/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({
          messages: [{ role: 'user', content: 'What can I make?' }],
        });
      expect(res.status).toBe(200);
      expect(res.body.reply).toBe('Try tomato rice.');
      expect(mockedChat).toHaveBeenCalledWith(
        expect.objectContaining({
          pantry: ['tomato', 'rice'],
          dietary_preferences: ['vegetarian'],
          allergies: ['peanut'],
        })
      );
    });

    it('forwards client timezone/weekStartDate into chatActions context', async () => {
      const token = await authedToken();
      mockedChat.mockResolvedValueOnce({
        success: true,
        reply: 'Added.',
        strategy: 'llm',
        suggestions: [],
        actions: [],
      } as never);
      mockedApplyChatActions.mockResolvedValueOnce([]);
      const res = await request(app)
        .post('/api/ai/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({
          messages: [{ role: 'user', content: 'Add soup today' }],
          timezone: 'America/Los_Angeles',
          weekStartDate: '2026-11-30',
        });
      expect(res.status).toBe(200);
      expect(mockedApplyChatActions).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          timezone: 'America/Los_Angeles',
          weekStartDate: '2026-11-30',
        }),
        [],
        'Add soup today'
      );
    });

    it('rejects empty message arrays', async () => {
      const token = await authedToken();
      const res = await request(app)
        .post('/api/ai/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ messages: [] });
      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/ai/pantry/parse', () => {
    it('returns parsed items', async () => {
      const token = await authedToken();
      mockedParse.mockResolvedValueOnce({
        success: true,
        strategy: 'heuristic',
        items: [
          { ingredient: 'tomato', quantity: '2', unit: null },
          { ingredient: 'rice', quantity: null, unit: null },
        ],
      });
      const res = await request(app)
        .post('/api/ai/pantry/parse')
        .set('Authorization', `Bearer ${token}`)
        .send({ text: '2 tomatoes and rice' });
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(2);
      expect(mockedParse).toHaveBeenCalledWith('2 tomatoes and rice');
    });
  });

  describe('GET /api/ai/capabilities', () => {
    it('returns AI service capabilities', async () => {
      const token = await authedToken();
      mockedCaps.mockResolvedValueOnce({
        success: true,
        llm: { provider: 'gemini', model: 'gemini-1.5-flash', available: true },
        features: {
          recommend: true,
          similar: true,
          plan_week: true,
          chat: true,
          pantry_parse: true,
        },
      });
      const res = await request(app)
        .get('/api/ai/capabilities')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.llm.available).toBe(true);
      expect(res.body.llm.provider).toBe('gemini');
    });

    it('serves guests without a token', async () => {
      mockedCaps.mockResolvedValueOnce({
        success: true,
        llm: { provider: 'gemini', model: 'gemini-1.5-flash', available: true },
        features: {
          recommend: true,
          similar: true,
          plan_week: true,
          chat: true,
          pantry_parse: true,
        },
      });
      const res = await request(app).get('/api/ai/capabilities');
      expect(res.status).toBe(200);
      expect(res.body.llm.available).toBe(true);
    });
  });

  describe('GET /api/ai/knowledge/substitutes', () => {
    it('serves guests without a token', async () => {
      mockedSubstitutes.mockResolvedValueOnce({
        success: true,
        ingredient: 'egg',
        substitutions: [
          {
            target: 'egg',
            substitute: 'flaxseed',
            ratio: '1 tbsp + 3 tbsp water',
            context: 'baking',
            notes: 'Works as a binder.',
          },
        ],
      });
      const res = await request(app)
        .get('/api/ai/knowledge/substitutes')
        .query({ ingredient: 'egg' });
      expect(res.status).toBe(200);
      expect(res.body.substitutions).toHaveLength(1);
      expect(mockedSubstitutes).toHaveBeenCalledWith('egg', undefined, {
        allergies: [],
        dietaryPreferences: [],
      });
    });

    it('filters substitutes conflicting with guest allergies', async () => {
      mockedSubstitutes.mockResolvedValueOnce({
        success: true,
        ingredient: 'milk',
        substitutions: [
          { target: 'milk', substitute: 'almond milk', ratio: '1:1', context: 'baking', notes: '' },
          { target: 'milk', substitute: 'oat milk', ratio: '1:1', context: 'baking', notes: '' },
        ],
      });
      const res = await request(app)
        .get('/api/ai/knowledge/substitutes')
        .query({ ingredient: 'milk', allergies: 'tree-nuts' });
      expect(res.status).toBe(200);
      expect(res.body.substitutions.map((x: { substitute: string }) => x.substitute)).toEqual([
        'oat milk',
      ]);
    });

    it('filters substitutes breaking a guest hard diet or implied allergen', async () => {
      mockedSubstitutes.mockResolvedValueOnce({
        success: true,
        ingredient: 'sour cream',
        substitutions: [
          { target: 'sour cream', substitute: 'plain Greek yogurt', ratio: '1:1', context: 'general', notes: '' },
          { target: 'sour cream', substitute: 'cashew cream + lemon juice', ratio: '1:1', context: 'vegan', notes: '' },
          { target: 'sour cream', substitute: 'pecorino romano', ratio: '1:1', context: 'general', notes: '' },
        ],
      });
      const res = await request(app)
        .get('/api/ai/knowledge/substitutes')
        .query({ ingredient: 'sour cream', dietary_preferences: 'vegan', allergies: 'dairy' });
      expect(res.status).toBe(200);
      expect(res.body.substitutions.map((x: { substitute: string }) => x.substitute)).toEqual([
        'cashew cream + lemon juice',
      ]);
    });

    it('filters substitutes whose notes instruct adding a conflicting ingredient', async () => {
      mockedSubstitutes.mockResolvedValueOnce({
        success: true,
        ingredient: 'all-purpose flour',
        substitutions: [
          {
            target: 'all-purpose flour',
            substitute: 'almond flour',
            ratio: '1:0.75',
            context: 'low-carb',
            notes: 'Moister, requires extra egg or binder.',
          },
          {
            target: 'all-purpose flour',
            substitute: 'oat flour (certified gluten-free)',
            ratio: '1:1',
            context: 'gluten-free',
            notes: 'More tender crumb; denser texture.',
          },
        ],
      });
      const res = await request(app)
        .get('/api/ai/knowledge/substitutes')
        .query({ ingredient: 'all-purpose flour', allergies: 'eggs', dietary_preferences: 'vegan' });
      expect(res.status).toBe(200);
      expect(res.body.substitutions.map((x: { substitute: string }) => x.substitute)).toEqual([
        'oat flour (certified gluten-free)',
      ]);
      // Constraints are also passed to the AI service so it screens there.
      expect(mockedSubstitutes).toHaveBeenCalledWith('all-purpose flour', undefined, {
        allergies: ['eggs'],
        dietaryPreferences: ['vegan'],
      });
    });
  });

  describe('GET /api/ai/knowledge/pairings', () => {
    it('serves guests without a token', async () => {
      mockedPairings.mockResolvedValueOnce({
        success: true,
        ingredient: 'garlic',
        complements: ['butter'],
      });
      const res = await request(app)
        .get('/api/ai/knowledge/pairings')
        .query({ ingredient: 'garlic' });
      expect(res.status).toBe(200);
      expect(mockedPairings).toHaveBeenCalledWith('garlic');
    });
  });

  describe('GET /api/ai/recipes/:slug/footprint', () => {
    it('serves guests without a token', async () => {
      mockedFootprint.mockResolvedValueOnce({
        success: true,
        recipe_id: 'pho',
        title: 'Pho',
        co2_kg: 1.2,
        cost_usd: 3.5,
        eco_score: 0.8,
        categories: ['soup'],
        breakdown: [],
      });
      const res = await request(app).get('/api/ai/recipes/pho/footprint');
      expect(res.status).toBe(200);
      expect(mockedFootprint).toHaveBeenCalledWith('pho');
    });
  });

  describe('POST /api/ai/recipes/footprint/batch', () => {
    it('serves guests and forwards plan recipes with ingredients', async () => {
      mockedFootprintBatch.mockResolvedValueOnce({
        success: true,
        footprints: [
          {
            success: true,
            recipe_id: 'r1',
            title: 'Thukpa',
            co2_kg: 1.4,
            cost_usd: 3.1,
            eco_score: 0.7,
            categories: [],
            breakdown: [],
          },
        ],
      });
      const recipes = [
        { recipe_id: 'r1', title: 'Thukpa', ingredients: ['noodles', 'chicken breast'] },
      ];
      const res = await request(app).post('/api/ai/recipes/footprint/batch').send({ recipes });
      expect(res.status).toBe(200);
      expect(res.body.footprints[0].co2_kg).toBe(1.4);
      expect(mockedFootprintBatch).toHaveBeenCalledWith(recipes);
    });

    it('forwards ingredient quantities with servings and portions', async () => {
      mockedFootprintBatch.mockResolvedValueOnce({
        success: true,
        footprints: [
          {
            success: true,
            recipe_id: 'r1',
            title: 'Stew',
            co2_kg: 15.3,
            cost_usd: 4.4,
            eco_score: 0.05,
            categories: [],
            breakdown: [],
            servings: 4,
            portions: 2,
            ingredient_count: 3,
            fallback_ingredient_count: 1,
          },
        ],
      });
      const recipes = [
        {
          recipe_id: 'r1',
          title: 'Stew',
          ingredients: [
            { name: 'beef', quantity: 500, unit: 'g' },
            { name: 'sugar', quantity: 1, unit: 'tbsp' },
            { name: 'salt' },
          ],
          servings: 4,
          portions: 2,
        },
      ];
      const res = await request(app).post('/api/ai/recipes/footprint/batch').send({ recipes });
      expect(res.status).toBe(200);
      expect(res.body.footprints[0].fallback_ingredient_count).toBe(1);
      expect(mockedFootprintBatch).toHaveBeenCalledWith(recipes);
    });

    it('rejects a non-positive ingredient quantity', async () => {
      const res = await request(app)
        .post('/api/ai/recipes/footprint/batch')
        .send({
          recipes: [
            {
              recipe_id: 'r1',
              title: 'Stew',
              ingredients: [{ name: 'beef', quantity: 0, unit: 'g' }],
              servings: 4,
              portions: 2,
            },
          ],
        });
      expect(res.status).toBe(400);
      expect(mockedFootprintBatch).not.toHaveBeenCalled();
    });

    it('rejects recipes without ingredients', async () => {
      const res = await request(app)
        .post('/api/ai/recipes/footprint/batch')
        .send({ recipes: [{ recipe_id: 'r1', title: 'Thukpa', ingredients: [] }] });
      expect(res.status).toBe(400);
      expect(mockedFootprintBatch).not.toHaveBeenCalled();
    });
  });
  describe('profile allergies cannot be overridden by an empty payload', () => {
    async function setAllergies(allergies: string[]) {
      await User.findOneAndUpdate({ email: 'eve@example.com' }, { $set: { allergies } });
    }

    it('recommend: empty allergies list still screens profile allergies', async () => {
      const token = await authedToken();
      await setAllergies(['dairy']);
      await Recipe.create({
        title: 'Cheese Rice',
        slug: 'cheese-rice',
        ingredients: [{ name: 'rice' }, { name: 'mozzarella' }],
        instructions: ['cook'],
        prepTime: 5,
        cookTime: 5,
        servings: 1,
        difficulty: 'easy',
      });
      await Recipe.create({
        title: 'Plain Rice',
        slug: 'plain-rice',
        ingredients: [{ name: 'rice' }],
        instructions: ['cook'],
        prepTime: 5,
        cookTime: 5,
        servings: 1,
        difficulty: 'easy',
      });
      const res = await request(app)
        .post('/api/ai/recipes/recommend')
        .set('Authorization', `Bearer ${token}`)
        .send({ scope: 'database', ingredients: ['rice'], allergies: [] });
      expect(res.status).toBe(200);
      const titles = res.body.results.map((r: { title: string }) => r.title);
      expect(titles).toContain('Plain Rice');
      expect(titles).not.toContain('Cheese Rice');
    });

    it('plan/week: useProfile=false and empty allergies still send profile allergies', async () => {
      const token = await authedToken();
      await setAllergies(['peanuts']);
      mockedWeek.mockResolvedValueOnce({
        success: true,
        strategy: 'heuristic',
        days: [],
      });
      const res = await request(app)
        .post('/api/ai/plan/week')
        .set('Authorization', `Bearer ${token}`)
        .send({ useProfile: false, allergies: [] });
      expect(res.status).toBe(200);
      expect(mockedWeek).toHaveBeenCalledWith(expect.objectContaining({ allergies: ['peanuts'] }));
    });

    it('rag/query: sends profile allergies to the AI service', async () => {
      const token = await authedToken();
      await setAllergies(['dairy']);
      mockedRagQuery.mockResolvedValueOnce({
        success: true,
        answer: 'ok',
        recipes: [],
        method: 'rag_fallback',
        rag_available: true,
      });
      const res = await request(app)
        .post('/api/ai/rag/query')
        .set('Authorization', `Bearer ${token}`)
        .send({ question: 'what pasta do you have?', allergies: [] });
      expect(res.status).toBe(200);
      expect(mockedRagQuery).toHaveBeenCalledWith(
        expect.objectContaining({ allergies: ['dairy'] })
      );
    });

    it('agent/chat: client allergies cannot replace profile allergies', async () => {
      const token = await authedToken();
      await setAllergies(['dairy']);
      mockedAgentChat.mockResolvedValueOnce({
        success: true,
        reply: 'ok',
        tool_traces: [],
        actions: [],
        method: 'agentic',
      });
      const res = await request(app)
        .post('/api/ai/agent/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ message: 'ideas?', allergies: [] });
      expect(res.status).toBe(200);
      expect(mockedAgentChat).toHaveBeenCalledWith(
        expect.objectContaining({ allergies: ['dairy'] })
      );
    });
  });
});
