import request from 'supertest';
import { createApp } from '../app';
import { connectReplicaSetDB, clearDB, disconnectReplicaSetDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { Recipe } from '../models/Recipe';
import { User } from '../models/User';
import { MealPlan, emptyDayPlan } from '../models/MealPlan';
import { UserNotice } from '../models/UserNotice';
import { RecipeTombstone } from '../models/RecipeTombstone';
import { GroceryList } from '../models/GroceryList';
import {
  processDueRecipeDeletions,
  RECIPE_DELETION_CLAIM_TTL_MS,
} from '../services/recipeLifecycle';
import { sendRecipeNoticeEmail } from '../services/mailer';

jest.mock('../services/mailer', () => {
  const actual = jest.requireActual('../services/mailer');
  return {
    ...actual,
    isMailConfigured: () => true,
    sendRecipeNoticeEmail: jest.fn().mockResolvedValue(undefined),
  };
});

jest.mock('../services/ragSync', () => ({
  syncRecipesToRag: jest.fn().mockResolvedValue({ outcome: 'ok', synced: 0, skipped: 0, failed: 0 }),
  retryFailedRagSync: jest.fn().mockResolvedValue(undefined),
  RAG_SYNC_RETRY_INTERVAL_MS: 600000,
}));

const app = createApp();
const mockedMail = sendRecipeNoticeEmail as jest.Mock;

let adminToken: string;
let userToken: string;
let recipeId: string;
let fanId: string;

beforeAll(async () => {
  await connectReplicaSetDB();
  await Recipe.syncIndexes();
});
beforeEach(async () => {
  mockedMail.mockClear();
  await User.create({
    name: 'Admin',
    email: 'admin@example.com',
    password: 'adminpass123',
    role: 'admin',
  });
  const adminLogin = await request(app)
    .post('/api/auth/login')
    .send({ email: 'admin@example.com', password: 'adminpass123' });
  adminToken = tokenFromCookie(adminLogin);

  const reg = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Fan',
      email: 'fan@example.com',
      password: 'longpass123',
      termsAccepted: true,
      dietaryConsent: true,
    });
  userToken = tokenFromCookie(reg);
  const fan = await User.findOne({ email: 'fan@example.com' });
  fanId = String(fan!._id);

  const recipe = await Recipe.create({
    title: 'Archive Soup',
    ingredients: [{ name: 'water', quantity: 1 }],
    instructions: ['Boil'],
    prepTime: 5,
    cookTime: 5,
    servings: 2,
    imageUrl: 'https://example.com/soup.jpg',
  });
  recipeId = String(recipe._id);
  await User.updateOne({ _id: fanId }, { $set: { favoriteRecipes: [recipe._id] } });
  await MealPlan.create({
    user: fan!._id,
    weekStartDate: new Date('2026-12-21'),
    days: [{ ...emptyDayPlan('Monday'), dinner: [recipe._id] }],
  });
});
afterEach(async () => {
  await clearDB();
});
afterAll(async () => {
  await disconnectReplicaSetDB();
});

const asAdmin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
const asUser = (r: request.Test) => r.set('Authorization', `Bearer ${userToken}`);

describe('recipe archive + scheduled deletion', () => {
  it('non-admin cannot archive', async () => {
    const res = await asUser(request(app).post(`/api/recipes/${recipeId}/archive`));
    expect(res.status).toBe(403);
  });

  it('archive hides from library, keeps favorites/planner, notifies once', async () => {
    const res = await asAdmin(request(app).post(`/api/recipes/${recipeId}/archive`));
    expect(res.status).toBe(200);
    expect(res.body.recipe.archivedAt).toBeTruthy();
    expect(res.body.notified).toBe(1);

    const library = await request(app).get('/api/recipes');
    expect(library.body.items.map((r: { _id: string }) => String(r._id))).not.toContain(recipeId);

    const adminLibrary = await asAdmin(request(app).get('/api/recipes'));
    expect(adminLibrary.body.items.map((r: { _id: string }) => String(r._id))).toContain(recipeId);

    const favorites = await asUser(request(app).get('/api/recipes?favoritesOnly=true'));
    expect(favorites.body.items).toHaveLength(1);
    expect(favorites.body.items[0].archivedAt).toBeTruthy();

    const detail = await request(app).get(`/api/recipes/${recipeId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.recipe.archivedAt).toBeTruthy();

    const notices = await asUser(request(app).get('/api/notices'));
    expect(notices.body.notices).toHaveLength(1);
    expect(notices.body.notices[0].message).toMatch(/archived/i);
    expect(mockedMail).toHaveBeenCalledTimes(1);
    expect(mockedMail.mock.calls[0][0]).toBe('fan@example.com');

    // Second archive is a no-op: no duplicate notice/email.
    const again = await asAdmin(request(app).post(`/api/recipes/${recipeId}/archive`));
    expect(again.body.notified).toBe(0);
    expect(await UserNotice.countDocuments()).toBe(1);
    expect(mockedMail).toHaveBeenCalledTimes(1);

    const un = await asAdmin(request(app).post(`/api/recipes/${recipeId}/unarchive`));
    expect(un.body.recipe.archivedAt).toBeNull();
    const library2 = await request(app).get('/api/recipes');
    expect(library2.body.items.map((r: { _id: string }) => String(r._id))).toContain(recipeId);
  });

  it('schedule hides, cancel restores archived state and notifies in-app only', async () => {
    await asAdmin(request(app).post(`/api/recipes/${recipeId}/archive`));
    mockedMail.mockClear();
    const res = await asAdmin(request(app).post(`/api/recipes/${recipeId}/schedule-deletion`));
    expect(res.status).toBe(200);
    const deleteAt = new Date(res.body.recipe.deletionScheduledAt).getTime();
    expect(deleteAt).toBeGreaterThan(Date.now() + 29 * 24 * 3600 * 1000);
    expect(res.body.notified).toBe(1);
    expect(mockedMail).toHaveBeenCalledTimes(1);

    const favorites = await asUser(request(app).get('/api/recipes?favoritesOnly=true'));
    expect(favorites.body.items[0].deletionScheduledAt).toBeTruthy();

    mockedMail.mockClear();
    const cancel = await asAdmin(request(app).post(`/api/recipes/${recipeId}/cancel-deletion`));
    expect(cancel.body.recipe.deletionScheduledAt).toBeNull();
    expect(cancel.body.recipe.archivedAt).toBeTruthy(); // was archived before
    expect(mockedMail).not.toHaveBeenCalled();
    const notices = await UserNotice.find({ user: fanId }).sort({ createdAt: 1 });
    expect(notices.map((n) => n.type)).toEqual([
      'recipe-archived',
      'recipe-deletion-scheduled',
      'recipe-deletion-cancelled',
    ]);
  });

  it('due scheduled deletion hard-deletes, cleans refs, writes tombstone', async () => {
    await asAdmin(request(app).post(`/api/recipes/${recipeId}/schedule-deletion`));
    await Recipe.updateOne(
      { _id: recipeId },
      { $set: { deletionScheduledAt: new Date(Date.now() - 1000) } }
    );
    expect(await processDueRecipeDeletions()).toBe(1);
    expect(await Recipe.findById(recipeId)).toBeNull();
    const fan = await User.findById(fanId);
    expect(fan!.favoriteRecipes).toHaveLength(0);
    const plan = await MealPlan.findOne({ user: fanId });
    expect(plan!.days[0]!.dinner).toHaveLength(0);
    expect(await RecipeTombstone.findById(recipeId)).toBeTruthy();
    // Idempotent sweep.
    expect(await processDueRecipeDeletions()).toBe(0);
  });

  it('cancel after the job claims deletion reports already started', async () => {
    await asAdmin(request(app).post(`/api/recipes/${recipeId}/schedule-deletion`));
    await Recipe.updateOne(
      { _id: recipeId },
      { $set: { deletionScheduledAt: new Date(Date.now() - 1000), deletionClaimedAt: new Date() } }
    );
    const cancel = await asAdmin(request(app).post(`/api/recipes/${recipeId}/cancel-deletion`));
    expect(cancel.status).toBe(409);
    // Claimed recipes are not re-claimed by a second sweep.
    expect(await processDueRecipeDeletions()).toBe(0);
    expect(await Recipe.findById(recipeId)).toBeTruthy();
  });

  it('an abandoned claim from a dead worker is recovered by the next sweep', async () => {
    await asAdmin(request(app).post(`/api/recipes/${recipeId}/schedule-deletion`));
    // Worker claimed, then died before the delete committed.
    await Recipe.updateOne(
      { _id: recipeId },
      {
        $set: {
          deletionScheduledAt: new Date(Date.now() - 1000),
          deletionClaimedAt: new Date(Date.now() - RECIPE_DELETION_CLAIM_TTL_MS - 1000),
        },
      }
    );
    expect(await processDueRecipeDeletions()).toBe(1);
    expect(await Recipe.findById(recipeId)).toBeNull();
    expect(await RecipeTombstone.findById(recipeId)).toBeTruthy();
  });

  it('cancel succeeds once a claim has expired, and clears it', async () => {
    await asAdmin(request(app).post(`/api/recipes/${recipeId}/schedule-deletion`));
    await Recipe.updateOne(
      { _id: recipeId },
      {
        $set: {
          deletionScheduledAt: new Date(Date.now() - 1000),
          deletionClaimedAt: new Date(Date.now() - RECIPE_DELETION_CLAIM_TTL_MS - 1000),
        },
      }
    );
    const cancel = await asAdmin(request(app).post(`/api/recipes/${recipeId}/cancel-deletion`));
    expect(cancel.status).toBe(200);
    const recipe = await Recipe.findById(recipeId);
    expect(recipe!.deletionScheduledAt).toBeNull();
    expect(recipe!.deletionClaimedAt).toBeNull();
    expect(await processDueRecipeDeletions()).toBe(0);
  });

  it('cancel before the job runs wins: sweep deletes nothing', async () => {
    await asAdmin(request(app).post(`/api/recipes/${recipeId}/schedule-deletion`));
    await Recipe.updateOne(
      { _id: recipeId },
      { $set: { deletionScheduledAt: new Date(Date.now() - 1000) } }
    );
    const cancel = await asAdmin(request(app).post(`/api/recipes/${recipeId}/cancel-deletion`));
    expect(cancel.status).toBe(200);
    expect(await processDueRecipeDeletions()).toBe(0);
    expect(await Recipe.findById(recipeId)).toBeTruthy();
  });

  it('failure partway through cleanup rolls back every change', async () => {
    await asAdmin(request(app).post(`/api/recipes/${recipeId}/schedule-deletion`));
    await Recipe.updateOne(
      { _id: recipeId },
      { $set: { deletionScheduledAt: new Date(Date.now() - 1000) } }
    );
    const spy = jest
      .spyOn(GroceryList, 'updateMany')
      .mockRejectedValueOnce(new Error('boom'));
    expect(await processDueRecipeDeletions()).toBe(0);
    spy.mockRestore();
    // Nothing partially applied: recipe, favorite, plan ref all intact,
    // claim released so a later sweep can retry.
    const recipe = await Recipe.findById(recipeId);
    expect(recipe).toBeTruthy();
    expect(recipe!.deletionClaimedAt).toBeNull();
    const fan = await User.findById(fanId);
    expect(fan!.favoriteRecipes).toHaveLength(1);
    const plan = await MealPlan.findOne({ user: fanId });
    expect(plan!.days[0]!.dinner).toHaveLength(1);
    expect(await RecipeTombstone.findById(recipeId)).toBeNull();
    expect(await processDueRecipeDeletions()).toBe(1);
  });

  it('notice dismiss marks read', async () => {
    await asAdmin(request(app).post(`/api/recipes/${recipeId}/archive`));
    const notices = await asUser(request(app).get('/api/notices'));
    const id = notices.body.notices[0].id;
    await asUser(request(app).post(`/api/notices/${id}/read`));
    const after = await asUser(request(app).get('/api/notices'));
    expect(after.body.notices).toHaveLength(0);
  });
});
