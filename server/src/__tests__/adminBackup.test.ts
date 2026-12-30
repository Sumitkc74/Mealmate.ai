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
import { tokenFromCookie } from '../test/auth';

const app = createApp();

const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };

/** A user carrying transient fields: they must not survive the export. */
const transient = { name: 'Transient', email: 'transient@example.com', password: 'transientpass123' };

beforeAll(async () => {
  await connectInMemoryDB();
});

beforeEach(async () => {
  const regularUser = await User.create(regular);
  await User.create(admin);
  // A separate user carries the transient fields: the reset-token and
  // lockout fields must not survive the export. (The regular user stays
  // sign-in-able so the non-admin tests can log in as them.)
  await User.create({
    ...transient,
    passwordResetToken: 'reset-hash-value',
    passwordResetTokens: [
      { tokenHash: 'reset-hash-value', expiresAt: new Date(Date.now() + 60 * 60 * 1000) },
    ],
    passwordResetExpires: new Date(Date.now() + 60 * 60 * 1000),
    failedLoginAttempts: 3,
    failedLoginAttemptTimes: [new Date()],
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
  });
  // Admin state beyond the five original collections: a custom deletion
  // policy value.
  await DeletionSettings.create({
    key: 'deletion',
    graceDays: 45,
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
    // Size headers: export size vs the shared restore cap, no warning
    // while the export fits.
    expect(Number(res.headers['x-backup-size-bytes'])).toBeGreaterThan(0);
    expect(Number(res.headers['x-backup-gzip-size-bytes'])).toBeGreaterThan(0);
    expect(res.headers['x-backup-restore-limit-bytes']).toBe(
      String(50 * 1024 * 1024)
    );
    expect(res.headers['x-backup-warning']).toBeUndefined();
    expect(res.body.success).toBe(true);
    expect(res.body.formatVersion).toBe(1);
    expect(res.body.exportedAt).toBeDefined();
    // The whole database: the original five plus the admin state that
    // used to be missing (settings). The link-check report,
    // recipe-suggestion, re-verify run, ops run, and login-security
    // collections exist too (created at app startup) — empty here, but
    // still exported, which is the point: nothing is a hardcoded list.
    expect(res.body.counts).toEqual({
      accounttombstones: 0,
      recipetombstones: 0,
      usernotices: 0,
      users: 3,
      recipes: 1,
      mealplans: 1,
      grocerylists: 1,
      deletionrequests: 1,
      deletionsettings: 1,
      linkcheckreports: 0,
      loginsecuritysettings: 0,
      recipesuggestions: 0,
      reverifyrunreports: 0,
      opsrunreports: 0,
      serviceavailabilities: 0,
    });
    expect(Object.keys(res.body.collections).sort()).toEqual([
      'accounttombstones',
      'deletionrequests',
      'deletionsettings',
      'grocerylists',
      'linkcheckreports',
      'loginsecuritysettings',
      'mealplans',
      'opsrunreports',
      'recipes',
      'recipesuggestions',
      'recipetombstones',
      'reverifyrunreports',
      'serviceavailabilities',
      'usernotices',
      'users',
    ]);
    // Transient rate-limit counters never ride a backup.
    expect(res.body.collections.aiusagecounters).toBeUndefined();
    expect(res.body.collections.recipes[0].title).toBe('Backup Test Soup');
    expect(res.body.collections.deletionrequests[0].deleteRecipes).toBe(false);
    expect(res.body.collections.deletionsettings[0].graceDays).toBe(45);
    // Password hashes are included (restore preserves live hashes and
    // forces a reset where there is no live copy — never installs
    // the backup hash as a working credential);
    // reset-token and lockout fields stay out.
    const dumped = res.body.collections.users.find((u: { email: string }) => u.email === transient.email);
    expect(typeof dumped.password).toBe('string');
    expect(dumped.password.startsWith('$2')).toBe(true);
    expect(dumped.passwordResetToken).toBeUndefined();
    expect(dumped.passwordResetTokens).toBeUndefined();
    expect(dumped.loginLockEpoch).toBeUndefined();
    // Standalone in-memory mongod cannot snapshot; the header says so
    // (production Atlas reads in a snapshot transaction).
    expect(res.headers['x-backup-snapshot']).toBe('unavailable-standalone');
    expect(dumped.passwordResetExpires).toBeUndefined();
    expect(dumped.failedLoginAttempts).toBeUndefined();
    expect(dumped.failedLoginAttemptTimes).toBeUndefined();
    expect(dumped.lockUntil).toBeUndefined();
  });

  it('round-trips through a restore: settings survive', async () => {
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
    // The settings doc survives.
    const settings = await DeletionSettings.findOne({ key: 'deletion' }).lean();
    expect(settings).not.toBeNull();
    expect(settings!.graceDays).toBe(45);
    const restored = await User.findOne({ email: transient.email })
      .select('+password')
      .lean();
    expect(restored).not.toBeNull();
    expect(typeof restored!.password).toBe('string');
    expect(restored!.password.startsWith('$2')).toBe(true);
  });

  it('accepts a valid X-Backup-Token with no session', async () => {
    env.BACKUP_TOKEN = 'test-backup-token-at-least-32-chars';
    const res = await request(app)
      .get('/api/admin/backup')
      .set('X-Backup-Token', 'test-backup-token-at-least-32-chars');
    expect(res.status).toBe(200);
    expect(res.body.counts.users).toBe(3);
  });

  it('rejects a wrong X-Backup-Token with 401', async () => {
    env.BACKUP_TOKEN = 'test-backup-token-at-least-32-chars';
    const res = await request(app).get('/api/admin/backup').set('X-Backup-Token', 'wrong-token');
    expect(res.status).toBe(401);
  });

  it('rejects a token when BACKUP_TOKEN is unset', async () => {
    env.BACKUP_TOKEN = undefined;
    const res = await request(app).get('/api/admin/backup').set('X-Backup-Token', 'any-token');
    expect(res.status).toBe(401);
  });
});
