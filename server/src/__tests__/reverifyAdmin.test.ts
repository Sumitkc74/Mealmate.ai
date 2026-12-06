import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { Recipe } from '../models/Recipe';
import { reverifyPendingRecipes } from '../controllers/recipeController';
import { verifyRecipe } from '../services/recipeVerifier';

// Mock only verifyRecipe: the AI-down result is what makes a recipe
// pending, and a throw is what counts as failed. Everything else in
// the module (tag helper, deterministic rules) stays real.
jest.mock('../services/recipeVerifier', () => ({
  ...jest.requireActual('../services/recipeVerifier'),
  verifyRecipe: jest.fn(),
}));
const mockedVerifyRecipe = verifyRecipe as jest.Mock;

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

const validRecipe = {
  title: 'Creamy Garlic Butter Pasta',
  description: 'Rich and savory pasta tossed in garlic and butter sauce.',
  ingredients: [
    { name: 'pasta', quantity: 250, unit: 'g' },
    { name: 'garlic', quantity: 4, unit: 'cloves' },
    { name: 'butter', quantity: 50, unit: 'g' },
    { name: 'parmesan cheese', quantity: 30, unit: 'g' },
  ],
  instructions: [
    'Boil salted water and cook pasta until al dente.',
    'Melt butter in a pan and sauté minced garlic until fragrant.',
    'Toss pasta in garlic butter and mix in grated parmesan cheese to serve.',
  ],
  cuisine: 'italian',
  prepTime: 10,
  cookTime: 15,
  servings: 2,
  imageUrl: 'https://example.com/images/garlic-butter-pasta.jpg',
};

// The AI check was unavailable: deterministic fallback, capped at
// needs_review, flagged as pending.
const aiUnavailableResult = {
  success: true,
  is_valid: true,
  score: 69,
  verdict: 'needs_review',
  aiUnavailable: true,
  summary: 'AI verification was unavailable, so title/ingredient coherence was not checked.',
  issues: [],
  detected_allergens: [],
  suggestions: [],
};

const verifiedResult = {
  success: true,
  is_valid: true,
  score: 95,
  verdict: 'verified',
  summary: 'Recipe verified! Safe, culinary-sound, and ready to publish.',
  issues: [],
  detected_allergens: [],
  suggestions: [],
};

beforeAll(async () => {
  await connectInMemoryDB();
  await Recipe.syncIndexes();
});

beforeEach(async () => {
  mockedVerifyRecipe.mockReset();
  mockedVerifyRecipe.mockResolvedValue(aiUnavailableResult);
  await User.create(admin);
  await User.create(regular);
});

afterEach(async () => {
  await clearDB();
});

afterAll(async () => {
  await disconnectInMemoryDB();
});

async function loginCookie(email: string, password: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return `mealmate_token=${tokenFromCookie(res)}`;
}

async function adminCookie(): Promise<string> {
  return loginCookie(admin.email, admin.password);
}

async function regularCookie(): Promise<string> {
  return loginCookie(regular.email, regular.password);
}

async function createPendingRecipe(
  cookie: string,
  title = 'Creamy Garlic Butter Pasta'
): Promise<string> {
  const res = await request(app)
    .post('/api/recipes')
    .set('Cookie', cookie)
    .send({ ...validRecipe, title });
  expect(res.status).toBe(201);
  expect(res.body.recipe.aiReviewPending).toBe(true);
  return res.body.recipe.id ?? res.body.recipe._id;
}

describe('POST /api/recipes/reverify-pending (admin gating, audit item #4)', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).post('/api/recipes/reverify-pending').send({});
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await regularCookie();
    const res = await request(app)
      .post('/api/recipes/reverify-pending')
      .set('Cookie', cookie)
      .send({});
    expect(res.status).toBe(403);
  });

  it('lets an admin re-verify a pending recipe and records the run', async () => {
    const userCookie = await regularCookie();
    const recipeId = await createPendingRecipe(userCookie);
    mockedVerifyRecipe.mockResolvedValueOnce(verifiedResult);

    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/recipes/reverify-pending')
      .set('Cookie', cookie)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      checked: 1,
      cleared: 1,
      stillPending: 0,
      failed: 0,
    });

    const after = await Recipe.findById(recipeId).lean();
    expect(after?.aiReviewPending).toBe(false);
    expect(after?.tags).not.toContain('needs-review');

    // The run is recorded for the status endpoint.
    const status = await request(app).get('/api/admin/reverify-status').set('Cookie', cookie);
    expect(status.status).toBe(200);
    expect(status.body.status.lastRun).toMatchObject({
      checked: 1,
      cleared: 1,
      stillPending: 0,
      failed: 0,
    });
    expect(status.body.status.lastRun.ranAt).toBeTruthy();
    expect(status.body.status.pendingCount).toBe(0);
  });

  it('leaves a pending recipe alone while AI is still unavailable', async () => {
    const userCookie = await regularCookie();
    await createPendingRecipe(userCookie);

    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/recipes/reverify-pending')
      .set('Cookie', cookie)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      checked: 0,
      cleared: 0,
      stillPending: 1,
      failed: 0,
    });
  });

  it('counts a recipe whose verification throws as failed', async () => {
    const userCookie = await regularCookie();
    const recipeId = await createPendingRecipe(userCookie);
    mockedVerifyRecipe.mockRejectedValueOnce(new Error('verification exploded'));

    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/recipes/reverify-pending')
      .set('Cookie', cookie)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      checked: 0,
      cleared: 0,
      stillPending: 1,
      failed: 1,
    });

    const after = await Recipe.findById(recipeId).lean();
    expect(after?.aiReviewPending).toBe(true);
  });
});

describe('GET /api/admin/reverify-status', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/admin/reverify-status');
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await regularCookie();
    const res = await request(app).get('/api/admin/reverify-status').set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('shows no pending recipes and a null last run on a fresh database', async () => {
    const cookie = await adminCookie();
    const res = await request(app).get('/api/admin/reverify-status').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.status).toMatchObject({
      pendingCount: 0,
      pending: [],
      lastRun: null,
    });
  });

  it('returns the pending list newest first and a null last run before any run', async () => {
    const userCookie = await regularCookie();
    const firstId = await createPendingRecipe(userCookie, 'First Soup');
    const secondId = await createPendingRecipe(userCookie, 'Second Soup');
    // Pin the order: two creates in one fast batch can share a
    // createdAt millisecond, so age the first one explicitly.
    await Recipe.updateOne(
      { _id: firstId },
      { $set: { createdAt: new Date(Date.now() - 60_000) } }
    );

    const cookie = await adminCookie();
    const res = await request(app).get('/api/admin/reverify-status').set('Cookie', cookie);

    expect(res.status).toBe(200);
    expect(res.body.status.pendingCount).toBe(2);
    expect(res.body.status.pending).toHaveLength(2);
    expect(res.body.status.pending[0].id).toBe(secondId);
    expect(res.body.status.pending[1].id).toBe(firstId);
    expect(res.body.status.pending[0]).toMatchObject({
      title: 'Second Soup',
      slug: expect.any(String),
    });
    expect(res.body.status.pending[0].createdAt).toBeTruthy();
    expect(res.body.status.lastRun).toBeNull();
  });

  it('records a run made directly by the interval path', async () => {
    // The 10-minute interval calls reverifyPendingRecipes() directly —
    // the same function records the run, so no HTTP trigger is needed.
    const userCookie = await regularCookie();
    await createPendingRecipe(userCookie);
    mockedVerifyRecipe.mockResolvedValueOnce(verifiedResult);

    const summary = await reverifyPendingRecipes();
    expect(summary).toMatchObject({
      checked: 1,
      cleared: 1,
      stillPending: 0,
      failed: 0,
    });

    const cookie = await adminCookie();
    const res = await request(app).get('/api/admin/reverify-status').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.status.lastRun).toMatchObject({
      checked: 1,
      cleared: 1,
      stillPending: 0,
      failed: 0,
    });
    expect(res.body.status.pendingCount).toBe(0);
  });
});

describe('reverify lock and per-item isolation', () => {
  it('concurrent runs share one run; a failing item does not abort the rest', async () => {
    const cookie = await regularCookie();
    await createPendingRecipe(cookie, 'First Pending Soup');
    await createPendingRecipe(cookie, 'Second Pending Soup');
    mockedVerifyRecipe.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(verifiedResult);
    const [a, b] = await Promise.all([reverifyPendingRecipes(), reverifyPendingRecipes()]);
    expect(a).toEqual(b);
    expect(a.checked).toBe(1);
    expect(a.failed).toBe(1);
    expect(a.stillPending).toBe(1);
  });
});
