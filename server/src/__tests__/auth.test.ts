import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { Recipe, COMMUNITY_OWNER_ID } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { DeletionRequest } from '../models/DeletionRequest';

const app = createApp();

beforeAll(async () => {
  await connectInMemoryDB();
  await User.syncIndexes();
});
afterEach(async () => {
  await clearDB();
});
afterAll(async () => {
  await disconnectInMemoryDB();
});

describe('Auth routes', () => {
  const creds = {
    name: 'Alice',
    email: 'alice@example.com',
    password: 'longpass123',
    termsAccepted: true,
    dietaryConsent: true,
  };

  it('POST /api/auth/register creates a user and returns a token', async () => {
    const res = await request(app).post('/api/auth/register').send(creds);
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    // The JWT is set as an httpOnly cookie, never returned in the body.
    expect(String(res.headers["set-cookie"])).toMatch(/mealmate_token=/);
    expect(res.body.token).toBeUndefined();
    expect(res.body.user.email).toBe(creds.email);
    // The client stores this user and reads profile fields from it, so the
    // auth response must carry the full profile, not just id/name/email/role.
    expect(res.body.user.pantry).toEqual([]);
    expect(res.body.user.dietaryPreferences).toEqual([]);
    expect(res.body.user.allergies).toEqual([]);
    expect(res.body.user.password).toBeUndefined();
  });

  it('POST /api/auth/register rejects duplicate email', async () => {
    await request(app).post('/api/auth/register').send(creds);
    const res = await request(app).post('/api/auth/register').send(creds);
    expect(res.status).toBe(409);
  });

  it('concurrent registrations for one email: one 201, one 409, never 500', async () => {
    const [a, b] = await Promise.all([
      request(app).post('/api/auth/register').send(creds),
      request(app).post('/api/auth/register').send(creds),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await User.countDocuments({ email: creds.email })).toBe(1);
  });

  it('POST /api/auth/register validates input', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: 'A', email: 'bad', password: 'short' , termsAccepted: true, dietaryConsent: true });
    expect(res.status).toBe(400);
  });

  it('POST /api/auth/register rejects missing or false consent', async () => {
    const noConsent = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Bob', email: 'bob@example.com', password: 'longpass123' });
    expect(noConsent.status).toBe(400);
    const falseConsent = await request(app)
      .post('/api/auth/register')
      .send({ ...creds, email: 'carol@example.com', termsAccepted: false, dietaryConsent: false });
    expect(falseConsent.status).toBe(400);
  });

  it('POST /api/auth/login returns token for valid credentials', async () => {
    await request(app).post('/api/auth/register').send(creds);
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: creds.email, password: creds.password });
    expect(res.status).toBe(200);
    // The JWT is set as an httpOnly cookie, never returned in the body.
    expect(String(res.headers["set-cookie"])).toMatch(/mealmate_token=/);
    expect(res.body.token).toBeUndefined();
    // Same full-profile requirement as register (see above).
    expect(res.body.user.pantry).toEqual([]);
    expect(res.body.user.dietaryPreferences).toEqual([]);
    expect(res.body.user.allergies).toEqual([]);
    expect(res.body.user.password).toBeUndefined();
  });

  it('POST /api/auth/login rejects invalid password', async () => {
    await request(app).post('/api/auth/register').send(creds);
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: creds.email, password: 'wrongpass' , termsAccepted: true, dietaryConsent: true });
    expect(res.status).toBe(401);
  });

  it('GET /api/auth/me without a token returns guest, not 401', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.body.user).toBeNull();
    expect(res.body.scheduledDeletion).toBeNull();
  });

  it('GET /api/auth/me returns the current user', async () => {
    const reg = await request(app).post('/api/auth/register').send(creds);
    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${tokenFromCookie(reg)}`);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(creds.email);
    expect(res.body.user).not.toHaveProperty('password');
  });

  it('GET /api/auth/me/export exports user data bundle for GDPR portability', async () => {
    const reg = await request(app).post('/api/auth/register').send(creds);
    const res = await request(app)
      .post('/api/auth/me/export')
      .set('Authorization', `Bearer ${tokenFromCookie(reg)}`)
      .send({ password: creds.password });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.user.email).toBe(creds.email);
    expect(Array.isArray(res.body.mealPlans)).toBe(true);
    expect(Array.isArray(res.body.groceryLists)).toBe(true);
    expect(Array.isArray(res.body.authoredRecipes)).toBe(true);
  });

  it('DELETE /api/auth/me schedules deletion instead of deleting immediately', async () => {
    const reg = await request(app).post('/api/auth/register').send(creds);
    const res = await request(app)
      .delete('/api/auth/me')
      .set('Authorization', `Bearer ${tokenFromCookie(reg)}`)
      .send({ password: creds.password });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(typeof res.body.deleteAt).toBe('string');

    // Nothing is deleted at schedule time — the account lives until the
    // grace period ends, and the request records the scheduled date.
    expect(await User.findOne({ email: creds.email })).not.toBeNull();
    const user = await User.findOne({ email: creds.email });
    const scheduled = await DeletionRequest.findOne({ user: user!._id });
    expect(scheduled).not.toBeNull();
    expect(scheduled!.status).toBe('scheduled');
    expect(scheduled!.deleteAt!.getTime()).toBe(
      new Date(res.body.deleteAt).getTime()
    );
    // Default grace is 30 days.
    const days = (new Date(res.body.deleteAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);
  });

  it('DELETE /api/auth/me schedules deletion and keeps recipes as community recipes', async () => {
    const reg = await request(app).post('/api/auth/register').send(creds);
    const create = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${tokenFromCookie(reg)}`)
      .send({
        title: 'Community Soup',
        ingredients: [{ name: 'water' }],
        instructions: ['boil'],
        prepTime: 5,
        cookTime: 10,
        servings: 1,
        imageUrl: 'https://example.com/images/community-soup.jpg',
      });
    expect(create.status).toBe(201);
    const id = create.body.recipe.id ?? create.body.recipe._id;

    // Personal data that must be deleted in both branches — at the
    // scheduled date, by the sweep, not at schedule time.
    const user = await User.findOne({ email: creds.email });
    const plan = await MealPlan.create({ user: user!._id, weekStartDate: new Date('2026-01-05') });
    const list = await GroceryList.create({
      user: user!._id,
      items: [{ ingredient: 'tomato' }],
    });

    const res = await request(app)
      .delete('/api/auth/me')
      .set('Authorization', `Bearer ${tokenFromCookie(reg)}`)
      .send({ password: creds.password });
    expect(res.status).toBe(200);

    // Nothing is deleted yet: the user, the recipe, the plan and the
    // list all survive until the sweep runs at deleteAt. The request
    // records the default Leave choice.
    expect(await User.findOne({ email: creds.email })).not.toBeNull();
    const recipe = await Recipe.findById(id);
    expect(recipe).not.toBeNull();
    expect(String(recipe!.createdBy)).toBe(String(user!._id));
    expect(await MealPlan.findById(plan._id)).not.toBeNull();
    expect(await GroceryList.findById(list._id)).not.toBeNull();
    const scheduled = await DeletionRequest.findOne({ user: user!._id });
    expect(scheduled).not.toBeNull();
    expect(scheduled!.deleteRecipes).toBe(false);
  });

  it('DELETE /api/auth/me with deleteRecipes=true stores the Delete choice on the request', async () => {
    const reg = await request(app).post('/api/auth/register').send(creds);
    const create = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${tokenFromCookie(reg)}`)
      .send({
        title: 'Doomed Soup',
        ingredients: [{ name: 'water' }],
        instructions: ['boil'],
        prepTime: 5,
        cookTime: 10,
        servings: 1,
        imageUrl: 'https://example.com/images/doomed-soup.jpg',
      });
    expect(create.status).toBe(201);
    const id = create.body.recipe.id ?? create.body.recipe._id;

    const user = await User.findOne({ email: creds.email });
    const plan = await MealPlan.create({ user: user!._id, weekStartDate: new Date('2026-01-05') });
    const list = await GroceryList.create({
      user: user!._id,
      items: [{ ingredient: 'tomato' }],
    });

    const res = await request(app)
      .delete('/api/auth/me')
      .set('Authorization', `Bearer ${tokenFromCookie(reg)}`)
      .send({ deleteRecipes: true, password: creds.password });
    expect(res.status).toBe(200);

    // Still nothing deleted at schedule time — the sweep applies the
    // stored choice at deleteAt.
    expect(await User.findOne({ email: creds.email })).not.toBeNull();
    expect(await Recipe.findById(id)).not.toBeNull();
    expect(await MealPlan.findById(plan._id)).not.toBeNull();
    expect(await GroceryList.findById(list._id)).not.toBeNull();
    const scheduled = await DeletionRequest.findOne({ user: user!._id });
    expect(scheduled).not.toBeNull();
    expect(scheduled!.deleteRecipes).toBe(true);
  });

  it('DELETE /api/auth/me with deleteRecipes=false stores the Leave choice on the request', async () => {
    const reg = await request(app).post('/api/auth/register').send(creds);
    const create = await request(app)
      .post('/api/recipes')
      .set('Authorization', `Bearer ${tokenFromCookie(reg)}`)
      .send({
        title: 'Kept Soup',
        ingredients: [{ name: 'water' }],
        instructions: ['boil'],
        prepTime: 5,
        cookTime: 10,
        servings: 1,
        imageUrl: 'https://example.com/images/kept-soup.jpg',
      });
    expect(create.status).toBe(201);
    const id = create.body.recipe.id ?? create.body.recipe._id;

    const res = await request(app)
      .delete('/api/auth/me')
      .set('Authorization', `Bearer ${tokenFromCookie(reg)}`)
      .send({ deleteRecipes: false, password: creds.password });
    expect(res.status).toBe(200);

    expect(await User.findOne({ email: creds.email })).not.toBeNull();
    const recipe = await Recipe.findById(id);
    expect(recipe).not.toBeNull();
    expect(String(recipe!.createdBy)).not.toBe(String(COMMUNITY_OWNER_ID));
    const user = await User.findOne({ email: creds.email });
    const scheduled = await DeletionRequest.findOne({ user: user!._id });
    expect(scheduled).not.toBeNull();
    expect(scheduled!.deleteRecipes).toBe(false);
  });

  it('export and deletion require password re-confirmation', async () => {
    const reg = await request(app).post('/api/auth/register').send(creds);
    const auth = `Bearer ${tokenFromCookie(reg)}`;

    const noPasswordExport = await request(app)
      .post('/api/auth/me/export')
      .set('Authorization', auth)
      .send({});
    expect(noPasswordExport.status).toBe(400);

    const wrongPasswordExport = await request(app)
      .post('/api/auth/me/export')
      .set('Authorization', auth)
      .send({ password: 'wrongpass123' });
    expect(wrongPasswordExport.status).toBe(401);

    const headerExport = await request(app)
      .get('/api/auth/me/export')
      .set('Authorization', auth)
      .set('X-Password-Confirmation', creds.password);
    expect(headerExport.status).toBe(200);

    const noPasswordDelete = await request(app)
      .delete('/api/auth/me')
      .set('Authorization', auth)
      .send({});
    expect(noPasswordDelete.status).toBe(400);

    const wrongPasswordDelete = await request(app)
      .delete('/api/auth/me')
      .set('Authorization', auth)
      .send({ password: 'wrongpass123' });
    expect(wrongPasswordDelete.status).toBe(401);
    expect(await DeletionRequest.countDocuments({})).toBe(0);
  });

  it('logout revokes the presented JWT (tokenVersion bump)', async () => {
    const reg = await request(app).post('/api/auth/register').send(creds);
    const token = tokenFromCookie(reg);
    const before = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(before.status).toBe(200);

    const out = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${token}`);
    expect(out.status).toBe(200);

    const after = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(after.status).toBe(200);
    expect(after.body.user).toBeNull();

    // The account itself is fine: a fresh sign-in works.
    const backIn = await request(app)
      .post('/api/auth/login')
      .send({ email: creds.email, password: creds.password });
    expect(backIn.status).toBe(200);
  });

  it('login answers are generic: unknown email, wrong password, locked+wrong', async () => {
    await request(app).post('/api/auth/register').send(creds);
    await User.updateOne(
      { email: creds.email },
      { $set: { lockUntil: new Date(Date.now() + 15 * 60 * 1000) } }
    );

    const unknown = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.com', password: 'whatever123' });
    const wrongOnLocked = await request(app)
      .post('/api/auth/login')
      .send({ email: creds.email, password: 'wrongpass123' });
    expect(unknown.status).toBe(401);
    expect(wrongOnLocked.status).toBe(401);
    expect(wrongOnLocked.body.message).toBe(unknown.body.message);

    // Only the correct password learns the account is locked.
    const correctOnLocked = await request(app)
      .post('/api/auth/login')
      .send({ email: creds.email, password: creds.password });
    expect(correctOnLocked.status).toBe(401);
    expect(correctOnLocked.body.message).toMatch(/locked/i);
  });
});
