import request from 'supertest';
import { Types } from 'mongoose';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { Recipe } from '../models/Recipe';
import { RecipeSuggestion } from '../models/RecipeSuggestion';
import { User } from '../models/User';

const app = createApp();

const baseRecipe = {
  title: 'Momo',
  description: 'Steamed dumplings.',
  ingredients: [
    { name: 'flour', quantity: 200, unit: 'g' },
    { name: 'cabbage', quantity: 100, unit: 'g' },
  ],
  instructions: ['Make dough', 'Fill and steam'],
  cuisine: 'nepali',
  tags: ['dumpling'],
  prepTime: 20,
  cookTime: 15,
  servings: 4,
  imageUrl: 'https://example.com/images/momo.jpg',
};

const chef = { name: 'Chef', email: 'chef@example.com', password: 'longpass123' };
const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };

let token: string;
let adminToken: string;

beforeAll(async () => {
  await connectInMemoryDB();
  await Recipe.syncIndexes();
});

beforeEach(async () => {
  const reg = await request(app)
    .post('/api/auth/register')
    .send({ ...chef, termsAccepted: true, dietaryConsent: true });
  token = tokenFromCookie(reg);
  await User.create(admin);
  const login = await request(app)
    .post('/api/auth/login')
    .send({ email: admin.email, password: admin.password });
  adminToken = tokenFromCookie(login);
});

afterEach(async () => {
  await clearDB();
});

afterAll(async () => {
  await disconnectInMemoryDB();
});

async function createRecipe(payload: Record<string, unknown>, auth = token) {
  return request(app)
    .post('/api/recipes')
    .set('Authorization', `Bearer ${auth}`)
    .send(payload);
}

/** One duplicate submission: creates "Momo", then submits it again. */
async function createSuggestion() {
  const first = await createRecipe(baseRecipe);
  expect(first.status).toBe(201);
  const dup = await createRecipe({ ...baseRecipe, description: 'A better momo.' });
  expect(dup.status).toBe(200);
  expect(dup.body.duplicate).toBe(true);
  return { firstId: first.body.recipe.id as string, suggestionId: dup.body.suggestionId as string, dup };
}

describe('duplicate recipes on create', () => {
  it('turns an exact duplicate into a suggestion instead of a second recipe', async () => {
    const { firstId, suggestionId, dup } = await createSuggestion();
    expect(dup.body.existingRecipe._id).toBe(firstId);
    expect(dup.body.existingRecipe.title).toBe('Momo');

    // No second public recipe was created.
    expect(await Recipe.countDocuments()).toBe(1);

    // The suggestion holds the full submitted payload for the admin.
    const suggestion = await RecipeSuggestion.findById(suggestionId).lean();
    expect(suggestion).not.toBeNull();
    expect(suggestion?.status).toBe('pending');
    expect(String(suggestion?.targetRecipeId)).toBe(firstId);
    expect(suggestion?.title).toBe('Momo');
    expect(suggestion?.description).toBe('A better momo.');
    expect(suggestion?.ingredients).toHaveLength(2);
    expect(suggestion?.instructions).toEqual(['Make dough', 'Fill and steam']);
    const suggester = await User.findById(suggestion?.suggestedBy).select('email').lean();
    expect(suggester?.email).toBe(chef.email);
  });

  it('matches case-insensitively and across punctuation', async () => {
    const first = await createRecipe(baseRecipe);
    expect(first.status).toBe(201);

    const upper = await createRecipe({ ...baseRecipe, title: 'MOMO' });
    expect(upper.status).toBe(200);
    expect(upper.body.duplicate).toBe(true);

    const punct = await createRecipe({ ...baseRecipe, title: 'Momo!' });
    expect(punct.status).toBe(200);
    expect(punct.body.duplicate).toBe(true);
    expect(await Recipe.countDocuments()).toBe(1);
  });

  it('creates a different title normally, with no warnings', async () => {
    const res = await createRecipe({ ...baseRecipe, title: 'Thukpa' });
    expect(res.status).toBe(201);
    expect(res.body.warnings).toEqual([]);
  });

  it('warns on a near-match but still saves', async () => {
    const first = await createRecipe(baseRecipe);
    expect(first.status).toBe(201);

    const res = await createRecipe({ ...baseRecipe, title: 'Momo Soup' });
    expect(res.status).toBe(201);
    expect(res.body.warnings).toHaveLength(1);
    expect(res.body.warnings[0].title).toBe('Momo');
    expect(res.body.warnings[0]._id).toBe(first.body.recipe.id);
  });

  it('does not warn when titles are unrelated', async () => {
    await createRecipe(baseRecipe);
    const res = await createRecipe({ ...baseRecipe, title: 'Dal Bhat' });
    expect(res.status).toBe(201);
    expect(res.body.warnings).toEqual([]);
  });
});

describe('duplicate recipes on PATCH', () => {
  it('returns 409 when an edit collides with another recipe', async () => {
    const a = await createRecipe(baseRecipe);
    const b = await createRecipe({ ...baseRecipe, title: 'Thukpa' });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);

    const res = await request(app)
      .patch(`/api/recipes/${b.body.recipe.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Momo' });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/already exists/i);
    expect(res.body.details.existingRecipe._id).toBe(a.body.recipe.id);
    expect(res.body.details.existingRecipe.title).toBe('Momo');
  });

  it('returns 409 for a case-insensitive collision on PATCH', async () => {
    await createRecipe(baseRecipe);
    const b = await createRecipe({ ...baseRecipe, title: 'Thukpa' });
    const res = await request(app)
      .patch(`/api/recipes/${b.body.recipe.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'MOMO' });
    expect(res.status).toBe(409);
  });

  it('allows an edit suggestion that keeps its own title', async () => {
    await createRecipe(baseRecipe);
    const b = await createRecipe({ ...baseRecipe, title: 'Thukpa' });
    const res = await request(app)
      .patch(`/api/recipes/${b.body.recipe.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ description: 'Noodle soup.' });
    expect(res.status).toBe(200);
    expect(res.body.suggestion).toBe(true);
    // Not applied yet — the admin decides.
    const stored = await Recipe.findById(b.body.recipe.id).lean();
    expect(stored?.description).toBe('Steamed dumplings.');
  });

  it('applies an edit suggestion onto the target, title included', async () => {
    const first = await createRecipe(baseRecipe);
    const res = await request(app)
      .patch(`/api/recipes/${first.body.recipe.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Momo (steamed)', description: 'Better dumplings.', servings: 6 });
    expect(res.status).toBe(200);
    expect(res.body.suggestion).toBe(true);

    const applied = await request(app)
      .post(`/api/admin/recipe-suggestions/${res.body.suggestionId}/apply`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(applied.status).toBe(200);

    const target = await Recipe.findById(first.body.recipe.id).lean();
    expect(target?.title).toBe('Momo (steamed)');
    expect(target?.description).toBe('Better dumplings.');
    expect(target?.servings).toBe(6);
    expect(await Recipe.countDocuments()).toBe(1);
  });
});

describe('duplicate recipes in bulk import', () => {
  it('skips the duplicate and still creates the rest', async () => {
    const existing = await createRecipe(baseRecipe);
    expect(existing.status).toBe(201);

    const res = await request(app)
      .post('/api/recipes/bulk')
      .set('Authorization', `Bearer ${token}`)
      .send({
        recipes: [
          { ...baseRecipe, description: 'Second momo.' },
          { ...baseRecipe, title: 'Dal Bhat' },
          { ...baseRecipe, title: 'Thukpa' },
        ],
      });
    expect(res.status).toBe(201);
    expect(res.body.count).toBe(2);
    expect(res.body.recipes.map((r: { title: string }) => r.title).sort()).toEqual([
      'Dal Bhat',
      'Thukpa',
    ]);
    expect(res.body.skipped).toHaveLength(1);
    expect(res.body.skipped[0].title).toBe('Momo');
    expect(res.body.skipped[0].reason).toMatch(/already exists/i);
    expect(res.body.skipped[0].existingRecipe._id).toBe(existing.body.recipe.id);
    // The skipped duplicate did NOT become a suggestion.
    expect(await RecipeSuggestion.countDocuments()).toBe(0);
    expect(await Recipe.countDocuments()).toBe(3);
  });

  it('skips a duplicate inside the same batch', async () => {
    const res = await request(app)
      .post('/api/recipes/bulk')
      .set('Authorization', `Bearer ${token}`)
      .send({
        recipes: [
          { ...baseRecipe, title: 'Sel Roti' },
          { ...baseRecipe, title: 'Sel Roti' },
        ],
      });
    expect(res.status).toBe(201);
    expect(res.body.count).toBe(1);
    expect(res.body.skipped).toHaveLength(1);
    expect(res.body.skipped[0].reason).toMatch(/in this import/i);
  });
});

describe('admin recipe suggestions', () => {
  it('lists suggestions, applies one onto the target, and rejects a second decision', async () => {
    const { firstId, suggestionId } = await createSuggestion();

    const list = await request(app)
      .get('/api/admin/recipe-suggestions')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(list.status).toBe(200);
    expect(list.body.suggestions).toHaveLength(1);
    const item = list.body.suggestions[0];
    expect(item.status).toBe('pending');
    expect(item.targetRecipe._id).toBe(firstId);
    expect(item.targetRecipe.title).toBe('Momo');
    expect(item.suggestedBy.email).toBe(chef.email);
    expect(item.suggestion.title).toBe('Momo');
    expect(item.suggestion.description).toBe('A better momo.');

    const filtered = await request(app)
      .get('/api/admin/recipe-suggestions?status=applied')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(filtered.body.suggestions).toEqual([]);

    const applied = await request(app)
      .post(`/api/admin/recipe-suggestions/${suggestionId}/apply`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(applied.status).toBe(200);
    expect(applied.body.suggestion.status).toBe('applied');
    expect(applied.body.recipe._id).toBe(firstId);

    // The target keeps its title/slug/_id but carries the new content.
    const target = await Recipe.findById(firstId).lean();
    expect(target?.title).toBe('Momo');
    expect(target?.description).toBe('A better momo.');
    // Apply re-verifies the merged recipe and stores the fresh record.
    expect(target?.verification?.checkedAt).toBeDefined();
    expect(await Recipe.countDocuments()).toBe(1);

    const again = await request(app)
      .post(`/api/admin/recipe-suggestions/${suggestionId}/apply`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(again.status).toBe(400);

    const discardApplied = await request(app)
      .post(`/api/admin/recipe-suggestions/${suggestionId}/discard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(discardApplied.status).toBe(400);
  });

  it('re-verifies on apply and refuses a gatekeeper-rejected suggestion', async () => {
    const first = await createRecipe(baseRecipe);
    const dup = await createRecipe({
      ...baseRecipe,
      ingredients: [{ name: 'bleach', quantity: 100, unit: 'ml' }],
      instructions: ['boil the bleach'],
    });
    expect(dup.body.duplicate).toBe(true);

    const applied = await request(app)
      .post(`/api/admin/recipe-suggestions/${dup.body.suggestionId}/apply`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(applied.status).toBe(400);

    const target = await Recipe.findById(first.body.recipe.id).lean();
    expect(target?.ingredients.map((i) => i.name)).toContain('flour');
    const suggestion = await RecipeSuggestion.findById(dup.body.suggestionId).lean();
    expect(suggestion?.status).toBe('pending');
  });

  it('refuses to apply a stale suggestion after the recipe changed', async () => {
    const { firstId, suggestionId } = await createSuggestion();
    const stored = await RecipeSuggestion.findById(suggestionId).lean();
    expect(stored?.baseRecipeUpdatedAt).toBeDefined();

    // A newer edit lands after the suggestion was made.
    await Recipe.updateOne(
      { _id: firstId },
      { $set: { description: 'Newer admin edit.' }, $inc: { __v: 1 } }
    );

    const list = await request(app)
      .get('/api/admin/recipe-suggestions')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(list.body.suggestions[0].stale).toBe(true);

    const applied = await request(app)
      .post(`/api/admin/recipe-suggestions/${suggestionId}/apply`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(applied.status).toBe(409);
    expect(applied.body.message).toMatch(/stale/i);

    // Newer edit kept; suggestion stays pending for discard.
    const target = await Recipe.findById(firstId).lean();
    expect(target?.description).toBe('Newer admin edit.');
    const suggestion = await RecipeSuggestion.findById(suggestionId).lean();
    expect(suggestion?.status).toBe('pending');
  });

  it('discards a pending suggestion and leaves the recipe untouched', async () => {
    const { firstId, suggestionId } = await createSuggestion();

    const discarded = await request(app)
      .post(`/api/admin/recipe-suggestions/${suggestionId}/discard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(discarded.status).toBe(200);
    expect(discarded.body.suggestion.status).toBe('discarded');

    const target = await Recipe.findById(firstId).lean();
    expect(target?.description).toBe('Steamed dumplings.');
    expect(await Recipe.countDocuments()).toBe(1);
  });

  it('returns 404 for an unknown suggestion and 400 for a bad id', async () => {
    const unknown = new Types.ObjectId().toString();
    const res = await request(app)
      .post(`/api/admin/recipe-suggestions/${unknown}/apply`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(404);

    const bad = await request(app)
      .post('/api/admin/recipe-suggestions/not-an-id/apply')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(bad.status).toBe(400);
  });

  it('requires the admin role', async () => {
    const asUser = await request(app)
      .get('/api/admin/recipe-suggestions')
      .set('Authorization', `Bearer ${token}`);
    expect(asUser.status).toBe(403);

    const noAuth = await request(app).get('/api/admin/recipe-suggestions');
    expect(noAuth.status).toBe(401);
  });
});
