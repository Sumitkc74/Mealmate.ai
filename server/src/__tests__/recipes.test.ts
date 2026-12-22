import request from 'supertest';
import { createApp } from '../app';
import { connectReplicaSetDB, clearDB, disconnectReplicaSetDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { Recipe, COMMUNITY_OWNER_ID } from '../models/Recipe';
import { RecipeSuggestion } from '../models/RecipeSuggestion';
import { User } from '../models/User';

const app = createApp();

const baseRecipe = {
  title: 'Spaghetti Aglio e Olio',
  description: 'Garlic, oil, chili, parsley over pasta.',
  ingredients: [
    { name: 'spaghetti', quantity: 200, unit: 'g' },
    { name: 'garlic', quantity: 4 },
    { name: 'olive oil', quantity: 60, unit: 'ml' },
  ],
  instructions: ['Boil pasta', 'Sauté garlic', 'Toss together'],
  cuisine: 'italian',
  tags: ['quick', 'vegetarian'],
  prepTime: 5,
  cookTime: 10,
  servings: 2,
  imageUrl: 'https://example.com/images/spaghetti-aglio-e-olio.jpg',
};

let token: string;

beforeAll(async () => {
  await connectReplicaSetDB();
  await Recipe.syncIndexes();
});
beforeEach(async () => {
  const reg = await request(app)
    .post('/api/auth/register')
    .send({ name: 'Chef', email: 'chef@example.com', password: 'longpass123' , termsAccepted: true, dietaryConsent: true });
  token = tokenFromCookie(reg);
});
afterEach(async () => {
  await clearDB();
});
afterAll(async () => {
  await disconnectReplicaSetDB();
});

describe('Recipe routes', () => {
  it('requires auth to create', async () => {
    const res = await request(app).post('/api/recipes').send(baseRecipe);
    expect(res.status).toBe(401);
  });

  it('creates a recipe', async () => {
    const res = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(baseRecipe);
    expect(res.status).toBe(201);
    expect(res.body.recipe.slug).toMatch(/^spaghetti-aglio-e-olio-/);
    expect(res.body.recipe.totalTime).toBe(15);
  });

  it('public list/detail strip createdBy and verification; admin detail keeps them', async () => {
    const create = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(baseRecipe);
    expect(create.status).toBe(201);
    const id = create.body.recipe.id;

    const list = await request(app).get('/api/recipes');
    expect(list.status).toBe(200);
    const listed = list.body.items.find(
      (r: { _id?: string; id?: string }) => String(r._id ?? r.id) === String(id)
    );
    expect(listed).toBeTruthy();
    expect(listed).not.toHaveProperty('createdBy');
    expect(listed).not.toHaveProperty('verification');

    const guestDetail = await request(app).get(`/api/recipes/${id}`);
    expect(guestDetail.status).toBe(200);
    expect(guestDetail.body.recipe).not.toHaveProperty('createdBy');
    expect(guestDetail.body.recipe).not.toHaveProperty('verification');

    const userDetail = await request(app)
      .get(`/api/recipes/${id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(userDetail.body.recipe).not.toHaveProperty('createdBy');
    expect(userDetail.body.recipe).not.toHaveProperty('verification');

    await User.create({
      name: 'Admin',
      email: 'admin@example.com',
      password: 'adminpass123',
      role: 'admin',
    });
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@example.com', password: 'adminpass123' });
    const adminDetail = await request(app)
      .get(`/api/recipes/${id}`)
      .set('Authorization', `Bearer ${tokenFromCookie(login)}`);
    expect(adminDetail.body.recipe).toHaveProperty('createdBy');
    expect(adminDetail.body.recipe).toHaveProperty('verification');
  });

  it('create and update carry the AI cost limiter (verification is AI-backed)', async () => {
    const create = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(baseRecipe);
    expect(create.status).toBe(201);
    expect(create.headers['ratelimit-limit']).toBe('30');

    const update = await request(app)
      .patch(`/api/recipes/${create.body.recipe.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ description: 'Updated description for limiter check.' });
    expect(update.status).toBe(200);
    expect(update.headers['ratelimit-limit']).toBe('30');
  });

  it('persists the gatekeeper verification result on create', async () => {
    const res = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(baseRecipe);
    expect(res.status).toBe(201);
    const stored = await Recipe.findById(res.body.recipe.id);
    expect(stored?.verification).toBeTruthy();
    expect(typeof stored?.verification?.score).toBe('number');
    expect(['verified', 'needs_review', 'rejected']).toContain(
      stored?.verification?.verdict
    );
    expect(stored?.verification?.summary).toBeTruthy();
    expect(Array.isArray(stored?.verification?.issues)).toBe(true);
    expect(stored?.verification?.checkedAt).toBeInstanceOf(Date);
  });

  it('records the image source from the image URL host', async () => {
    const wikimedia = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...baseRecipe, title: 'Wiki Dish', imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/2/dish.jpg' });
    expect(wikimedia.status).toBe(201);
    expect(wikimedia.body.recipe.imageSource).toBe('wikimedia');

    const credited = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send({
        ...baseRecipe,
        title: 'Credited Wiki Dish',
        imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/2/Kwati_2.jpg',
        imageCredit: {
          title: 'Kwati_2.jpg',
          creator: '<b>Jane &amp; Co</b>',
          license: 'CC BY 4.0',
          licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
          sourceUrl: 'https://commons.wikimedia.org/wiki/File:Kwati_2.jpg',
        },
      });
    expect(credited.status).toBe(201);
    expect(credited.body.recipe.imageCredit).toMatchObject({
      creator: 'Jane & Co',
      license: 'CC BY 4.0',
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Kwati_2.jpg',
    });

    const pollinations = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...baseRecipe, title: 'Pollinations Dish', imageUrl: 'https://image.pollinations.ai/prompt/a%20bowl%20of%20soup' });
    expect(pollinations.status).toBe(201);
    expect(pollinations.body.recipe.imageSource).toBe('pollinations');

    const userUrl = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(baseRecipe);
    expect(userUrl.status).toBe(201);
    expect(userUrl.body.recipe.imageSource).toBe('user');
  });

  it('rejects a recipe without an image', async () => {
    const { imageUrl, ...noImageRecipe } = baseRecipe;
    expect(imageUrl).toBeTruthy();
    const res = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(noImageRecipe);
    expect(res.status).toBe(400);
  });

  it('rejects a server-relative imageUrl: the disk is only a cache, never persistent storage', async () => {
    const res = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...baseRecipe, title: 'Cached Dish', imageUrl: '/static/recipe-images/abc123.jpg' });
    expect(res.status).toBe(400);
  });

  it('returns 404 (not 400) for a slug URL', async () => {
    const res = await request(app).get('/api/recipes/pho-mqa0sdys');
    expect(res.status).toBe(404);
    expect(res.body.message).toMatch(/not found/i);
  });

  it('rejects invalid recipe payload', async () => {
    const res = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...baseRecipe, prepTime: -1 });
    expect(res.status).toBe(400);
  });

  it('lists recipes with pagination', async () => {
    for (let i = 0; i < 3; i++) {
      await request(app)
        .post('/api/recipes')
        .set('Authorization', `Bearer ${token}`)
        .send({ ...baseRecipe, title: `Recipe ${i}` });
    }
    const res = await request(app).get('/api/recipes?limit=2&page=1');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.pages).toBe(2);
  });

  it('searches by text query', async () => {
    await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(baseRecipe);
    await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...baseRecipe, title: 'Pancakes', tags: ['breakfast'] });

    const res = await request(app).get('/api/recipes?q=spaghetti');
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThanOrEqual(1);
    expect(res.body.items[0].title.toLowerCase()).toContain('spaghetti');
  });

  it('filters by cuisine and tag', async () => {
    await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(baseRecipe);

    const res = await request(app).get('/api/recipes?cuisine=italian&tag=vegetarian');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
  });

  it('holds an owner edit as an admin suggestion and forbids owner delete', async () => {
    const create = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(baseRecipe);
    const id = create.body.recipe.id ?? create.body.recipe._id;

    const update = await request(app)
      .patch(`/api/recipes/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ servings: 4 });
    expect(update.status).toBe(200);
    expect(update.body.suggestion).toBe(true);
    expect(update.body.suggestionId).toBeTruthy();

    // The library recipe is untouched until the admin applies.
    const fetch = await request(app).get(`/api/recipes/${id}`);
    expect(fetch.status).toBe(200);
    expect(fetch.body.recipe.servings).toBe(2);

    const suggestion = await RecipeSuggestion.findById(update.body.suggestionId).lean();
    expect(suggestion?.status).toBe('pending');
    expect(String(suggestion?.targetRecipeId)).toBe(id);
    expect(suggestion?.servings).toBe(4);

    const del = await request(app)
      .delete(`/api/recipes/${id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(del.status).toBe(403);
    expect(await Recipe.findById(id)).not.toBeNull();
  });

  it('lets another user suggest an edit instead of applying it', async () => {
    const create = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(baseRecipe);
    const id = create.body.recipe.id ?? create.body.recipe._id;

    const reg2 = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Eve', email: 'eve@example.com', password: 'longpass123' , termsAccepted: true, dietaryConsent: true });

    const res = await request(app)
      .patch(`/api/recipes/${id}`)
      .set('Authorization', `Bearer ${tokenFromCookie(reg2)}`)
      .send({ servings: 99 });
    expect(res.status).toBe(200);
    expect(res.body.suggestion).toBe(true);
    const stored = await Recipe.findById(id).lean();
    expect(stored?.servings).toBe(2);
  });

  it('holds a community-recipe edit as a suggestion and keeps community ownership', async () => {
    const create = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(baseRecipe);
    const id = create.body.recipe.id ?? create.body.recipe._id;

    await Recipe.findByIdAndUpdate(id, { createdBy: COMMUNITY_OWNER_ID });

    const reg2 = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Eve', email: 'eve@example.com', password: 'longpass123' , termsAccepted: true, dietaryConsent: true });

    const res = await request(app)
      .patch(`/api/recipes/${id}`)
      .set('Authorization', `Bearer ${tokenFromCookie(reg2)}`)
      .send({ servings: 6 });
    expect(res.status).toBe(200);
    expect(res.body.suggestion).toBe(true);
    const stored = await Recipe.findById(id).lean();
    expect(stored?.servings).toBe(2);
    expect(String(stored?.createdBy)).toBe(String(COMMUNITY_OWNER_ID));
  });

  it('forbids a signed-in user deleting a community recipe', async () => {
    const create = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(baseRecipe);
    const id = create.body.recipe.id ?? create.body.recipe._id;

    await Recipe.findByIdAndUpdate(id, { createdBy: COMMUNITY_OWNER_ID });

    const reg2 = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Eve', email: 'eve@example.com', password: 'longpass123' , termsAccepted: true, dietaryConsent: true });

    const del = await request(app)
      .delete(`/api/recipes/${id}`)
      .set('Authorization', `Bearer ${tokenFromCookie(reg2)}`);
    expect(del.status).toBe(403);
    expect(await Recipe.findById(id)).not.toBeNull();
  });

  it('admin update preserves credit on unchanged imageUrl, clears it on a new URL', async () => {
    const credit = {
      title: 'Kwati_2.jpg',
      creator: 'Jane Co',
      license: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Kwati_2.jpg',
    };
    const create = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send({
        ...baseRecipe,
        title: 'Credit Keep Dish',
        imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/2/Kwati_2.jpg',
        imageCredit: credit,
      });
    expect(create.status).toBe(201);
    const id = create.body.recipe.id ?? create.body.recipe._id;

    await User.create({
      name: 'Admin',
      email: 'admin-credit@example.com',
      password: 'adminpass123',
      role: 'admin',
    });
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin-credit@example.com', password: 'adminpass123' });
    const adminToken = tokenFromCookie(login);

    // Same URL resubmitted, no credit in the body: credit survives.
    const same = await request(app)
      .patch(`/api/recipes/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/2/Kwati_2.jpg' });
    expect(same.status).toBe(200);
    expect(same.body.recipe.imageCredit).toMatchObject({ creator: 'Jane Co', license: 'CC BY 4.0' });

    // New URL, no credit: old credit must not carry over.
    const changed = await request(app)
      .patch(`/api/recipes/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/3/4/Other.jpg' });
    expect(changed.status).toBe(200);
    expect(changed.body.recipe.imageCredit ?? null).toBeNull();
  });

  it('lets the admin edit and delete a recipe directly', async () => {
    const create = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(baseRecipe);
    const id = create.body.recipe.id ?? create.body.recipe._id;

    await User.create({
      name: 'Admin',
      email: 'admin@example.com',
      password: 'adminpass123',
      role: 'admin',
    });
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@example.com', password: 'adminpass123' });
    const adminToken = tokenFromCookie(login);

    const update = await request(app)
      .patch(`/api/recipes/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ servings: 4 });
    expect(update.status).toBe(200);
    expect(update.body.suggestion).toBeUndefined();
    expect(update.body.recipe.servings).toBe(4);
    expect(await RecipeSuggestion.countDocuments()).toBe(0);

    const del = await request(app)
      .delete(`/api/recipes/${id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(del.status).toBe(200);

    const fetch = await request(app).get(`/api/recipes/${id}`);
    expect(fetch.status).toBe(404);
  });
});

describe('slug lookup', () => {
  it('resolves a real slug and 404s an invalid one (never 400/500)', async () => {
    const create = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(baseRecipe);
    const slug = create.body.recipe.slug;
    const bySlug = await request(app).get(`/api/recipes/${slug}`);
    expect(bySlug.status).toBe(200);
    expect(bySlug.body.recipe.slug).toBe(slug);
    for (const bad of ['no-such-recipe-xyz', '%20%20', 'not%20a%20slug!', 'abcdefghijkl']) {
      const res = await request(app).get(`/api/recipes/${bad}`);
      expect(res.status).toBe(404);
    }
  });

  it('list supports offset with total', async () => {
    for (let i = 0; i < 3; i += 1) {
      await request(app)
        .post('/api/recipes')
        .set('Authorization', `Bearer ${token}`)
        .send({ ...baseRecipe, title: `Offset Dish ${i}` });
    }
    const res = await request(app).get('/api/recipes?limit=2&offset=2');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.offset).toBe(2);
    expect(res.body.items).toHaveLength(1);
  });
});
