import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { env } from '../config/env';
import { User } from '../models/User';
import { Recipe } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { DeletionRequest } from '../models/DeletionRequest';
import { DeletionSettings } from '../models/DeletionSettings';
import { AbuseUnblock } from '../models/AbuseUnblock';
import { tokenFromCookie } from '../test/auth';

const app = createApp();

const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };

/** A suspended user: the export must carry the suspension across. */
const suspended = { name: 'Suspended', email: 'suspended@example.com', password: 'suspendedpass123' };

beforeAll(async () => {
  await connectInMemoryDB();
});

beforeEach(async () => {
  const regularUser = await User.create(regular);
  await User.create(admin);
  // A separate suspended user carries the live suspension plus the
  // transient fields: the suspension must survive the export, the
  // transient fields must not. (The regular user stays sign-in-able so
  // the non-admin tests can log in as them.)
  const suspendedUntil = new Date('2026-12-15T12:00:00.000Z');
  await User.create({
    ...suspended,
    suspendedUntil,
    passwordResetToken: 'reset-hash-value',
    passwordResetExpires: new Date(Date.now() + 60 * 60 * 1000),
    failedLoginAttempts: 3,
    lockUntil: new Date(Date.now() + 15 * 60 * 1000),
  });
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
  // Admin state beyond the five original collections: custom deletion
  // policy values and a forgiven contact.
  await DeletionSettings.create({
    key: 'deletion',
    tokenTtlDays: 30,
    graceDays: 45,
    flagThreshold: 3,
    suspensionDays: 30,
    inactivityDays: 30,
  });
  await AbuseUnblock.create({
    contactEmail: 'forgiven@example.com',
    unblockedAt: new Date('2026-11-29T12:00:00.000Z'),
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

  it('returns every collection in the database, not a fixed list', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app).get('/api/admin/backup').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/mealmate-backup-.*\.json/);
    expect(res.body.success).toBe(true);
    expect(res.body.formatVersion).toBe(1);
    expect(res.body.exportedAt).toBeDefined();
    // The whole database: the original five plus the admin state that
    // used to be missing (settings + unblocks). The link-check report
    // and recipe-suggestion collections exist too (created at app
    // startup) — empty here, but still exported, which is the point:
    // nothing is a hardcoded list.
    expect(res.body.counts).toEqual({
      users: 3,
      recipes: 1,
      mealplans: 1,
      grocerylists: 1,
      deletionrequests: 1,
      deletionsettings: 1,
      abuseunblocks: 1,
      linkcheckreports: 0,
      recipesuggestions: 0,
    });
    expect(Object.keys(res.body.collections).sort()).toEqual([
      'abuseunblocks',
      'deletionrequests',
      'deletionsettings',
      'grocerylists',
      'linkcheckreports',
      'mealplans',
      'recipes',
      'recipesuggestions',
      'users',
    ]);
    expect(res.body.collections.recipes[0].title).toBe('Backup Test Soup');
    expect(res.body.collections.deletionrequests[0].claimedName).toBe('Regular');
    expect(res.body.collections.deletionsettings[0].graceDays).toBe(45);
    expect(res.body.collections.abuseunblocks[0].contactEmail).toBe('forgiven@example.com');
    // Password hashes are included (a restore must preserve logins), and
    // so is the suspension (select: false on the model must not lose it);
    // reset-token and lockout fields stay out.
    const dumped = res.body.collections.users.find((u: { email: string }) => u.email === suspended.email);
    expect(typeof dumped.password).toBe('string');
    expect(dumped.password.startsWith('$2')).toBe(true);
    expect(new Date(dumped.suspendedUntil).getTime()).toBe(
      new Date('2026-12-15T12:00:00.000Z').getTime()
    );
    expect(dumped.passwordResetToken).toBeUndefined();
    expect(dumped.passwordResetExpires).toBeUndefined();
    expect(dumped.failedLoginAttempts).toBeUndefined();
    expect(dumped.lockUntil).toBeUndefined();
  });

  it('round-trips through a restore: settings, unblocks and suspensions survive', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const exported = await request(app).get('/api/admin/backup').set('Cookie', cookie);
    expect(exported.status).toBe(200);
    // Wipe everything, then re-insert exactly what was exported.
    await clearDB();
    const db = mongoose.connection.db!;
    for (const [name, docs] of Object.entries(
      exported.body.collections as Record<string, Record<string, unknown>[]>
    )) {
      if (docs.length > 0) await db.collection(name).insertMany(docs);
    }
    // The settings doc, the unblock row and the suspension all survive.
    const settings = await DeletionSettings.findOne({ key: 'deletion' }).lean();
    expect(settings).not.toBeNull();
    expect(settings!.graceDays).toBe(45);
    expect(settings!.flagThreshold).toBe(3);
    const unblock = await AbuseUnblock.findOne({
      contactEmail: 'forgiven@example.com',
    }).lean();
    expect(unblock).not.toBeNull();
    const restored = await User.findOne({ email: suspended.email })
      .select('+suspendedUntil +password')
      .lean();
    expect(restored).not.toBeNull();
    expect(new Date(restored!.suspendedUntil!).getTime()).toBe(
      new Date('2026-12-15T12:00:00.000Z').getTime()
    );
    expect(typeof restored!.password).toBe('string');
    expect(restored!.password.startsWith('$2')).toBe(true);
  });

  it('accepts a valid X-Backup-Token with no session', async () => {
    env.BACKUP_TOKEN = 'test-backup-token';
    const res = await request(app)
      .get('/api/admin/backup')
      .set('X-Backup-Token', 'test-backup-token');
    expect(res.status).toBe(200);
    expect(res.body.counts.users).toBe(3);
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
