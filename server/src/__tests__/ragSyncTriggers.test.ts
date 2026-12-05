import request from 'supertest';
import { Types } from 'mongoose';
import { createApp } from '../app';
import {
  connectReplicaSetDB,
  clearDB,
  disconnectReplicaSetDB,
} from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { Recipe } from '../models/Recipe';
import { ragIndex, verifyRecipeWithAiService } from '../services/aiClient';
import { saveGeneratedRecipe } from '../services/chatActions';
import { resumeDeletionWorker } from '../services/accountDeletion';

// Every recipe-mutating path must refresh the AI index. The AI service
// is mocked at the aiClient level: ragIndex records syncs, and recipe
// verification fails (service unreachable) so the deterministic
// fallback runs, as in the unmocked suites.
jest.mock('../services/aiClient', () => ({
  ...jest.requireActual('../services/aiClient'),
  ragIndex: jest.fn(),
  verifyRecipeWithAiService: jest.fn(),
}));

const mockedRagIndex = ragIndex as unknown as jest.Mock;
const mockedVerify = verifyRecipeWithAiService as unknown as jest.Mock;

const app = createApp();

const admin = {
  name: 'Admin',
  email: 'admin@example.com',
  password: 'adminpass123',
  role: 'admin' as const,
};
const regular = {
  name: 'Regular',
  email: 'regular@example.com',
  password: 'regularpass123',
};

const baseRecipe = {
  title: 'Tomato Basil Pasta',
  description: 'Pasta tossed with tomatoes, basil, and garlic.',
  ingredients: [
    { name: 'pasta', quantity: 250, unit: 'g' },
    { name: 'tomato', quantity: 3 },
    { name: 'basil', quantity: 10, unit: 'g' },
    { name: 'garlic', quantity: 2, unit: 'cloves' },
  ],
  instructions: ['Boil pasta.', 'Toss with tomato, basil, and garlic.'],
  cuisine: 'italian',
  prepTime: 10,
  cookTime: 15,
  servings: 2,
  imageUrl: 'https://example.com/images/tomato-basil-pasta.jpg',
};

beforeAll(async () => {
  // Restore runs in a transaction, so this suite needs a replica set.
  await connectReplicaSetDB();
});

beforeEach(async () => {
  await User.create(admin);
  await User.create(regular);
  mockedRagIndex.mockReset();
  mockedRagIndex.mockImplementation(
    async (recipes: unknown[]) => ({
      success: true,
      indexed: recipes.length,
    })
  );
  mockedVerify.mockReset();
  mockedVerify.mockRejectedValue(new Error('ai-service unavailable'));
});

afterEach(async () => {
  resumeDeletionWorker();
  await clearDB();
});

afterAll(async () => {
  await disconnectReplicaSetDB();
});

async function loginCookie(email: string, password: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return `mealmate_token=${tokenFromCookie(res)}`;
}

/** Syncs are fire-and-forget; wait until ragIndex has been called. */
async function expectSyncWithTitle(title: string): Promise<void> {
  for (let i = 0; i < 50 && mockedRagIndex.mock.calls.length === 0; i++) {
    await new Promise((res) => setTimeout(res, 20));
  }
  expect(mockedRagIndex).toHaveBeenCalled();
  const payload = mockedRagIndex.mock.calls.at(-1)?.[0] as Array<{
    title: string;
  }>;
  expect(payload.map((r) => r.title)).toContain(title);
  // Full replace, not upsert.
  expect(mockedRagIndex.mock.calls.at(-1)?.[1]).toBe(false);
}

describe('RAG sync triggers', () => {
  it('syncs after a manual recipe create', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .post('/api/recipes')
      .set('Cookie', cookie)
      .send(baseRecipe);
    expect(res.status).toBe(201);
    await expectSyncWithTitle(baseRecipe.title);
  });

  it('syncs after a bulk import that created recipes', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .post('/api/recipes/bulk')
      .set('Cookie', cookie)
      .send({
        recipes: [
          baseRecipe,
          { ...baseRecipe, title: 'Garlic Butter Rice' },
        ],
      });
    expect(res.status).toBe(201);
    expect(res.body.count).toBe(2);
    await expectSyncWithTitle('Garlic Butter Rice');
  });

  it('does not sync when a bulk import created nothing', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const first = await request(app)
      .post('/api/recipes/bulk')
      .set('Cookie', cookie)
      .send({ recipes: [baseRecipe] });
    expect(first.status).toBe(201);
    await expectSyncWithTitle(baseRecipe.title);
    mockedRagIndex.mockClear();

    const second = await request(app)
      .post('/api/recipes/bulk')
      .set('Cookie', cookie)
      .send({ recipes: [baseRecipe] });
    expect(second.status).toBe(201);
    expect(second.body.count).toBe(0);
    await new Promise((res) => setTimeout(res, 100));
    expect(mockedRagIndex).not.toHaveBeenCalled();
  });

  it('syncs after a chat-created recipe is saved', async () => {
    const user = await User.findOne({ email: regular.email });
    const saved = await saveGeneratedRecipe(String(user!._id), {
      title: 'Chat Lentil Soup',
      description: 'A warming lentil soup.',
      cuisine: 'indian',
      tags: ['dinner'],
      ingredients: [
        { name: 'lentils', quantity: 200, unit: 'g' },
        { name: 'onion', quantity: 1 },
        { name: 'garlic', quantity: 2, unit: 'cloves' },
      ],
      instructions: ['Simmer lentils with onion and garlic.'],
      prep_time: 10,
      cook_time: 30,
      servings: 4,
      nutrition: { calories: 320 },
      difficulty: 'easy',
      source: 'ai-generated',
      image_url: 'https://example.com/images/chat-lentil-soup.jpg',
    });
    expect(saved).not.toBeNull();
    await expectSyncWithTitle('Chat Lentil Soup');
  });

  it('syncs after a backup restore', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const recipeId = new Types.ObjectId();
    const now = new Date().toISOString();
    const collections = {
      users: [],
      recipes: [
        {
          _id: String(recipeId),
          title: 'Restored Momo',
          slug: 'restored-momo',
          description: 'Steamed dumplings.',
          ingredients: [{ name: 'flour', quantity: 300, unit: 'g' }],
          instructions: ['Steam the momo.'],
          cuisine: 'nepali',
          tags: [],
          prepTime: 30,
          cookTime: 15,
          servings: 4,
          imageUrl: 'https://example.com/images/restored-momo.jpg',
          createdAt: now,
          updatedAt: now,
        },
      ],
    };
    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send({
        success: true,
        formatVersion: 1,
        exportedAt: now,
        counts: { users: 0, recipes: 1 },
        collections,
      });
    expect(res.status).toBe(200);
    await expectSyncWithTitle('Restored Momo');
  });

  it('syncs after a review-queue approval changes tags', async () => {
    const user = await User.findOne({ email: regular.email });
    const recipe = await Recipe.create({
      title: 'Pending Review Curry',
      ingredients: [{ name: 'rice', quantity: 200, unit: 'g' }],
      instructions: ['Cook.'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      imageUrl: 'https://example.com/images/pending-review-curry.jpg',
      tags: ['needs-review'],
      aiReviewPending: true,
      createdBy: user!._id,
    });
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .post(`/api/admin/review-queue/${recipe._id}/approve`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    await expectSyncWithTitle('Pending Review Curry');
  });

  it('syncs after reverify changes a pending recipe', async () => {
    const user = await User.findOne({ email: regular.email });
    await Recipe.create({
      title: 'Reverify Stew',
      description: 'A hearty stew with potatoes and carrots.',
      ingredients: [
        { name: 'potato', quantity: 3 },
        { name: 'carrot', quantity: 2 },
        { name: 'onion', quantity: 1 },
      ],
      instructions: ['Simmer everything together.'],
      prepTime: 10,
      cookTime: 40,
      servings: 4,
      imageUrl: 'https://example.com/images/reverify-stew.jpg',
      tags: ['needs-review'],
      aiReviewPending: true,
      createdBy: user!._id,
    });
    mockedVerify.mockResolvedValue({
      success: true,
      is_valid: true,
      score: 95,
      verdict: 'verified',
      summary: 'Looks good.',
      issues: [],
      detected_allergens: [],
      suggestions: [],
    });
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .post('/api/recipes/reverify-pending')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.checked).toBe(1);
    await expectSyncWithTitle('Reverify Stew');
  });
});
