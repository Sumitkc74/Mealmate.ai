import request from 'supertest';
import { createHash } from 'node:crypto';
import { createApp } from '../app';
import { connectReplicaSetDB, clearDB, disconnectReplicaSetDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { Recipe, COMMUNITY_OWNER_ID } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { DeletionRequest } from '../models/DeletionRequest';
import {
  isMailConfigured,
  sendPasswordResetEmail,
} from '../services/mailer';
import {
  deleteAdminUser,
  changeAdminUserRole,
  signOutAdminUser,
  unlockAdminUser,
} from '../services/adminUsers';
import { syncRecipesToRag } from '../services/ragSync';

jest.mock('../services/mailer', () => ({
  isMailConfigured: jest.fn(),
  sendPasswordResetEmail: jest.fn(),
  sendDeletionScheduledToAccountOwner: jest.fn(),
  sendDeletionScheduledToAdmin: jest.fn(),
  sendDeletionRecoveredToAccountOwner: jest.fn(),
  sendDeletionRecoveredToAdmin: jest.fn(),
  frontendBaseUrl: jest.fn(() => 'http://localhost:3000'),
  ownerInbox: jest.fn(() => 'owner@example.com'),
}));

jest.mock('../services/ragSync', () => ({
  syncRecipesToRag: jest.fn(async () => ({ outcome: 'ok', synced: 0, skipped: 0, failed: 0 })),
}));

const mockedIsMailConfigured = isMailConfigured as jest.Mock;
const mockedSendPasswordResetEmail = sendPasswordResetEmail as jest.Mock;

const app = createApp();

const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };
const admin2 = { name: 'Second Admin', email: 'admin2@example.com', password: 'adminpass123', role: 'admin' as const };
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };
const victim = { name: 'Victim', email: 'victim@example.com', password: 'victimpass123' };
const victim2 = { name: 'Victim Two', email: 'victim2@example.com', password: 'victimpass123' };

const DAY_MS = 24 * 60 * 60 * 1000;
const UNKNOWN_ID = '000000000000000000000000';

beforeAll(async () => {
  await connectReplicaSetDB();
});

beforeEach(async () => {
  mockedIsMailConfigured.mockReturnValue(true);
  mockedSendPasswordResetEmail.mockClear();
  await User.create(admin);
  await User.create(admin2);
  await User.create(regular);
  await User.create(victim);
  await User.create(victim2);
});

afterEach(async () => {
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

async function adminCookie(): Promise<string> {
  return loginCookie(admin.email, admin.password);
}

async function userId(email: string): Promise<string> {
  const user = await User.findOne({ email }).select('_id');
  return String(user?._id);
}

async function lockUser(email: string): Promise<void> {
  await User.updateOne(
    { email },
    {
      $set: {
        lockUntil: new Date(Date.now() + 15 * 60 * 1000),
        failedLoginAttempts: 5,
      },
    }
  );
}

describe('GET /api/admin/users', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/admin/users');
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app).get('/api/admin/users').set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('returns all users, newest first, with lock state', async () => {
    await User.create({
      name: 'Oldest',
      email: 'oldest@example.com',
      password: 'oldestpass123',
      createdAt: new Date(Date.now() - 3 * DAY_MS),
    });
    const cookie = await adminCookie();
    const res = await request(app).get('/api/admin/users').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.users).toHaveLength(6);
    // Newest first: createdAt never increases down the list, and the
    // user created 3 days ago is last. (The five fixtures are created
    // in one fast batch, so their exact order among themselves is not
    // asserted — only that the list is sorted.)
    const createdAts = res.body.users.map(
      (u: { createdAt: string }) => new Date(u.createdAt).getTime()
    );
    for (let i = 1; i < createdAts.length; i++) {
      expect(createdAts[i]).toBeLessThanOrEqual(createdAts[i - 1]);
    }
    expect(res.body.users[5].email).toBe('oldest@example.com');
    const adminRow = res.body.users.find((u: { email: string }) => u.email === admin.email);
    expect(adminRow).toMatchObject({
      name: 'Admin',
      role: 'admin',
      locked: false,
      failedLoginAttempts: 0,
    });
    expect(adminRow.createdAt).toBeTruthy();
    expect(adminRow.lastSignInAt).toBeTruthy();
    // No lock internals leak into the list.
    expect(adminRow).not.toHaveProperty('lockUntil');
    expect(adminRow).not.toHaveProperty('password');
    expect(adminRow).not.toHaveProperty('passwordResetToken');
  });

  it('marks a locked account and reports its failed attempts', async () => {
    await lockUser(victim.email);
    const cookie = await adminCookie();
    const res = await request(app).get('/api/admin/users').set('Cookie', cookie);
    expect(res.status).toBe(200);
    const row = res.body.users.find((u: { email: string }) => u.email === victim.email);
    expect(row).toMatchObject({ locked: true, failedLoginAttempts: 5 });
  });

  it('searches by email or name, case-insensitive', async () => {
    const cookie = await adminCookie();
    const byEmail = await request(app)
      .get('/api/admin/users?search=VICTIM')
      .set('Cookie', cookie);
    expect(byEmail.status).toBe(200);
    expect(byEmail.body.users.map((u: { email: string }) => u.email).sort()).toEqual(
      [victim.email, victim2.email].sort()
    );
    const byName = await request(app)
      .get('/api/admin/users?search=second admin')
      .set('Cookie', cookie);
    expect(byName.status).toBe(200);
    expect(byName.body.users).toHaveLength(1);
    expect(byName.body.users[0].email).toBe(admin2.email);
    const none = await request(app)
      .get('/api/admin/users?search=nobody-here')
      .set('Cookie', cookie);
    expect(none.status).toBe(200);
    expect(none.body.users).toHaveLength(0);
  });
});

describe('GET /api/admin/users/:id', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get(`/api/admin/users/${await userId(victim.email)}`);
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .get(`/api/admin/users/${await userId(victim.email)}`)
      .set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('rejects an unknown id with 404 and a malformed id with 400', async () => {
    const cookie = await adminCookie();
    const unknown = await request(app)
      .get(`/api/admin/users/${UNKNOWN_ID}`)
      .set('Cookie', cookie);
    expect(unknown.status).toBe(404);
    const malformed = await request(app)
      .get('/api/admin/users/not-an-id')
      .set('Cookie', cookie);
    expect(malformed.status).toBe(400);
  });

  it('returns ownership counts and any scheduled deletion', async () => {
    const vid = await userId(victim.email);
    await Recipe.create({
      title: 'Victim Soup',
      ingredients: [{ name: 'Water', quantity: 500, unit: 'ml' }],
      instructions: ['Boil', 'Serve'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      createdBy: vid,
    });
    await MealPlan.create({ user: vid, weekStartDate: new Date('2026-01-05') });
    await GroceryList.create({ user: vid, items: [{ ingredient: 'Onions', quantity: 3 }] });
    await DeletionRequest.create({
      user: vid,
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(Date.now() + 30 * DAY_MS),
    });
    const cookie = await adminCookie();
    const res = await request(app).get(`/api/admin/users/${vid}`).set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      email: victim.email,
      name: 'Victim',
      role: 'user',
      recipeCount: 1,
      mealPlanCount: 1,
      groceryListCount: 1,
    });
    expect(res.body.user.scheduledDeletion.deleteAt).toBeTruthy();
    expect(new Date(res.body.user.scheduledDeletion.deleteAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('returns zero counts and no scheduled deletion for a fresh account', async () => {
    const cookie = await adminCookie();
    const res = await request(app)
      .get(`/api/admin/users/${await userId(regular.email)}`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      recipeCount: 0,
      mealPlanCount: 0,
      groceryListCount: 0,
      scheduledDeletion: null,
    });
  });
});

describe('DELETE /api/admin/users/:id', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).delete(`/api/admin/users/${await userId(victim.email)}`);
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .delete(`/api/admin/users/${await userId(victim.email)}`)
      .set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('rejects an unknown id with 404 and a malformed id with 400', async () => {
    const cookie = await adminCookie();
    const unknown = await request(app)
      .delete(`/api/admin/users/${UNKNOWN_ID}`)
      .set('Cookie', cookie);
    expect(unknown.status).toBe(404);
    const malformed = await request(app)
      .delete('/api/admin/users/not-an-id')
      .set('Cookie', cookie);
    expect(malformed.status).toBe(400);
  });

  it('rejects deleting your own account with 400', async () => {
    const cookie = await adminCookie();
    const res = await request(app)
      .delete(`/api/admin/users/${await userId(admin.email)}`)
      .set('Cookie', cookie);
    expect(res.status).toBe(400);
    expect(await User.findOne({ email: admin.email })).toBeTruthy();
  });

  it('deletes a user, reassigns their recipes, and clears their scheduled deletion', async () => {
    const vid = await userId(victim.email);
    const recipe = await Recipe.create({
      title: 'Victim Soup',
      ingredients: [{ name: 'Water', quantity: 500, unit: 'ml' }],
      instructions: ['Boil', 'Serve'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      createdBy: vid,
    });
    await MealPlan.create({ user: vid, weekStartDate: new Date('2026-01-05') });
    await GroceryList.create({ user: vid, items: [{ ingredient: 'Onions', quantity: 3 }] });
    const scheduled = await DeletionRequest.create({
      user: vid,
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(Date.now() + 30 * DAY_MS),
    });
    const cookie = await adminCookie();
    const res = await request(app)
      .delete(`/api/admin/users/${vid}`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/victim@example\.com/);
    expect(await User.findById(vid)).toBeNull();
    // Leave behavior: the recipe survives, owned by the community now.
    const kept = await Recipe.findById(recipe._id);
    expect(String(kept?.createdBy)).toBe(String(COMMUNITY_OWNER_ID));
    expect(await MealPlan.countDocuments({ user: vid })).toBe(0);
    expect(await GroceryList.countDocuments({ user: vid })).toBe(0);
    // The scheduled deletion is cleared, not left dangling.
    expect((await DeletionRequest.findById(scheduled._id))!.status).toBe('completed');
  });

  it('respects the stored deleteRecipes=true choice on early admin delete', async () => {
    const vid = await userId(victim.email);
    const recipe = await Recipe.create({
      title: 'Delete Me Soup',
      ingredients: [{ name: 'Water' }],
      instructions: ['Boil'],
      prepTime: 5, cookTime: 10, servings: 2,
      createdBy: vid,
    });
    const scheduled = await DeletionRequest.create({
      user: vid,
      deleteRecipes: true,
      status: 'scheduled',
      deleteAt: new Date(Date.now() + 30 * DAY_MS),
    });
    // Capture DB state at the moment the RAG sync fires: it must run
    // after the deletion transaction commits, or it reads the
    // pre-commit snapshot and re-indexes the deleted recipe.
    let recipeAtSync: unknown = 'sync never fired';
    let requestStatusAtSync: string | undefined;
    (syncRecipesToRag as jest.Mock).mockClear();
    (syncRecipesToRag as jest.Mock).mockImplementationOnce(async () => {
      recipeAtSync = await Recipe.findById(recipe._id);
      requestStatusAtSync = (await DeletionRequest.findById(scheduled._id))?.status;
      return { outcome: 'ok', synced: 0, skipped: 0, failed: 0 };
    });
    const cookie = await adminCookie();
    const res = await request(app)
      .delete(`/api/admin/users/${vid}`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(await Recipe.findById(recipe._id)).toBeNull();
    expect(syncRecipesToRag).toHaveBeenCalledTimes(1);
    // The sync is fire-and-forget; wait for its capture reads to land.
    for (let i = 0; i < 50 && requestStatusAtSync === undefined; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(recipeAtSync).toBeNull();
    expect(requestStatusAtSync).toBe('completed');
  });

  it('rolls back early delete when completing the deletion request fails', async () => {
    const vid = await userId(victim.email);
    await MealPlan.create({ user: vid, weekStartDate: new Date('2026-01-05') });
    const scheduled = await DeletionRequest.create({
      user: vid,
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(Date.now() + 30 * DAY_MS),
    });
    const spy = jest
      .spyOn(DeletionRequest, 'updateMany')
      .mockRejectedValueOnce(new Error('injected failure'));
    const cookie = await adminCookie();
    try {
      const res = await request(app)
        .delete(`/api/admin/users/${vid}`)
        .set('Cookie', cookie);
      expect(res.status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    // Cleanup and request completion are one transaction: neither landed.
    expect(await User.findById(vid)).not.toBeNull();
    expect(await MealPlan.findOne({ user: vid })).not.toBeNull();
    expect((await DeletionRequest.findById(scheduled._id))!.status).toBe('scheduled');
  });

  it('allows deleting another admin while more than one remains', async () => {
    const cookie = await adminCookie();
    const res = await request(app)
      .delete(`/api/admin/users/${await userId(admin2.email)}`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(await User.findOne({ email: admin2.email })).toBeNull();
  });

  it('refuses to delete the last remaining admin (service-level guard)', async () => {
    // Unreachable through the API — the caller is an admin distinct from
    // the target, so at least two admins always exist at that point — so
    // the guard is exercised directly on the service with a non-admin
    // caller id, proving the safety net holds if it is ever called
    // another way.
    await User.deleteOne({ email: admin2.email });
    const callerId = await userId(regular.email);
    const targetId = await userId(admin.email);
    await expect(deleteAdminUser(callerId, targetId)).rejects.toThrow(
      'Cannot delete the last remaining admin.'
    );
    expect(await User.findOne({ email: admin.email })).toBeTruthy();
  });
});

describe('PATCH /api/admin/users/:id/role', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app)
      .patch(`/api/admin/users/${await userId(victim.email)}/role`)
      .send({ role: 'admin' });
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .patch(`/api/admin/users/${await userId(victim.email)}/role`)
      .set('Cookie', cookie)
      .send({ role: 'admin' });
    expect(res.status).toBe(403);
  });

  it('rejects an unknown id with 404, a malformed id with 400, and a bad role with 400', async () => {
    const cookie = await adminCookie();
    const unknown = await request(app)
      .patch(`/api/admin/users/${UNKNOWN_ID}/role`)
      .set('Cookie', cookie)
      .send({ role: 'admin' });
    expect(unknown.status).toBe(404);
    const malformed = await request(app)
      .patch('/api/admin/users/not-an-id/role')
      .set('Cookie', cookie)
      .send({ role: 'admin' });
    expect(malformed.status).toBe(400);
    const badRole = await request(app)
      .patch(`/api/admin/users/${await userId(victim.email)}/role`)
      .set('Cookie', cookie)
      .send({ role: 'superadmin' });
    expect(badRole.status).toBe(400);
  });

  it('rejects changing your own role with 400', async () => {
    const cookie = await adminCookie();
    const res = await request(app)
      .patch(`/api/admin/users/${await userId(admin.email)}/role`)
      .set('Cookie', cookie)
      .send({ role: 'user' });
    expect(res.status).toBe(400);
    expect((await User.findOne({ email: admin.email }))!.role).toBe('admin');
  });

  it('promotes a user and invalidates their sessions', async () => {
    const victimCookie = await loginCookie(victim.email, victim.password);
    const cookie = await adminCookie();
    const res = await request(app)
      .patch(`/api/admin/users/${await userId(victim.email)}/role`)
      .set('Cookie', cookie)
      .send({ role: 'admin' });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ email: victim.email, role: 'admin' });
    expect((await User.findOne({ email: victim.email }))!.role).toBe('admin');
    // The old token is dead: the role change bumped tokenVersion.
    const me = await request(app).get('/api/auth/me').set('Cookie', victimCookie);
    // /me is a guest probe: a revoked token reads as signed out
    // (200 with user:null), not 401.
    expect(me.status).toBe(200);
    expect(me.body.user).toBeNull();
    // Signing in again works, with the new role in the fresh token.
    const fresh = await loginCookie(victim.email, victim.password);
    const meAgain = await request(app).get('/api/auth/me').set('Cookie', fresh);
    expect(meAgain.status).toBe(200);
    expect(meAgain.body.user.role).toBe('admin');
  });

  it('demotes an admin while more than one remains', async () => {
    const cookie = await adminCookie();
    const res = await request(app)
      .patch(`/api/admin/users/${await userId(admin2.email)}/role`)
      .set('Cookie', cookie)
      .send({ role: 'user' });
    expect(res.status).toBe(200);
    expect((await User.findOne({ email: admin2.email }))!.role).toBe('user');
  });

  it('changing to the role the user already has is a no-op that keeps sessions alive', async () => {
    const victimCookie = await loginCookie(victim.email, victim.password);
    const before = (await User.findOne({ email: victim.email }))!.tokenVersion;
    const cookie = await adminCookie();
    const res = await request(app)
      .patch(`/api/admin/users/${await userId(victim.email)}/role`)
      .set('Cookie', cookie)
      .send({ role: 'user' });
    expect(res.status).toBe(200);
    expect((await User.findOne({ email: victim.email }))!.tokenVersion).toBe(before);
    const me = await request(app).get('/api/auth/me').set('Cookie', victimCookie);
    expect(me.status).toBe(200);
  });

  it('refuses to demote/delete the other admin while caller is scheduled for deletion', async () => {
    // Caller admin is leaving (live deletion request, role intact):
    // removing admin2 would leave zero surviving admins.
    await DeletionRequest.create({
      user: await userId(admin.email),
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(Date.now() + DAY_MS),
    });
    const callerId = await userId(admin.email);
    const targetId = await userId(admin2.email);
    await expect(changeAdminUserRole(callerId, targetId, 'user')).rejects.toThrow(
      'Cannot demote the last remaining admin.'
    );
    await expect(deleteAdminUser(callerId, targetId)).rejects.toThrow(
      'Cannot delete the last remaining admin.'
    );
    expect((await User.findOne({ email: admin2.email }))!.role).toBe('admin');
  });

  it('simultaneous mutual demotions leave exactly one admin', async () => {
    // Two admins demote each other at the same time: each recount
    // alone would see one survivor, so the removals must serialize
    // through the shared guard — exactly one lands, the loser is
    // refused against the winner's committed state.
    const adminId = await userId(admin.email);
    const admin2Id = await userId(admin2.email);
    const results = await Promise.allSettled([
      changeAdminUserRole(adminId, admin2Id, 'user'),
      changeAdminUserRole(admin2Id, adminId, 'user'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected'
    );
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0]!.reason)).toMatch(
      /Cannot demote the last remaining admin/
    );
    expect(await User.countDocuments({ role: 'admin' })).toBe(1);
  });

  it('refuses to demote the last remaining admin (service-level guard)', async () => {
    // Same reachability note as the delete guard: through the API the
    // caller is always a second admin, so this is exercised directly.
    await User.deleteOne({ email: admin2.email });
    const callerId = await userId(regular.email);
    const targetId = await userId(admin.email);
    await expect(changeAdminUserRole(callerId, targetId, 'user')).rejects.toThrow(
      'Cannot demote the last remaining admin.'
    );
    expect((await User.findOne({ email: admin.email }))!.role).toBe('admin');
  });
});

describe('POST /api/admin/users/:id/send-password-reset', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).post(
      `/api/admin/users/${await userId(victim.email)}/send-password-reset`
    );
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .post(`/api/admin/users/${await userId(victim.email)}/send-password-reset`)
      .set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('rejects an unknown id with 404 and a malformed id with 400', async () => {
    const cookie = await adminCookie();
    const unknown = await request(app)
      .post(`/api/admin/users/${UNKNOWN_ID}/send-password-reset`)
      .set('Cookie', cookie);
    expect(unknown.status).toBe(404);
    const malformed = await request(app)
      .post('/api/admin/users/not-an-id/send-password-reset')
      .set('Cookie', cookie);
    expect(malformed.status).toBe(400);
  });

  it('sends the reset email with a working one-hour token and does not bump tokenVersion', async () => {
    const before = (await User.findOne({ email: victim.email }))!.tokenVersion;
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/users/${await userId(victim.email)}/send-password-reset`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/password reset link is on its way/);
    expect(mockedSendPasswordResetEmail).toHaveBeenCalledTimes(1);
    const [to, resetUrl] = mockedSendPasswordResetEmail.mock.calls[0] as [string, string];
    expect(to).toBe(victim.email);
    expect(resetUrl).toContain('/reset-password?token=');
    // The stored hash is the SHA-256 of the token in the emailed URL.
    const token = resetUrl.split('token=')[1] as string;
    const stored = await User.findOne({ email: victim.email }).select(
      '+passwordResetToken +passwordResetExpires'
    );
    expect(stored?.passwordResetToken).toBe(
      createHash('sha256').update(token).digest('hex')
    );
    const expiresIn = (stored?.passwordResetExpires?.getTime() ?? 0) - Date.now();
    expect(expiresIn).toBeGreaterThan(50 * 60 * 1000);
    expect(expiresIn).toBeLessThanOrEqual(60 * 60 * 1000);
    // Sending a reset does not sign the user out (parity with forgot-password).
    expect((await User.findOne({ email: victim.email }))!.tokenVersion).toBe(before);
  });

  it('returns 503 when mail is not configured', async () => {
    mockedIsMailConfigured.mockReturnValueOnce(false);
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/users/${await userId(victim.email)}/send-password-reset`)
      .set('Cookie', cookie);
    expect(res.status).toBe(503);
    expect(mockedSendPasswordResetEmail).not.toHaveBeenCalled();
  });
});

describe('POST /api/admin/users/:id/sign-out', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).post(
      `/api/admin/users/${await userId(victim.email)}/sign-out`
    );
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .post(`/api/admin/users/${await userId(victim.email)}/sign-out`)
      .set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('rejects an unknown id with 404 and a malformed id with 400', async () => {
    const cookie = await adminCookie();
    const unknown = await request(app)
      .post(`/api/admin/users/${UNKNOWN_ID}/sign-out`)
      .set('Cookie', cookie);
    expect(unknown.status).toBe(404);
    const malformed = await request(app)
      .post('/api/admin/users/not-an-id/sign-out')
      .set('Cookie', cookie);
    expect(malformed.status).toBe(400);
  });

  it('bumps tokenVersion so every session stops working', async () => {
    const victimCookie = await loginCookie(victim.email, victim.password);
    const before = (await User.findOne({ email: victim.email }))!.tokenVersion;
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/users/${await userId(victim.email)}/sign-out`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/victim@example\.com/);
    expect((await User.findOne({ email: victim.email }))!.tokenVersion).toBe(
      before + 1
    );
    const me = await request(app).get('/api/auth/me').set('Cookie', victimCookie);
    // /me is a guest probe: a revoked token reads as signed out
    // (200 with user:null), not 401.
    expect(me.status).toBe(200);
    expect(me.body.user).toBeNull();
  });
});

describe('POST /api/admin/users/:id/unlock', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).post(
      `/api/admin/users/${await userId(victim.email)}/unlock`
    );
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .post(`/api/admin/users/${await userId(victim.email)}/unlock`)
      .set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('rejects an unknown id with 404 and a malformed id with 400', async () => {
    const cookie = await adminCookie();
    const unknown = await request(app)
      .post(`/api/admin/users/${UNKNOWN_ID}/unlock`)
      .set('Cookie', cookie);
    expect(unknown.status).toBe(404);
    const malformed = await request(app)
      .post('/api/admin/users/not-an-id/unlock')
      .set('Cookie', cookie);
    expect(malformed.status).toBe(400);
  });

  it('clears the lock and the failed-attempt count', async () => {
    await lockUser(victim.email);
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/users/${await userId(victim.email)}/unlock`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/victim@example\.com/);
    const after = await User.findOne({ email: victim.email }).select(
      '+lockUntil +failedLoginAttempts'
    );
    expect(after?.lockUntil).toBeUndefined();
    expect(after?.failedLoginAttempts).toBe(0);
    // The user can sign in again right away.
    const login = await loginCookie(victim.email, victim.password);
    expect(login).toBeTruthy();
  });

  it('rejects unlocking an account that is not locked with 400', async () => {
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/users/${await userId(victim.email)}/unlock`)
      .set('Cookie', cookie);
    expect(res.status).toBe(400);
    expect(
      (await User.findOne({ email: victim.email }).select('+failedLoginAttempts'))!
        .failedLoginAttempts
    ).toBe(0);
  });

  it('rejects unlocking an account whose lock already expired with 400', async () => {
    await User.updateOne(
      { email: victim.email },
      {
        $set: {
          lockUntil: new Date(Date.now() - 60 * 1000),
          failedLoginAttempts: 5,
        },
      }
    );
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/users/${await userId(victim.email)}/unlock`)
      .set('Cookie', cookie);
    expect(res.status).toBe(400);
  });
});

describe('admin user concurrency', () => {
  it('concurrent force-sign-outs each bump tokenVersion ($inc, not stale write)', async () => {
    const id = await userId(victim.email);
    const before = (await User.findById(id))!.tokenVersion;
    await Promise.all([signOutAdminUser(id), signOutAdminUser(id)]);
    expect((await User.findById(id))!.tokenVersion).toBe(before + 2);
  });

  it('promotion racing a demotion serializes inside the admin guard', async () => {
    const adminId = await userId(admin.email);
    const admin2Id = await userId(admin2.email);
    const regularId = await userId(regular.email);
    const [promote, demote] = await Promise.allSettled([
      changeAdminUserRole(adminId, regularId, 'admin'),
      changeAdminUserRole(adminId, admin2Id, 'user'),
    ]);
    expect(promote.status).toBe('fulfilled');
    expect(demote.status).toBe('fulfilled');
    const admins = await User.find({ role: 'admin' }).select('email');
    expect(admins.map((a) => a.email).sort()).toEqual(
      [admin.email, regular.email].sort()
    );
    // Both role changes invalidated sessions exactly once.
    expect((await User.findById(regularId))!.tokenVersion).toBe(1);
    expect((await User.findById(admin2Id))!.tokenVersion).toBe(1);
  });

  it('concurrent unlocks: one succeeds, the other is a 400, epoch bumps once', async () => {
    await lockUser(victim.email);
    const id = await userId(victim.email);
    const results = await Promise.allSettled([
      unlockAdminUser(id),
      unlockAdminUser(id),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    const stored = await User.findById(id).select('+lockUntil +loginLockEpoch');
    expect(stored?.lockUntil).toBeUndefined();
    expect(stored?.loginLockEpoch).toBe(1);
  });
});
