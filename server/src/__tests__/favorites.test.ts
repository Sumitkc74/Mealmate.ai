import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { Recipe } from '../models/Recipe';

const app = createApp();

const UNKNOWN_ID = '111111111111111111111111';

beforeAll(async () => {
  await connectInMemoryDB();
});

afterEach(async () => {
  await clearDB();
});

afterAll(async () => {
  await disconnectInMemoryDB();
});

async function registerCookie(): Promise<string> {
  const res = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Chef',
      email: 'chef@example.com',
      password: 'longpass123',
      termsAccepted: true,
      dietaryConsent: true,
    });
  expect(res.status).toBe(201);
  // New accounts start with an empty favorites list in the profile payload.
  expect(res.body.user.favoriteRecipes).toEqual([]);
  return `mealmate_token=${tokenFromCookie(res)}`;
}

async function makeRecipe(title = 'Favorite Soup'): Promise<string> {
  const recipe = await Recipe.create({
    title,
    ingredients: [{ name: 'tomato', quantity: 2, unit: 'cups' }],
    instructions: ['Boil the tomatoes.'],
    prepTime: 10,
    cookTime: 20,
    servings: 2,
  });
  return String(recipe._id);
}

describe('favorite recipes', () => {
  it('requires auth to save and unsave', async () => {
    const id = await makeRecipe();
    const save = await request(app).post(`/api/recipes/${id}/favorite`);
    expect(save.status).toBe(401);
    const unsave = await request(app).delete(`/api/recipes/${id}/favorite`);
    expect(unsave.status).toBe(401);
  });

  it('saves a favorite idempotently and returns the list', async () => {
    const cookie = await registerCookie();
    const id = await makeRecipe();

    const first = await request(app)
      .post(`/api/recipes/${id}/favorite`)
      .set('Cookie', cookie);
    expect(first.status).toBe(200);
    expect(first.body.favoriteRecipes).toEqual([id]);

    const again = await request(app)
      .post(`/api/recipes/${id}/favorite`)
      .set('Cookie', cookie);
    expect(again.status).toBe(200);
    expect(again.body.favoriteRecipes).toEqual([id]);

    const user = await User.findOne({ email: 'chef@example.com' });
    expect((user?.favoriteRecipes ?? []).map(String)).toEqual([id]);
  });

  it('unsaves a favorite idempotently', async () => {
    const cookie = await registerCookie();
    const id = await makeRecipe();
    await request(app).post(`/api/recipes/${id}/favorite`).set('Cookie', cookie);

    const removed = await request(app)
      .delete(`/api/recipes/${id}/favorite`)
      .set('Cookie', cookie);
    expect(removed.status).toBe(200);
    expect(removed.body.favoriteRecipes).toEqual([]);

    const again = await request(app)
      .delete(`/api/recipes/${id}/favorite`)
      .set('Cookie', cookie);
    expect(again.status).toBe(200);
    expect(again.body.favoriteRecipes).toEqual([]);
  });

  it('404s when the recipe does not exist', async () => {
    const cookie = await registerCookie();
    const save = await request(app)
      .post(`/api/recipes/${UNKNOWN_ID}/favorite`)
      .set('Cookie', cookie);
    expect(save.status).toBe(404);
    const unsave = await request(app)
      .delete(`/api/recipes/${UNKNOWN_ID}/favorite`)
      .set('Cookie', cookie);
    expect(unsave.status).toBe(404);
  });

  it('clears a dangling favorite whose recipe was deleted', async () => {
    const cookie = await registerCookie();
    const id = await makeRecipe();
    await request(app).post(`/api/recipes/${id}/favorite`).set('Cookie', cookie);
    await Recipe.deleteOne({ _id: id });

    const removed = await request(app)
      .delete(`/api/recipes/${id}/favorite`)
      .set('Cookie', cookie);
    expect(removed.status).toBe(200);
    expect(removed.body.favoriteRecipes).toEqual([]);

    const user = await User.findOne({ email: 'chef@example.com' });
    expect((user?.favoriteRecipes ?? []).map(String)).toEqual([]);

    // Once cleared, the missing recipe is a plain 404 again, and saving
    // a missing recipe still 404s.
    const again = await request(app)
      .delete(`/api/recipes/${id}/favorite`)
      .set('Cookie', cookie);
    expect(again.status).toBe(404);
    const save = await request(app)
      .post(`/api/recipes/${id}/favorite`)
      .set('Cookie', cookie);
    expect(save.status).toBe(404);
  });

  it('exposes favoriteRecipes on the profile payload', async () => {
    const cookie = await registerCookie();
    const id = await makeRecipe();
    await request(app).post(`/api/recipes/${id}/favorite`).set('Cookie', cookie);

    const me = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(200);
    expect(me.body.user.favoriteRecipes).toEqual([id]);
  });

  it('filters favorites before pagination; signed-out gets an empty page', async () => {
    const cookie = await registerCookie();
    const favId = await makeRecipe('Old Favorite');
    await makeRecipe('Newer One');
    await makeRecipe('Newer Two');
    await request(app).post(`/api/recipes/${favId}/favorite`).set('Cookie', cookie);

    // Favorite is oldest, so page 1 of 1-per-page unfiltered would miss it.
    const res = await request(app)
      .get('/api/recipes?favoritesOnly=true&limit=1&page=1')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.items.map((r: { title: string }) => r.title)).toEqual([
      'Old Favorite',
    ]);

    const signedOut = await request(app).get(
      '/api/recipes?favoritesOnly=true'
    );
    expect(signedOut.status).toBe(200);
    expect(signedOut.body.total).toBe(0);
    expect(signedOut.body.items).toEqual([]);
  });

  it('concurrent favorite changes do not overwrite each other', async () => {
    const cookie = await registerCookie();
    const a = await makeRecipe('Soup A');
    const b = await makeRecipe('Soup B');
    const c = await makeRecipe('Soup C');
    await request(app).post(`/api/recipes/${c}/favorite`).set('Cookie', cookie);
    // Two tabs from the same base list: save A, save B, unsave C at once.
    const results = await Promise.all([
      request(app).post(`/api/recipes/${a}/favorite`).set('Cookie', cookie),
      request(app).post(`/api/recipes/${b}/favorite`).set('Cookie', cookie),
      request(app).delete(`/api/recipes/${c}/favorite`).set('Cookie', cookie),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const user = await User.findOne({ email: 'chef@example.com' });
    expect((user?.favoriteRecipes ?? []).map(String).sort()).toEqual([a, b].sort());
  });
});
