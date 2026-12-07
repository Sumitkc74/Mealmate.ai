import request from 'supertest';
import { createApp } from '../app';
import { connectReplicaSetDB, clearDB, disconnectReplicaSetDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { DeletionRequest } from '../models/DeletionRequest';
import { DeletionSettings } from '../models/DeletionSettings';
import { Recipe, COMMUNITY_OWNER_ID } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { RecipeSuggestion } from '../models/RecipeSuggestion';
import { syncRecipesToRag } from '../services/ragSync';
import {
  processPendingDeletions,
  pauseDeletionWorker,
  resumeDeletionWorker,
} from '../services/accountDeletion';
import {
  sendDeletionScheduledToAccountOwner,
  sendDeletionScheduledToAdmin,
  sendDeletionRecoveredToAccountOwner,
  sendDeletionRecoveredToAdmin,
} from '../services/mailer';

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

const mockedScheduledToOwner = sendDeletionScheduledToAccountOwner as jest.Mock;
const mockedScheduledToAdmin = sendDeletionScheduledToAdmin as jest.Mock;
const mockedRecoveredToOwner = sendDeletionRecoveredToAccountOwner as jest.Mock;
const mockedRecoveredToAdmin = sendDeletionRecoveredToAdmin as jest.Mock;

const app = createApp();

const user = { name: 'Deleter', email: 'deleter@example.com', password: 'longpass123' };

/** Log in and return the session cookie (mealmate_token=...). */
async function loginCookie(email: string, password: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return `mealmate_token=${tokenFromCookie(res)}`;
}

beforeAll(async () => {
  await connectReplicaSetDB();
  await DeletionRequest.syncIndexes();
});

beforeEach(async () => {
  mockedScheduledToOwner.mockReset();
  mockedScheduledToAdmin.mockReset();
  mockedRecoveredToOwner.mockReset();
  mockedRecoveredToAdmin.mockReset();
  mockedScheduledToOwner.mockResolvedValue(undefined);
  mockedScheduledToAdmin.mockResolvedValue(undefined);
  mockedRecoveredToOwner.mockResolvedValue(undefined);
  mockedRecoveredToAdmin.mockResolvedValue(undefined);
  // Create the user directly (not via the API) so these tests do not spend
  // the auth rate-limit budget (20 requests / 15 min) on registrations.
  await User.create(user);
});

afterEach(async () => {
  await clearDB();
});

afterAll(async () => {
  await disconnectReplicaSetDB();
});

/** A scheduled deletion is within a minute of now + this many days. */
function expectDeleteAtNear(res: request.Response, days: number): void {
  const deleteAt = new Date(res.body.deleteAt);
  const expected = Date.now() + days * 24 * 60 * 60 * 1000;
  expect(Math.abs(deleteAt.getTime() - expected)).toBeLessThan(60 * 1000);
}

describe('DELETE /api/auth/me schedules the deletion', () => {
  it('schedules with the default 30-day grace: user untouched, cookie cleared', async () => {
    const cookie = await loginCookie(user.email, user.password);
    const res = await request(app)
      .delete('/api/auth/me')
      .set('Cookie', cookie)
      .send({ password: user.password });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/scheduled/i);
    expectDeleteAtNear(res, 30);

    // Nothing is deleted at schedule time.
    const dbUser = await User.findOne({ email: user.email });
    expect(dbUser).not.toBeNull();
    const scheduled = await DeletionRequest.findOne({ user: dbUser!._id });
    expect(scheduled).not.toBeNull();
    expect(scheduled!.status).toBe('scheduled');
    expect(scheduled!.deleteRecipes).toBe(false);
    expect(Math.abs(scheduled!.deleteAt!.getTime() - (Date.now() + 30 * 24 * 60 * 60 * 1000))).toBeLessThan(60 * 1000);
    // The session ends here: the cookie is cleared in the response.
    expect(String(res.headers['set-cookie'])).toMatch(/mealmate_token=;/);
  });

  it('stores the Leave/Delete recipe choice', async () => {
    const cookie = await loginCookie(user.email, user.password);
    const res = await request(app)
      .delete('/api/auth/me')
      .set('Cookie', cookie)
      .send({ deleteRecipes: true, password: user.password });
    expect(res.status).toBe(200);
    const dbUser = await User.findOne({ email: user.email });
    const scheduled = await DeletionRequest.findOne({ user: dbUser!._id });
    expect(scheduled!.deleteRecipes).toBe(true);
  });

  it('honors a saved grace period from the admin settings', async () => {
    await DeletionSettings.create({ key: 'deletion', graceDays: 14 });
    const cookie = await loginCookie(user.email, user.password);
    const res = await request(app)
      .delete('/api/auth/me')
      .set('Cookie', cookie)
      .send({ password: user.password });
    expect(res.status).toBe(200);
    expectDeleteAtNear(res, 14);
  });

  it('returns 409 when a deletion is already scheduled, naming the date', async () => {
    const cookie = await loginCookie(user.email, user.password);
    const first = await request(app)
      .delete('/api/auth/me')
      .set('Cookie', cookie)
      .send({ password: user.password });
    expect(first.status).toBe(200);

    const again = await request(app)
      .delete('/api/auth/me')
      .set('Cookie', await loginCookie(user.email, user.password))
      .send({ password: user.password });
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/already scheduled for deletion on/);
    // Still exactly one scheduled request.
    const dbUser = await User.findOne({ email: user.email });
    expect(
      await DeletionRequest.countDocuments({ user: dbUser!._id, status: 'scheduled' })
    ).toBe(1);
  });

  it('emails the account owner and the admin about the schedule', async () => {
    const cookie = await loginCookie(user.email, user.password);
    const res = await request(app)
      .delete('/api/auth/me')
      .set('Cookie', cookie)
      .send({ deleteRecipes: true, password: user.password });
    expect(res.status).toBe(200);

    expect(mockedScheduledToOwner).toHaveBeenCalledTimes(1);
    expect(mockedScheduledToOwner.mock.calls[0][0]).toBe(user.email);
    expect(mockedScheduledToOwner.mock.calls[0][1]).toBeInstanceOf(Date);
    expect(mockedScheduledToOwner.mock.calls[0][2]).toBe(true);
    expect(mockedScheduledToOwner.mock.calls[0][3]).toContain('/login');

    expect(mockedScheduledToAdmin).toHaveBeenCalledTimes(1);
    expect(mockedScheduledToAdmin.mock.calls[0][0]).toBe('owner@example.com');
    expect(mockedScheduledToAdmin.mock.calls[0][1]).toBe(user.email);
    expect(mockedScheduledToAdmin.mock.calls[0][2]).toBeInstanceOf(Date);
    expect(mockedScheduledToAdmin.mock.calls[0][3]).toBe(true);
  });

  it('still schedules when both schedule emails fail', async () => {
    mockedScheduledToOwner.mockRejectedValue(new Error('Resend down'));
    mockedScheduledToAdmin.mockRejectedValue(new Error('Resend down'));
    const cookie = await loginCookie(user.email, user.password);
    const res = await request(app)
      .delete('/api/auth/me')
      .set('Cookie', cookie)
      .send({ password: user.password });
    expect(res.status).toBe(200);
    const dbUser = await User.findOne({ email: user.email });
    expect(
      (await DeletionRequest.findOne({ user: dbUser!._id }))!.status
    ).toBe('scheduled');
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).delete('/api/auth/me').send({ password: user.password });
    expect(res.status).toBe(401);
  });
});

describe('GET /api/auth/me surfaces the scheduled deletion', () => {
  it('is null when nothing is scheduled', async () => {
    const cookie = await loginCookie(user.email, user.password);
    const res = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.scheduledDeletion).toBeNull();
  });

  it('shows deleteAt and requestedAt after scheduling, and null after recovery', async () => {
    const cookie = await loginCookie(user.email, user.password);
    await request(app).delete('/api/auth/me').set('Cookie', cookie).send({ password: user.password });
    // The owner signs back in: the banner reads from /me.
    const backIn = await loginCookie(user.email, user.password);
    const res = await request(app).get('/api/auth/me').set('Cookie', backIn);
    expect(res.status).toBe(200);
    expect(res.body.scheduledDeletion).not.toBeNull();
    expect(new Date(res.body.scheduledDeletion.deleteAt).getTime()).toBeGreaterThan(
      Date.now()
    );
    expect(new Date(res.body.scheduledDeletion.requestedAt).getTime()).toBeLessThanOrEqual(
      Date.now()
    );

    const cancel = await request(app)
      .post('/api/auth/cancel-deletion')
      .set('Cookie', backIn)
      .send({ password: user.password });
    expect(cancel.status).toBe(200);
    const after = await request(app).get('/api/auth/me').set('Cookie', backIn);
    expect(after.body.scheduledDeletion).toBeNull();
  });
});

describe('POST /api/auth/cancel-deletion', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).post('/api/auth/cancel-deletion').send({ password: user.password });
    expect(res.status).toBe(401);
  });

  it('returns 404 when nothing is scheduled', async () => {
    const cookie = await loginCookie(user.email, user.password);
    const res = await request(app)
      .post('/api/auth/cancel-deletion')
      .set('Cookie', cookie)
      .send({ password: user.password });
    expect(res.status).toBe(404);
  });

  it('cancels a scheduled deletion and emails the owner and the admin', async () => {
    const cookie = await loginCookie(user.email, user.password);
    await request(app).delete('/api/auth/me').set('Cookie', cookie).send({ password: user.password });
    const backIn = await loginCookie(user.email, user.password);

    const res = await request(app)
      .post('/api/auth/cancel-deletion')
      .set('Cookie', backIn)
      .send({ password: user.password });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/cancelled/i);

    const dbUser = await User.findOne({ email: user.email });
    expect(dbUser).not.toBeNull();
    expect((await DeletionRequest.findOne({ user: dbUser!._id }))!.status).toBe(
      'cancelled'
    );

    expect(mockedRecoveredToOwner).toHaveBeenCalledTimes(1);
    expect(mockedRecoveredToOwner.mock.calls[0][0]).toBe(user.email);
    expect(mockedRecoveredToAdmin).toHaveBeenCalledTimes(1);
    expect(mockedRecoveredToAdmin.mock.calls[0][0]).toBe('owner@example.com');
    expect(mockedRecoveredToAdmin.mock.calls[0][1]).toBe(user.email);
  });

  it('still cancels when both recovery emails fail', async () => {
    mockedRecoveredToOwner.mockRejectedValue(new Error('Resend down'));
    mockedRecoveredToAdmin.mockRejectedValue(new Error('Resend down'));
    const cookie = await loginCookie(user.email, user.password);
    await request(app).delete('/api/auth/me').set('Cookie', cookie).send({ password: user.password });
    const backIn = await loginCookie(user.email, user.password);
    const res = await request(app)
      .post('/api/auth/cancel-deletion')
      .set('Cookie', backIn)
      .send({ password: user.password });
    expect(res.status).toBe(200);
    const dbUser = await User.findOne({ email: user.email });
    expect((await DeletionRequest.findOne({ user: dbUser!._id }))!.status).toBe(
      'cancelled'
    );
  });

  it('a second cancel finds nothing scheduled', async () => {
    const cookie = await loginCookie(user.email, user.password);
    await request(app).delete('/api/auth/me').set('Cookie', cookie).send({ password: user.password });
    const backIn = await loginCookie(user.email, user.password);
    const first = await request(app)
      .post('/api/auth/cancel-deletion')
      .set('Cookie', backIn)
      .send({ password: user.password });
    expect(first.status).toBe(200);
    const second = await request(app)
      .post('/api/auth/cancel-deletion')
      .set('Cookie', backIn)
      .send({ password: user.password });
    expect(second.status).toBe(404);
  });
});

describe('at most one live scheduled deletion per user', () => {
  it('a second scheduled request for the same user is rejected by the partial unique index', async () => {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    // Two concurrent DELETE /api/auth/me calls would both pass the
    // check-then-create; the index is what stops the second one landing.
    await expect(
      DeletionRequest.create({
        user: dbUser!._id,
        deleteRecipes: true,
        status: 'scheduled',
        deleteAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      })
    ).rejects.toThrow(/E11000/);
    // History is unrestricted: cancelling the first frees the slot.
    await DeletionRequest.updateOne(
      { user: dbUser!._id },
      { $set: { status: 'cancelled' } }
    );
    const again = await DeletionRequest.create({
      user: dbUser!._id,
      deleteRecipes: true,
      status: 'scheduled',
      deleteAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    expect(again.status).toBe('scheduled');
  });
});

describe('sign-in does NOT cancel a scheduled deletion', () => {
  it('a successful login leaves the scheduled request alone', async () => {
    const cookie = await loginCookie(user.email, user.password);
    await request(app).delete('/api/auth/me').set('Cookie', cookie).send({ password: user.password });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: user.password });
    expect(res.status).toBe(200);

    const dbUser = await User.findOne({ email: user.email });
    expect(
      (await DeletionRequest.findOne({ user: dbUser!._id }))!.status
    ).toBe('scheduled');
    // And /me still surfaces it, so the client can show the banner.
    const me = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `mealmate_token=${tokenFromCookie(res)}`);
    expect(me.body.scheduledDeletion).not.toBeNull();
  });
});

describe('removed public deletion-request endpoints', () => {
  it.each([
    '/api/auth/request-deletion',
    '/api/auth/confirm-deletion',
    '/api/auth/verify-contact-email',
    '/api/auth/approve-deletion',
    '/api/auth/deletion-request-preview',
    '/api/auth/reject-deletion',
    '/api/auth/flag-deletion',
    '/api/auth/report-deletion',
    '/api/auth/deletion-report-preview',
  ])('POST %s returns 404', async (path) => {
    const res = await request(app).post(path).send({ token: 'bogus' });
    expect(res.status).toBe(404);
  });
});

describe('processPendingDeletions sweep', () => {
  async function seedUser(
    email: string,
    deleteRecipes: boolean,
    deleteAt: Date
  ): Promise<{ userId: string; recipeId: string }> {
    const u = await User.create({ name: 'Sweep', email, password: 'longpass123' });
    const recipe = await Recipe.create({
      title: `Sweep Soup ${email}`,
      ingredients: [{ name: 'water' }],
      instructions: ['boil'],
      prepTime: 5,
      cookTime: 10,
      servings: 1,
      imageUrl: 'https://example.com/images/sweep-soup.jpg',
      createdBy: u._id,
    });
    await MealPlan.create({ user: u._id, weekStartDate: new Date('2026-01-05') });
    await GroceryList.create({ user: u._id, items: [{ ingredient: 'tomato' }] });
    await DeletionRequest.create({
      user: u._id,
      deleteRecipes,
      status: 'scheduled',
      deleteAt,
    });
    return { userId: String(u._id), recipeId: String(recipe._id) };
  }

  it('deletes only past-due requests and respects the Leave/Delete choice', async () => {
    const past = new Date(Date.now() - 1000);
    const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const doomed = await seedUser('doomed@example.com', true, past);
    const kept = await seedUser('kept@example.com', false, past);
    const waiting = await seedUser('waiting@example.com', false, future);

    const result = await processPendingDeletions();
    expect(result).toEqual({ checked: 2, deleted: 2, due: 2, claimed: 2, failed: 0, held: 0 });

    // deleteRecipes=true: the user, their recipe, plans and lists are gone.
    expect(await User.findById(doomed.userId)).toBeNull();
    expect(await Recipe.findById(doomed.recipeId)).toBeNull();
    expect(await MealPlan.findOne({ user: doomed.userId })).toBeNull();
    expect(await GroceryList.findOne({ user: doomed.userId })).toBeNull();
    // deleteRecipes=false: the user is gone but the recipe survives as a
    // community recipe.
    expect(await User.findById(kept.userId)).toBeNull();
    const keptRecipe = await Recipe.findById(kept.recipeId);
    expect(keptRecipe).not.toBeNull();
    expect(String(keptRecipe!.createdBy)).toBe(String(COMMUNITY_OWNER_ID));
    expect(await MealPlan.findOne({ user: kept.userId })).toBeNull();
    expect(await GroceryList.findOne({ user: kept.userId })).toBeNull();
    // Future-dated: untouched, still scheduled.
    expect(await User.findById(waiting.userId)).not.toBeNull();
    expect(
      (await DeletionRequest.findOne({ user: waiting.userId }))!.status
    ).toBe('scheduled');
    // Completed requests are done.
    expect(
      (await DeletionRequest.findOne({ user: doomed.userId }))!.status
    ).toBe('completed');
    expect(
      (await DeletionRequest.findOne({ user: kept.userId }))!.status
    ).toBe('completed');
  });

  it('is a no-op when nothing is due', async () => {
    expect(await processPendingDeletions()).toEqual({ checked: 0, deleted: 0, due: 0, claimed: 0, failed: 0, held: 0 });
  });

  it('does not delete a scheduled request cancelled by recovery before the sweep', async () => {
    const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const { userId } = await seedUser('cancelme@example.com', false, future);
    // The owner signs in and recovers before the sweep runs: the
    // scheduled deletion is cancelled, so the sweep must leave the
    // account alone.
    const cookie = await loginCookie('cancelme@example.com', 'longpass123');
    const cancel = await request(app)
      .post('/api/auth/cancel-deletion')
      .set('Cookie', cookie)
      .send({ password: user.password });
    expect(cancel.status).toBe(200);
    expect(await processPendingDeletions()).toEqual({ checked: 0, deleted: 0, due: 0, claimed: 0, failed: 0, held: 0 });
    expect(await User.findById(userId)).not.toBeNull();
    expect((await DeletionRequest.findOne({ user: userId }))!.status).toBe(
      'cancelled'
    );
  });

  it('does not cancel an already-claimed request, and the sweep still deletes it', async () => {
    const past = new Date(Date.now() - 1000);
    const { userId } = await seedUser('claimed@example.com', true, past);
    // Simulate a sweep that already claimed this request: status
    // 'deleting' with a fresh claimedAt.
    await DeletionRequest.updateOne(
      { user: userId },
      { $set: { status: 'deleting', claimedAt: new Date() } }
    );
    // The owner tries to recover after the claim: too late — the claim
    // is the point of no return, so the request is NOT cancelled. Past
    // deleteAt the session itself is rejected by protect (401) before
    // the handler, and no recovery emails go out.
    const cookie = await loginCookie('claimed@example.com', 'longpass123');
    const cancel = await request(app)
      .post('/api/auth/cancel-deletion')
      .set('Cookie', cookie)
      .send({ password: user.password });
    expect(cancel.status).toBe(401);
    expect((await DeletionRequest.findOne({ user: userId }))!.status).toBe(
      'deleting'
    );
    expect(mockedRecoveredToOwner).not.toHaveBeenCalled();
    expect(mockedRecoveredToAdmin).not.toHaveBeenCalled();
    expect(await User.findById(userId)).not.toBeNull();
    // A fresh claim is still being worked on, so this sweep leaves it.
    expect(await processPendingDeletions()).toEqual({ checked: 0, deleted: 0, due: 0, claimed: 0, failed: 0, held: 0 });
    expect(await User.findById(userId)).not.toBeNull();
    // Once the claim goes stale, the next sweep reclaims and finishes it.
    await DeletionRequest.updateOne(
      { user: userId },
      { $set: { claimedAt: new Date(Date.now() - 11 * 60 * 1000) } }
    );
    expect(await processPendingDeletions()).toEqual({ checked: 1, deleted: 1, due: 0, claimed: 1, failed: 0, held: 0 });
    expect(await User.findById(userId)).toBeNull();
    expect((await DeletionRequest.findOne({ user: userId }))!.status).toBe(
      'completed'
    );
  });

  it('reclaims a stale deleting claim and processes it', async () => {
    const past = new Date(Date.now() - 1000);
    const { userId } = await seedUser('stale@example.com', true, past);
    // A run that crashed after claiming: 'deleting' with an 11-minute-old
    // claimedAt.
    const staleAt = new Date(Date.now() - 11 * 60 * 1000);
    await DeletionRequest.updateOne(
      { user: userId },
      { $set: { status: 'deleting', claimedAt: staleAt } }
    );
    expect(await processPendingDeletions()).toEqual({ checked: 1, deleted: 1, due: 0, claimed: 1, failed: 0, held: 0 });
    expect(await User.findById(userId)).toBeNull();
    const done = await DeletionRequest.findOne({ user: userId });
    expect(done!.status).toBe('completed');
    // Completion clears the claim.
    expect(done!.claimedAt).toBeUndefined();
  });
  it('cleans up related records even when the user record is already gone', async () => {
    const past = new Date(Date.now() - 1000);
    const { userId, recipeId } = await seedUser('gone@example.com', true, past);
    // Earlier partial cleanup / direct DB delete: user gone, related
    // records left. The sweep must still remove them, not just mark
    // the request completed.
    await User.findByIdAndDelete(userId);
    expect(await processPendingDeletions()).toEqual({
      checked: 1, deleted: 1, due: 1, claimed: 1, failed: 0, held: 0,
    });
    expect(await Recipe.findById(recipeId)).toBeNull();
    expect(await MealPlan.findOne({ user: userId })).toBeNull();
    expect(await GroceryList.findOne({ user: userId })).toBeNull();
    expect(
      (await DeletionRequest.findOne({ user: userId }))!.status
    ).toBe('completed');
  });

  it('rolls back the whole cleanup when one delete fails, then retries clean', async () => {
    const past = new Date(Date.now() - 1000);
    const { userId, recipeId } = await seedUser('rollback@example.com', true, past);
    const spy = jest
      .spyOn(GroceryList, 'deleteMany')
      .mockRejectedValueOnce(new Error('injected failure'));
    try {
      expect(await processPendingDeletions()).toEqual({
        checked: 1, deleted: 0, due: 1, claimed: 1, failed: 1, held: 0,
      });
    } finally {
      spy.mockRestore();
    }
    // Nothing committed: user, recipe, plan and list all survive, and
    // the request is not completed.
    expect(await User.findById(userId)).not.toBeNull();
    expect(await Recipe.findById(recipeId)).not.toBeNull();
    expect(await MealPlan.findOne({ user: userId })).not.toBeNull();
    expect(await GroceryList.findOne({ user: userId })).not.toBeNull();
    expect(
      (await DeletionRequest.findOne({ user: userId }))!.status
    ).toBe('deleting');
    // Stale-claim reclaim retries the cleanup and finishes it.
    await DeletionRequest.updateOne(
      { user: userId },
      { $set: { claimedAt: new Date(Date.now() - 11 * 60 * 1000) } }
    );
    expect(await processPendingDeletions()).toEqual({
      checked: 1, deleted: 1, due: 0, claimed: 1, failed: 0, held: 0,
    });
    expect(await User.findById(userId)).toBeNull();
    expect(await MealPlan.findOne({ user: userId })).toBeNull();
    expect(await GroceryList.findOne({ user: userId })).toBeNull();
  });

  it('claims a released held deleting request with no claimedAt instead of stranding it', async () => {
    const past = new Date(Date.now() - 1000);
    const { userId } = await seedUser('released@example.com', false, past);
    // Restore-held deleting request, released by admin: deleting, not
    // held, and no claimedAt was ever set.
    await DeletionRequest.updateOne(
      { user: userId },
      { $set: { status: 'deleting', heldForReview: false }, $unset: { claimedAt: 1 } }
    );
    expect(await processPendingDeletions()).toEqual({
      checked: 1, deleted: 1, due: 0, claimed: 1, failed: 0, held: 0,
    });
    expect(await User.findById(userId)).toBeNull();
  });

  it('past deleteAt: login is refused and the sweep is kicked', async () => {
    const past = new Date(Date.now() - 1000);
    const { userId } = await seedUser('expired@example.com', false, past);
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'expired@example.com', password: 'longpass123' });
    expect(res.status).toBe(401);
    expect(await User.findById(userId)).toBeNull();
  });

  it('past deleteAt: recover is refused even with a live session', async () => {
    const cookie = await loginCookie(user.email, user.password);
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(Date.now() - 1000),
    });
    const res = await request(app)
      .post('/api/auth/cancel-deletion')
      .set('Cookie', cookie)
      .send({ password: user.password });
    // protect rejects the session past deleteAt; the sweep (interval
    // or run-now) is what deletes the account.
    expect(res.status).toBe(401);
    expect(await User.findById(dbUser!._id)).not.toBeNull();
    await processPendingDeletions();
    expect(await User.findById(dbUser!._id)).toBeNull();
  });

  it('sole admin cannot schedule self-deletion', async () => {
    await User.updateOne({ email: user.email }, { $set: { role: 'admin' } });
    const cookie = await loginCookie(user.email, user.password);
    const res = await request(app)
      .delete('/api/auth/me')
      .set('Cookie', cookie)
      .send({ password: user.password });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/only admin/i);
    expect(await DeletionRequest.countDocuments({})).toBe(0);
  });

  it('two admins cannot both schedule deletion in succession', async () => {
    await User.updateOne({ email: user.email }, { $set: { role: 'admin' } });
    await User.create({
      name: 'Second Admin', email: 'admin2@example.com',
      password: 'longpass123', role: 'admin',
    });
    const first = await request(app)
      .delete('/api/auth/me')
      .set('Cookie', await loginCookie(user.email, user.password))
      .send({ password: user.password });
    expect(first.status).toBe(200);
    // Scheduling left the first admin's role intact; the second must
    // still be refused — otherwise the sweep deletes both.
    const second = await request(app)
      .delete('/api/auth/me')
      .set('Cookie', await loginCookie('admin2@example.com', 'longpass123'))
      .send({ password: user.password });
    expect(second.status).toBe(400);
    expect(second.body.message).toMatch(/only admin/i);
    expect(await DeletionRequest.countDocuments({ status: 'scheduled' })).toBe(1);
  });

  it('sweep holds due deletions that would leave no admin', async () => {
    // Bypass the scheduling guard (restored/imported requests): both
    // admins due. The sweep must not delete both.
    await User.updateOne({ email: user.email }, { $set: { role: 'admin' } });
    const second = await User.create({
      name: 'Second Admin', email: 'admin2@example.com',
      password: 'longpass123', role: 'admin',
    });
    const first = await User.findOne({ email: user.email });
    const past = new Date(Date.now() - 1000);
    await DeletionRequest.create({
      user: first!._id, deleteRecipes: false, status: 'scheduled', deleteAt: past,
    });
    await DeletionRequest.create({
      user: second._id, deleteRecipes: false, status: 'scheduled', deleteAt: past,
    });
    const result = await processPendingDeletions();
    expect(result.deleted).toBe(0);
    expect(result.held).toBe(2);
    expect(await User.countDocuments({ role: 'admin' })).toBe(2);
    const held = await DeletionRequest.find({ heldForReview: true });
    expect(held).toHaveLength(2);
    expect(held.every((r) => r.status === 'scheduled')).toBe(true);
  });

  it('deletion cleans up suggestions and re-syncs RAG when recipes are deleted', async () => {
    const past = new Date(Date.now() - 1000);
    const { userId, recipeId } = await seedUser('suggest@example.com', true, past);
    const other = await User.create({
      name: 'Other', email: 'other@example.com', password: 'longpass123',
    });
    const base = {
      title: 'Suggested Soup',
      ingredients: [{ name: 'water' }],
      instructions: ['boil'],
      prepTime: 1, cookTime: 1, servings: 1,
    };
    // Submitted by the doomed user (target: someone else's recipe kept),
    // and submitted by another user targeting the doomed recipe.
    await RecipeSuggestion.create({ ...base, targetRecipeId: recipeId, suggestedBy: userId });
    await RecipeSuggestion.create({ ...base, targetRecipeId: recipeId, suggestedBy: other._id });
    (syncRecipesToRag as jest.Mock).mockClear();
    await processPendingDeletions();
    expect(await RecipeSuggestion.countDocuments({})).toBe(0);
    expect(syncRecipesToRag).toHaveBeenCalled();
  });

});

describe('deletion scheduling concurrency', () => {
  it('concurrent schedules for one account: one lands, one 409, one document', async () => {
    const cookie = await loginCookie(user.email, user.password);
    const [a, b] = await Promise.all([
      request(app).delete('/api/auth/me').set('Cookie', cookie).send({ password: user.password }),
      request(app).delete('/api/auth/me').set('Cookie', cookie).send({ password: user.password }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const stored = await User.findOne({ email: user.email });
    expect(
      await DeletionRequest.countDocuments({
        user: stored!._id,
        status: { $in: ['scheduled', 'deleting'] },
      })
    ).toBe(1);
  });

  it('no second schedule while the first is deleting (no orphan)', async () => {
    const cookie = await loginCookie(user.email, user.password);
    const stored = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: stored!._id,
      status: 'deleting',
      claimedAt: new Date(),
      // Future deleteAt: protect lets the session through, so the
      // scheduling handler's own live-request guard is what answers.
      deleteAt: new Date(Date.now() + 60 * 1000),
    });
    const res = await request(app)
      .delete('/api/auth/me')
      .set('Cookie', cookie)
      .send({ password: user.password });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/already in progress/i);
    expect(
      await DeletionRequest.countDocuments({ user: stored!._id })
    ).toBe(1);
  });

  it('two admins scheduling concurrently: exactly one is allowed', async () => {
    await User.create({
      name: 'Admin One',
      email: 'admin-one@example.com',
      password: 'longpass123',
      role: 'admin',
    });
    await User.create({
      name: 'Admin Two',
      email: 'admin-two@example.com',
      password: 'longpass123',
      role: 'admin',
    });
    const cookieOne = await loginCookie('admin-one@example.com', 'longpass123');
    const cookieTwo = await loginCookie('admin-two@example.com', 'longpass123');
    const [a, b] = await Promise.all([
      request(app).delete('/api/auth/me').set('Cookie', cookieOne).send({ password: user.password }),
      request(app).delete('/api/auth/me').set('Cookie', cookieTwo).send({ password: user.password }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 400]);
    expect(
      await DeletionRequest.countDocuments({ status: 'scheduled' })
    ).toBe(1);
  });

  it('pausing stops an already-running sweep and releases its claims', async () => {
    const past = new Date(Date.now() - 1000);
    const seeded = [];
    for (let i = 0; i < 3; i += 1) {
      const u = await User.create({
        name: 'Pause',
        email: `pause-${i}@example.com`,
        password: 'longpass123',
      });
      await DeletionRequest.create({
        user: u._id,
        status: 'scheduled',
        deleteAt: past,
      });
      seeded.push(String(u._id));
    }
    const sweep = processPendingDeletions();
    // Pause after the sweep has started (its first read is in flight).
    void pauseDeletionWorker();
    const result = await sweep;
    expect(result.deleted).toBe(0);
    for (const id of seeded) {
      expect(await User.findById(id)).not.toBeNull();
      const req = await DeletionRequest.findOne({ user: id });
      // Released back to scheduled, never stranded in deleting.
      expect(req!.status).toBe('scheduled');
      expect(req!.claimedAt).toBeUndefined();
    }
    resumeDeletionWorker();
    const after = await processPendingDeletions();
    expect(after.deleted).toBe(3);
  });

  it('pause is refcounted: one resume does not unpause another pauser', async () => {
    const u = await User.create({
      name: 'Refcount',
      email: 'refcount@example.com',
      password: 'longpass123',
    });
    await DeletionRequest.create({
      user: u._id,
      status: 'scheduled',
      deleteAt: new Date(Date.now() - 1000),
    });
    void pauseDeletionWorker();
    void pauseDeletionWorker();
    resumeDeletionWorker();
    expect((await processPendingDeletions()).deleted).toBe(0);
    expect(await User.findById(u._id)).not.toBeNull();
    resumeDeletionWorker();
    expect((await processPendingDeletions()).deleted).toBe(1);
  });
});
