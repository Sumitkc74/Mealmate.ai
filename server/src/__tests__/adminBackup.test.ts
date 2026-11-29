import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { env } from '../config/env';
import { User } from '../models/User';
import { Recipe } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { DeletionRequest } from '../models/DeletionRequest';
import { tokenFromCookie } from '../test/auth';

const app = createApp();

const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };

beforeAll(async () => {
  await connectInMemoryDB();
});

beforeEach(async () => {
  const regularUser = await User.create(regular);
  await User.create(admin);
  await Recipe.create({
    title: 'Backup Test Soup',
    ingredients: [{ name: 'water', quantity: 1, unit: 'cup' }],
    instructions: ['Boil.'],
    prepTime: 5,
    cookTime: 10,
    servings: 2,
    createdBy: regularUser._id,
  });
  await MealPlan.create({ user: regularUser._id, weekStartDate: new Date() });
  await GroceryList.create({ user: regularUser._id, items: [{ ingredient: 'water' }] });
  await DeletionRequest.create({
    user: regularUser._id,
    contactEmail: 'contact@example.com',
    claimedName: 'Regular',
  });
});

afterEach(async () => {
  await clearDB();
  env.BACKUP_TOKEN = undefined;
});

afterAll(async () => {
  await disconnectInMemoryDB();
});

async function loginCookie(email: string, password: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return `mealmate_token=${tokenFromCookie(res)}`;
}

describe('GET /api/admin/backup', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/admin/backup');
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app).get('/api/admin/backup').set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('returns all five collections for an admin session', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app).get('/api/admin/backup').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/mealmate-backup-.*\.json/);
    expect(res.body.counts).toEqual({
      users: 2,
      recipes: 1,
      mealPlans: 1,
      groceryLists: 1,
      deletionRequests: 1,
    });
    expect(res.body.collections.recipes[0].title).toBe('Backup Test Soup');
    expect(res.body.collections.deletionRequests[0].claimedName).toBe('Regular');
    // Password hashes are included (a restore must preserve logins);
    // reset-token and lockout fields stay out.
    const dumped = res.body.collections.users.find((u: { email: string }) => u.email === regular.email);
    expect(typeof dumped.password).toBe('string');
    expect(dumped.password.startsWith('$2')).toBe(true);
    expect(dumped.passwordResetToken).toBeUndefined();
    expect(dumped.passwordResetExpires).toBeUndefined();
  });

  it('accepts a valid X-Backup-Token with no session', async () => {
    env.BACKUP_TOKEN = 'test-backup-token';
    const res = await request(app)
      .get('/api/admin/backup')
      .set('X-Backup-Token', 'test-backup-token');
    expect(res.status).toBe(200);
    expect(res.body.counts.users).toBe(2);
  });

  it('rejects a wrong X-Backup-Token with 401', async () => {
    env.BACKUP_TOKEN = 'test-backup-token';
    const res = await request(app).get('/api/admin/backup').set('X-Backup-Token', 'wrong-token');
    expect(res.status).toBe(401);
  });

  it('rejects a token when BACKUP_TOKEN is unset', async () => {
    env.BACKUP_TOKEN = undefined;
    const res = await request(app).get('/api/admin/backup').set('X-Backup-Token', 'any-token');
    expect(res.status).toBe(401);
  });
});
