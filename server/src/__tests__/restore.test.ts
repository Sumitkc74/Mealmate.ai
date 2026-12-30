import bcrypt from 'bcryptjs';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../app';
import { connectReplicaSetDB, clearDB, disconnectReplicaSetDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User, issuePasswordResetToken } from '../models/User';
import { createHash } from 'node:crypto';
import { MealPlan, DAYS_OF_WEEK } from '../models/MealPlan';
import { DeletionRequest } from '../models/DeletionRequest';
import { OpsRunReport } from '../models/OpsRunReport';
import { DeletionSettings } from '../models/DeletionSettings';
import { GroceryList } from '../models/GroceryList';
import { Recipe, COMMUNITY_OWNER_ID } from '../models/Recipe';
import { AccountTombstone } from '../models/AccountTombstone';
import { deleteAdminUser } from '../services/adminUsers';
import {
  processPendingDeletions,
  pauseDeletionWorker,
  resumeDeletionWorker,
  isDeletionWorkerPaused,
} from '../services/accountDeletion';

const app = createApp();

const admin = {
  name: 'Admin',
  email: 'admin@example.com',
  password: 'adminpass123',
  role: 'admin' as const,
};

async function loginCookie(email: string, password: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return `mealmate_token=${tokenFromCookie(res)}`;
}

async function adminCookie(): Promise<string> {
  return loginCookie(admin.email, admin.password);
}

/**
 * A backup file as the admin endpoint receives it: plain JSON, so
 * ObjectIds and Dates are strings. Built from real ObjectIds/Dates and
 * round-tripped through JSON, exactly like the wire format.
 */
function buildFixtureBackup(): Record<string, unknown> {
  const userAId = new Types.ObjectId();
  const userBId = new Types.ObjectId();
  const recipeId = new Types.ObjectId();
  const planId = new Types.ObjectId();
  const settingsId = new Types.ObjectId();
  const now = Date.now();
  const twoDaysAgo = new Date(now - 2 * 24 * 60 * 60 * 1000);

  const userA = {
    _id: userAId,
    name: 'Restored',
    email: 'restored@example.com',
    password: bcrypt.hashSync('restoredpass123', 10),
    role: 'user',
    tokenVersion: 0,
    pantry: [],
    dietaryPreferences: [],
    allergies: [],
    favoriteRecipes: [recipeId],
    dismissedHints: [],
    createdAt: twoDaysAgo,
    updatedAt: twoDaysAgo,
  };
  const userB = {
    _id: userBId,
    name: 'Second',
    email: 'second@example.com',
    password: bcrypt.hashSync('secondpass123', 10),
    role: 'user',
    tokenVersion: 0,
    pantry: [],
    dietaryPreferences: [],
    allergies: [],
    dismissedHints: [],
    createdAt: twoDaysAgo,
    updatedAt: twoDaysAgo,
  };
  const recipe = {
    _id: recipeId,
    title: 'Restored Soup',
    slug: 'restored-soup',
    ingredients: [{ name: 'water', quantity: 1, unit: 'cup' }],
    instructions: ['Boil.'],
    prepTime: 5,
    cookTime: 10,
    servings: 2,
    imageUrl: 'https://example.com/images/restored-soup.jpg',
    createdBy: userAId,
    createdAt: twoDaysAgo,
    updatedAt: twoDaysAgo,
  };
  // Legacy backup shape: dinner is a single id (no drinks field on
  // most days); Monday also carries new drinks/snacks arrays.
  const days = DAYS_OF_WEEK.map((day) => ({
    day,
    dinner: day === 'Monday' ? recipeId : undefined,
    ...(day === 'Monday' ? { drinks: [recipeId] } : {}),
    snacks: day === 'Monday' ? [recipeId] : [],
  }));
  const plan = {
    _id: planId,
    user: userAId,
    weekStartDate: new Date('2026-01-05T12:00:00.000Z'),
    days,
    createdAt: twoDaysAgo,
    updatedAt: twoDaysAgo,
  };
  const missingUserId = new Types.ObjectId();
  const deletionRequests = [
    {
      _id: new Types.ObjectId(),
      user: missingUserId,
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(now - 1000),
      createdAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    },
    {
      _id: new Types.ObjectId(),
      user: userAId,
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(now + 30 * 24 * 60 * 60 * 1000),
      createdAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    },
    // Legacy requests from the removed public deletion-request flow:
    // they can never proceed, so the restore cancels them.
    {
      _id: new Types.ObjectId(),
      user: userAId,
      deleteRecipes: false,
      status: 'pending-confirmation',
      createdAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    },
    {
      _id: new Types.ObjectId(),
      user: userAId,
      deleteRecipes: true,
      status: 'pending-approval',
      createdAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    },
  ];
  const collections = {
    users: [userA, userB],
    recipes: [recipe],
    mealplans: [plan],
    grocerylists: [],
    deletionrequests: deletionRequests,
    deletionsettings: [
      {
        _id: settingsId,
        key: 'deletion',
        graceDays: 45,
        createdAt: twoDaysAgo,
        updatedAt: twoDaysAgo,
      },
    ],
    linkcheckreports: [],
    recipesuggestions: [],
  };
  const counts: Record<string, number> = {};
  for (const [name, docs] of Object.entries(collections)) {
    counts[name] = docs.length;
  }
  // The wire format: ObjectIds and Dates as strings.
  return JSON.parse(
    JSON.stringify({
      success: true,
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      counts,
      collections,
    })
  ) as Record<string, unknown>;
}

beforeAll(async () => {
  // Restores run in a transaction, which needs a replica set — this
  // suite runs against a single-node in-memory replica set, not the
  // standalone server the other suites use. Set MM_MONGO_URI to point
  // it at an external replica set instead (manual proof runs).
  await connectReplicaSetDB();
  await User.syncIndexes();
  await DeletionRequest.syncIndexes();
});

beforeEach(async () => {
  await User.create(admin);
});

afterEach(async () => {
  resumeDeletionWorker();
  await clearDB();
});

afterAll(async () => {
  await disconnectReplicaSetDB();
});

describe('POST /api/admin/restore', () => {
  it('rejects a non-admin session with 403', async () => {
    const regular = await User.create({
      name: 'Regular',
      email: 'regular@example.com',
      password: 'regularpass123',
    });
    const cookie = await loginCookie(regular.email, 'regularpass123');
    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send(buildFixtureBackup());
    expect(res.status).toBe(403);
    expect(await User.countDocuments()).toBe(2);
  });

  it('rejects an unsupported format version and imports nothing', async () => {
    const cookie = await adminCookie();
    const bad = buildFixtureBackup();
    bad.formatVersion = 2;
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(bad);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/cannot restore/i);
    expect(await User.countDocuments()).toBe(1);
    expect(await DeletionRequest.countDocuments()).toBe(0);
    expect(isDeletionWorkerPaused()).toBe(false);
  });

  it('rejects a counts mismatch and imports nothing', async () => {
    const cookie = await adminCookie();
    const bad = buildFixtureBackup();
    (bad.counts as Record<string, number>).users = 99;
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(bad);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/does not add up/i);
    expect(await User.countDocuments()).toBe(1);
    expect(isDeletionWorkerPaused()).toBe(false);
  });

  it('rejects a file with no users collection and imports nothing', async () => {
    const cookie = await adminCookie();
    const bad = buildFixtureBackup();
    const collections = bad.collections as Record<string, unknown>;
    delete collections.users;
    delete (bad.counts as Record<string, number>).users;
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(bad);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/no users section/i);
    expect(await User.countDocuments()).toBe(1);
  });

  it('rejects unknown/arbitrary collections and imports nothing', async () => {
    const cookie = await adminCookie();
    const bad = buildFixtureBackup();
    const collections = bad.collections as Record<string, unknown>;
    collections.evilcollection = [{ _id: new Types.ObjectId().toHexString(), planted: true }];
    (bad.counts as Record<string, number>).evilcollection = 1;
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(bad);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/does not recognise \('evilcollection'\)/i);
    expect(await User.countDocuments()).toBe(1);
    expect(isDeletionWorkerPaused()).toBe(false);
  });

  it('ignores a transient aiusagecounters section instead of rejecting the backup', async () => {
    const cookie = await adminCookie();
    const backup = buildFixtureBackup();
    const collections = backup.collections as Record<string, unknown>;
    collections.aiusagecounters = [
      { _id: new Types.ObjectId().toHexString(), key: 'auth:0:deadbeef', count: 7 },
    ];
    (backup.counts as Record<string, number>).aiusagecounters = 1;
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(backup);
    expect(res.status).toBe(200);
    expect(res.body.imported.aiusagecounters).toBeUndefined();
  });

  it('restores the whole drill fixture: sign-in, plan, settings, scheduled deletions', async () => {
    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send(buildFixtureBackup());
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.imported).toMatchObject({
      users: 2,
      recipes: 1,
      mealplans: 1,
      deletionrequests: 4,
      deletionsettings: 1,
    });
    // Verification counts what actually landed, not what was attempted.
    expect(res.body.verified.users).toMatchObject({
      expected: 2,
      landed: 2,
    });
    expect(res.body.verified.users.upserted).toBe(2);
    expect(res.body.verified.users.modified).toBe(0);
    // One scheduled request reconciled (account gone), one kept, and the
    // two legacy requests from the removed public flow cancelled. The
    // kept request is held for an admin to release.
    expect(res.body.reconciled).toEqual({
      completed: 1,
      keptScheduled: 1,
      cancelledLegacy: 2,
      preservedCancellations: 0,
      heldForReview: 1,
      tombstonesApplied: 0,
      suppressedTombstoned: 0,
    });
    expect(res.body.skipped).toEqual(
      expect.arrayContaining([expect.stringContaining('old deletion request(s) were cancelled')])
    );
    expect(isDeletionWorkerPaused()).toBe(false);

    // The missing-account scheduled request is completed; the live one
    // is still scheduled; the two legacy requests are cancelled.
    const requests = await DeletionRequest.find().lean();
    expect(requests.filter((r) => r.status === 'completed')).toHaveLength(1);
    expect(requests.filter((r) => r.status === 'scheduled')).toHaveLength(1);
    expect(requests.filter((r) => r.status === 'cancelled')).toHaveLength(2);

    // Deletion settings survived.
    const settingsRes = await request(app)
      .get('/api/admin/deletion-settings')
      .set('Cookie', cookie);
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.body.settings).toEqual({ graceDays: 45 });

    // (1) Clean-database credential policy: the backup-era password
    // does NOT work for an account with no live copy; the owner sets
    // a new one through the reset flow, which clears the flag.
    const rejected = await request(app)
      .post('/api/auth/login')
      .send({ email: 'restored@example.com', password: 'restoredpass123' });
    expect(rejected.status).toBe(401);
    const restoredUser = await User.findOne({ email: 'restored@example.com' });
    expect(restoredUser!.passwordResetRequired).toBe(true);
    const resetToken = 'restore-reset-token-1234567890';
    await issuePasswordResetToken(
      String(restoredUser!._id),
      createHash('sha256').update(resetToken).digest('hex'),
      new Date(Date.now() + 60 * 60 * 1000)
    );
    const reset = await request(app)
      .post('/api/auth/reset-password')
      .send({ token: resetToken, password: 'brandnewpass123' });
    expect(reset.status).toBe(200);
    const restoredCookie = await loginCookie('restored@example.com', 'brandnewpass123');
    expect((await User.findOne({ email: 'restored@example.com' }))!.passwordResetRequired).toBe(
      false
    );

    // (2) The meal plan still references its recipe.
    const plan = await MealPlan.findOne({ user: restoredUser!._id });
    const planRes = await request(app)
      .get(`/api/mealplans/${String(plan!._id)}`)
      .set('Cookie', restoredCookie);
    expect(planRes.status).toBe(200);
    const monday = planRes.body.plan.days.find((d: { day: string }) => d.day === 'Monday');
    // Legacy single dinner reads back as a one-item array; the
    // drinks array revives but merges into dinner (deduped here,
    // same recipe), snacks populate too.
    expect(monday.dinner).toHaveLength(1);
    expect(monday.dinner[0].title).toBe('Restored Soup');
    expect(monday.drinks).toEqual([]);
    expect(monday.snacks[0].title).toBe('Restored Soup');
    expect(monday.breakfast).toEqual([]);

    // (3) Favorite recipes revive as native ObjectIds, not strings.
    const rawUser = await mongoose.connection
      .collection('users')
      .findOne({ email: 'restored@example.com' });
    expect(rawUser?.favoriteRecipes).toHaveLength(1);
    expect(rawUser?.favoriteRecipes[0]).toBeInstanceOf(Types.ObjectId);
    expect(String(rawUser?.favoriteRecipes[0])).toBe(String(plan!.days[0]!.dinner[0]));
  });

  it('a restore never re-arms a deletion the owner already cancelled', async () => {
    const cookie = await adminCookie();
    const fixture = buildFixtureBackup();
    const collections = fixture.collections as Record<string, Record<string, unknown>[]>;
    const userA = collections.users![0] as Record<string, unknown>;
    const requests = collections.deletionrequests! as Record<string, unknown>[];
    const scheduledForUserA = requests.find(
      (r) => r.status === 'scheduled' && String(r.user) === String(userA._id)
    )!;
    const scheduledForMissing = requests.find(
      (r) => r.status === 'scheduled' && String(r.user) !== String(userA._id)
    )!;
    // After the backup was taken the owner cancelled their own request,
    // and the sweep had claimed the other one (fresh claim, so the
    // sweep leaves it alone). A restore must not undo either decision.
    await User.create({
      _id: new Types.ObjectId(userA._id as string),
      name: 'Live',
      email: 'restored@example.com',
      password: 'live-pass-123',
    });
    await DeletionRequest.create({
      _id: new Types.ObjectId(scheduledForUserA._id as string),
      user: new Types.ObjectId(userA._id as string),
      deleteRecipes: false,
      status: 'cancelled',
    });
    await DeletionRequest.create({
      _id: new Types.ObjectId(scheduledForMissing._id as string),
      user: new Types.ObjectId(scheduledForMissing.user as string),
      deleteRecipes: false,
      status: 'deleting',
      claimedAt: new Date(),
    });

    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture);
    expect(res.status).toBe(200);
    // The in-flight request is held (it is still `deleting`); the
    // cancelled one is not — only live work is held.
    expect(res.body.reconciled).toEqual({
      completed: 0,
      keptScheduled: 0,
      cancelledLegacy: 2,
      preservedCancellations: 2,
      heldForReview: 1,
      tombstonesApplied: 0,
      suppressedTombstoned: 0,
    });
    expect(res.body.skipped).toEqual(
      expect.arrayContaining([expect.stringContaining('kept their current status')])
    );

    const cancelled = await DeletionRequest.findById(scheduledForUserA._id as string);
    expect(cancelled!.status).toBe('cancelled');
    const inFlight = await DeletionRequest.findById(scheduledForMissing._id as string);
    expect(inFlight!.status).toBe('deleting');

    // The sweep must not delete the owner who cancelled, and the
    // in-flight request's fresh claim keeps it out of the sweep too.
    const sweep = await processPendingDeletions();
    expect(sweep.deleted).toBe(0);
    expect(await User.findById(userA._id as string)).not.toBeNull();
  });

  it('a restore never drops a live in-flight claim: the whole live document is kept', async () => {
    const cookie = await adminCookie();
    const fixture = buildFixtureBackup();
    const collections = fixture.collections as Record<string, Record<string, unknown>[]>;
    const userA = collections.users![0] as Record<string, unknown>;
    const requests = collections.deletionrequests! as Record<string, unknown>[];
    const scheduledForUserA = requests.find(
      (r) => r.status === 'scheduled' && String(r.user) === String(userA._id)
    )!;
    // After the backup was taken the sweep claimed the request — the
    // backup still holds it as `scheduled` with no claimedAt. A restore
    // must keep the live document whole: status, claimedAt, and the
    // deleteAt the claim was made under. The claim is stale (11 minutes
    // old), so once the hold is released the sweep reclaims and
    // finishes the deletion instead of stranding it.
    const liveClaimedAt = new Date(Date.now() - 11 * 60 * 1000);
    const liveDeleteAt = new Date(Date.now() - 1000);
    await User.create({
      _id: new Types.ObjectId(userA._id as string),
      name: 'Live',
      email: 'restored@example.com',
      password: 'live-pass-123',
    });
    await DeletionRequest.create({
      _id: new Types.ObjectId(scheduledForUserA._id as string),
      user: new Types.ObjectId(userA._id as string),
      deleteRecipes: false,
      status: 'deleting',
      deleteAt: liveDeleteAt,
      claimedAt: liveClaimedAt,
    });

    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture);
    expect(res.status).toBe(200);
    expect(res.body.reconciled).toEqual({
      completed: 1,
      keptScheduled: 0,
      cancelledLegacy: 2,
      preservedCancellations: 1,
      heldForReview: 1,
      tombstonesApplied: 0,
      suppressedTombstoned: 0,
    });

    // The live document survived whole: status, claim, and deleteAt
    // are the live values, not the backup's — and the restore held it.
    const kept = await DeletionRequest.findById(scheduledForUserA._id as string).lean();
    expect(kept!.status).toBe('deleting');
    expect(kept!.claimedAt!.getTime()).toBe(liveClaimedAt.getTime());
    expect(kept!.deleteAt!.getTime()).toBe(liveDeleteAt.getTime());
    expect(kept!.heldForReview).toBe(true);

    // Held: the sweep skips it while the hold stands.
    const heldSweep = await processPendingDeletions();
    expect(heldSweep.deleted).toBe(0);
    expect(await User.findById(userA._id as string)).not.toBeNull();

    // Released: the stale claim is reclaimed and the deletion finishes.
    const release = await request(app)
      .post(`/api/admin/deletion-requests/${String(scheduledForUserA._id)}/release`)
      .set('Cookie', cookie);
    expect(release.status).toBe(200);
    expect(release.body.request).toMatchObject({
      id: String(scheduledForUserA._id),
      status: 'deleting',
      heldForReview: false,
    });
    const sweep = await processPendingDeletions();
    expect(sweep.deleted).toBe(1);
    expect(await User.findById(userA._id as string)).toBeNull();
    const done = await DeletionRequest.findById(scheduledForUserA._id as string).lean();
    expect(done!.status).toBe('completed');
  });

  it('restores over live singleton rows: backup rows replace by key, keeping the live _id', async () => {
    const cookie = await adminCookie();
    const fixture = buildFixtureBackup();
    const collections = fixture.collections as Record<string, Record<string, unknown>[]>;
    const counts = fixture.counts as Record<string, number>;
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);

    // The backup holds three ops rows and the deletion settings. A
    // running server writes its own rows within seconds of booting,
    // so seed the live DB with rows for two of those keys (fresh _ids,
    // different content) plus its own settings row. Without the
    // key-matched upsert the restore aborts here with a duplicate-key
    // 409 on `opsrunreports`.
    await OpsRunReport.syncIndexes();
    await DeletionSettings.syncIndexes();
    const liveRagSync = await OpsRunReport.create({
      key: 'rag-sync',
      outcome: 'failed',
      synced: 99,
    });
    const liveImageRepair = await OpsRunReport.create({
      key: 'image-repair',
      outcome: 'failed',
      repaired: 7,
    });
    const liveSettings = await DeletionSettings.create({
      key: 'deletion',
      graceDays: 7,
    });

    const opsRows = (['rag-sync', 'image-repair', 'deletion-sweep'] as const).map((key) => ({
      _id: new Types.ObjectId(),
      key,
      lastRanAt: twoDaysAgo,
      outcome: 'ok',
      synced: key === 'rag-sync' ? 5 : 0,
      skipped: 0,
      failed: 0,
      legacyChecked: 0,
      repaired: key === 'image-repair' ? 3 : 0,
      normalizeChecked: 0,
      normalized: 0,
      stillBroken: 0,
      due: key === 'deletion-sweep' ? 2 : 0,
      claimed: 0,
      deleted: 0,
      createdAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    }));
    collections.opsrunreports = opsRows;
    counts.opsrunreports = opsRows.length;

    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture);
    expect(res.status).toBe(200);
    expect(res.body.imported).toMatchObject({ opsrunreports: 3 });
    expect(res.body.verified.opsrunreports).toMatchObject({
      expected: 3,
      landed: 3,
    });

    // Key-matched rows carry the backup's content under the LIVE _id;
    // the key absent live is inserted normally under the backup _id.
    const ragSync = await OpsRunReport.findOne({ key: 'rag-sync' }).lean();
    expect(String(ragSync!._id)).toBe(String(liveRagSync._id));
    expect(ragSync!.outcome).toBe('ok');
    expect(ragSync!.synced).toBe(5);
    const imageRepair = await OpsRunReport.findOne({
      key: 'image-repair',
    }).lean();
    expect(String(imageRepair!._id)).toBe(String(liveImageRepair._id));
    expect(imageRepair!.outcome).toBe('ok');
    expect(imageRepair!.repaired).toBe(3);
    const sweepRow = await OpsRunReport.findOne({
      key: 'deletion-sweep',
    }).lean();
    expect(String(sweepRow!._id)).toBe(String(opsRows[2]!._id));
    expect(sweepRow!.due).toBe(2);
    expect(await OpsRunReport.countDocuments()).toBe(3);

    // The settings row likewise keeps its live _id with the backup's value.
    const settings = await DeletionSettings.findOne({
      key: 'deletion',
    }).lean();
    expect(String(settings!._id)).toBe(String(liveSettings._id));
    expect(settings!.graceDays).toBe(45);
    expect(await DeletionSettings.countDocuments()).toBe(1);
  });

  it('re-running a restore is safe: the same import twice changes nothing', async () => {
    const cookie = await adminCookie();
    const fixture = buildFixtureBackup();
    expect(
      (await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture)).status
    ).toBe(200);
    const second = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send(fixture);
    expect(second.status).toBe(200);
    expect(second.body.imported.users).toBe(2);
    expect(second.body.verified.users).toMatchObject({
      expected: 2,
      landed: 2,
    });
    expect(await User.countDocuments()).toBe(3);
    expect(await DeletionRequest.countDocuments()).toBe(4);
  });

  it('a restore never revives a revoked session: tokenVersion is max(live, backup) + 1', async () => {
    const victim = await User.create({
      name: 'Victim',
      email: 'victim@example.com',
      password: 'victimpass123',
    });
    const revokedCookie = await loginCookie(victim.email, 'victimpass123');
    // Password reset / forced sign-out revoked that JWT (version 0 -> 1).
    await User.updateOne({ _id: victim._id }, { $set: { tokenVersion: 1 } });
    // /me is a guest probe: a revoked token reads as signed out
    // (200 with user:null), not 401.
    const revokedMe = await request(app).get('/api/auth/me').set('Cookie', revokedCookie);
    expect(revokedMe.status).toBe(200);
    expect(revokedMe.body.user).toBeNull();

    // An older backup holding the victim at tokenVersion 0, plus a
    // user with no live copy at tokenVersion 5.
    const absentId = new Types.ObjectId();
    const now = new Date();
    const backupUser = (id: Types.ObjectId, email: string, tokenVersion: number) => ({
      _id: id,
      name: 'Backed Up',
      email,
      password: bcrypt.hashSync('victimpass123', 10),
      role: 'user',
      tokenVersion,
      pantry: [],
      dietaryPreferences: [],
      allergies: [],
      favoriteRecipes: [],
      dismissedHints: [],
      createdAt: now,
      updatedAt: now,
    });
    const fixture = JSON.parse(
      JSON.stringify({
        success: true,
        formatVersion: 1,
        exportedAt: now.toISOString(),
        counts: { users: 2 },
        collections: {
          users: [
            backupUser(victim._id as Types.ObjectId, victim.email, 0),
            backupUser(absentId, 'absent@example.com', 5),
          ],
        },
      })
    ) as Record<string, unknown>;

    const cookie = await adminCookie();
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture);
    expect(res.status).toBe(200);

    // max(live 1, backup 0) + 1, and backup + 1 with no live copy.
    expect((await User.findById(victim._id))!.tokenVersion).toBe(2);
    expect((await User.findById(absentId))!.tokenVersion).toBe(6);
    // The pre-revocation JWT stays rejected after the restore...
    // /me is a guest probe: a revoked token reads as signed out
    // (200 with user:null), not 401.
    const revokedMeAfter = await request(app).get('/api/auth/me').set('Cookie', revokedCookie);
    expect(revokedMeAfter.status).toBe(200);
    expect(revokedMeAfter.body.user).toBeNull();
    // ...while a fresh sign-in works.
    const fresh = await loginCookie(victim.email, 'victimpass123');
    expect((await request(app).get('/api/auth/me').set('Cookie', fresh)).status).toBe(200);
  });

  it('replace-not-merge: a live document loses fields the backup does not have', async () => {
    const cookie = await adminCookie();
    const fixture = buildFixtureBackup();
    const collections = fixture.collections as Record<string, Record<string, unknown>[]>;
    const userA = collections.users![0] as Record<string, unknown>;
    // A live copy of the backed-up user, promoted to admin after the
    // backup and holding a hint the backup does not have. The hint
    // is replaced away; the role is the exception — live roles are
    // preserved, never rolled back to the backup's (see the
    // demotion test below for the reverse direction).
    await User.create({
      _id: new Types.ObjectId(userA._id as string),
      name: 'Stale',
      email: 'restored@example.com',
      password: 'stale-pass-123',
      role: 'admin',
      dismissedHints: ['stale-hint'],
    });
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture);
    expect(res.status).toBe(200);
    const restored = await User.findOne({
      email: 'restored@example.com',
    }).lean();
    expect(restored!.name).toBe('Restored');
    expect(restored!.role).toBe('admin');
    expect(restored!.dismissedHints).toEqual([]);
  });

  it('a backup that conflicts with live data fails loudly and restores nothing', async () => {
    const cookie = await adminCookie();
    const fixture = buildFixtureBackup();
    // A live user with the backed-up email but a different _id: the
    // restore cannot land userA without violating the email unique
    // index, so the transaction must abort and nothing may land.
    await User.create({
      name: 'Live Conflict',
      email: 'restored@example.com',
      password: 'live-conflict-123',
    });
    const usersBefore = await User.countDocuments();
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/'users' section/i);
    // Pre-restore state intact: the conflicting user is untouched, and
    // no collection from the backup landed.
    expect(await User.countDocuments()).toBe(usersBefore);
    expect(await User.findOne({ email: 'restored@example.com' })).toMatchObject({
      name: 'Live Conflict',
    });
    expect(await DeletionRequest.countDocuments()).toBe(0);
    expect(await MealPlan.countDocuments()).toBe(0);
    expect(isDeletionWorkerPaused()).toBe(false);
  });

  it('runs against a replica set: the transaction needs one', async () => {
    const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
    expect(hello.setName).toBeDefined();
  });
});

describe('deletion worker pause', () => {
  it('processPendingDeletions skips while paused and resumes after', async () => {
    const u = await User.create({
      name: 'Sweep',
      email: 'sweep@example.com',
      password: 'longpass123',
    });
    await DeletionRequest.create({
      user: u._id,
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(Date.now() - 1000),
    });

    pauseDeletionWorker();
    expect(isDeletionWorkerPaused()).toBe(true);
    expect(await processPendingDeletions()).toEqual({
      checked: 0,
      deleted: 0,
      due: 0,
      claimed: 0,
      failed: 0,
      held: 0,
    });
    expect(await User.findById(u._id)).not.toBeNull();

    resumeDeletionWorker();
    expect(isDeletionWorkerPaused()).toBe(false);
    expect(await processPendingDeletions()).toEqual({
      checked: 1,
      deleted: 1,
      due: 1,
      claimed: 1,
      failed: 0,
      held: 0,
    });
    expect(await User.findById(u._id)).toBeNull();
  });
});

describe('restore concurrency and invariants', () => {
  it('concurrent restores are serialized and both succeed', async () => {
    const cookie = await adminCookie();
    const fixture = buildFixtureBackup();
    const [a, b] = await Promise.all([
      request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture),
      request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(isDeletionWorkerPaused()).toBe(false);
  });

  it('a backup holding the sole admin demoted does not demote them: live role preserved', async () => {
    const cookie = await adminCookie();
    const liveAdmin = await User.findOne({ email: admin.email });
    const fixture = buildFixtureBackup();
    const collections = fixture.collections as Record<string, Record<string, unknown>[]>;
    // The backup holds the sole live admin as a plain user (taken
    // before their promotion, or doctored). Roles never roll back,
    // so the restore lands and the admin stays admin — this is also
    // why the zero-admin guard no longer triggers on role alone.
    collections.users = [
      {
        _id: String(liveAdmin!._id),
        name: 'Admin',
        email: admin.email,
        password: '$2a$10$abcdefghijklmnopqrstuv',
        role: 'user',
        tokenVersion: 0,
        pantry: [],
        dietaryPreferences: [],
        allergies: [],
        favoriteRecipes: [],
        dismissedHints: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    (fixture.counts as Record<string, number>).users = 1;
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture);
    expect(res.status).toBe(200);
    expect((await User.findOne({ email: admin.email }))!.role).toBe('admin');
  });

  it('refuses a restore that would leave no admin, importing nothing', async () => {
    const cookie = await adminCookie();
    const liveAdmin = await User.findOne({ email: admin.email });
    const fixture = buildFixtureBackup();
    const collections = fixture.collections as Record<string, Record<string, unknown>[]>;
    // The import cannot demote anyone anymore, but a tombstone for
    // the sole admin would purge them: the guard aborts the whole
    // restore instead of locking every admin out.
    collections.accounttombstones = [
      {
        _id: String(liveAdmin!._id),
        user: String(liveAdmin!._id),
        deleteRecipes: false,
        deletedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    (fixture.counts as Record<string, number>).accounttombstones = 1;
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/no admin/i);
    expect((await User.findOne({ email: admin.email }))!.role).toBe('admin');
    expect(await MealPlan.countDocuments()).toBe(0);
  });

  it('a demoted admin does not regain admin from an older backup', async () => {
    const cookie = await adminCookie();
    // Live: formerly an admin, demoted after the backup was taken.
    const demoted = await User.create({
      name: 'Demoted',
      email: 'demoted@example.com',
      password: 'demotedpass123',
      role: 'user',
    });
    const fixture = buildFixtureBackup();
    const collections = fixture.collections as Record<string, Record<string, unknown>[]>;
    collections.users = [
      {
        _id: String(demoted._id),
        name: 'Demoted',
        email: 'demoted@example.com',
        password: '$2a$10$abcdefghijklmnopqrstuv',
        role: 'admin',
        tokenVersion: 0,
        pantry: [],
        dietaryPreferences: [],
        allergies: [],
        favoriteRecipes: [],
        dismissedHints: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    (fixture.counts as Record<string, number>).users = 1;
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture);
    expect(res.status).toBe(200);
    expect((await User.findById(demoted._id))!.role).toBe('user');
    // And signing in grants no admin access.
    const demotedCookie = await loginCookie('demoted@example.com', 'demotedpass123');
    expect(
      (await request(app).get('/api/admin/deletion-settings').set('Cookie', demotedCookie)).status
    ).toBe(403);
  });

  it('clean recovery: a backup admin with no live copy restores as a plain user, with a warning', async () => {
    const cookie = await adminCookie();
    const fixture = buildFixtureBackup();
    const collections = fixture.collections as Record<string, Record<string, unknown>[]>;
    const ghostAdminId = new Types.ObjectId();
    collections.users = [
      {
        _id: String(ghostAdminId),
        name: 'Ghost Admin',
        email: 'ghost-admin@example.com',
        password: '$2a$10$abcdefghijklmnopqrstuv',
        role: 'admin',
        tokenVersion: 0,
        pantry: [],
        dietaryPreferences: [],
        allergies: [],
        favoriteRecipes: [],
        dismissedHints: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    (fixture.counts as Record<string, number>).users = 1;
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture);
    expect(res.status).toBe(200);
    const restored = await User.findById(ghostAdminId);
    expect(restored!.role).toBe('user');
    expect(restored!.passwordResetRequired).toBe(true);
    expect(res.body.skipped).toEqual(
      expect.arrayContaining([expect.stringContaining("restored as a regular user, not 'admin'")])
    );
    // The admin who ran the restore is untouched, so the restored
    // account can be re-granted admin manually from here.
    expect((await User.findOne({ email: admin.email }))!.role).toBe('admin');
  });

  it('preserves live lockout and reset-token state across a restore', async () => {
    const cookie = await adminCookie();
    const fixture = buildFixtureBackup();
    const collections = fixture.collections as Record<string, Record<string, unknown>[]>;
    const userA = collections.users![0] as Record<string, unknown>;
    const lockUntil = new Date(Date.now() + 15 * 60 * 1000);
    await User.create({
      _id: new Types.ObjectId(userA._id as string),
      name: 'Live',
      email: 'restored@example.com',
      password: 'livepassword123',
      failedLoginAttempts: 4,
      failedLoginAttemptTimes: [new Date()],
      lockUntil,
      passwordResetToken: 'live-reset-hash',
      passwordResetExpires: new Date(Date.now() + 60 * 60 * 1000),
      passwordResetTokens: [
        { tokenHash: 'live-reset-hash', expiresAt: new Date(Date.now() + 60 * 60 * 1000) },
      ],
    });
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture);
    expect(res.status).toBe(200);
    const restored = await User.findOne({ email: 'restored@example.com' })
      .select('+failedLoginAttempts +lockUntil +passwordResetToken +passwordResetTokens')
      .lean();
    expect(restored!.name).toBe('Restored');
    expect(restored!.failedLoginAttempts).toBe(4);
    expect(new Date(restored!.lockUntil!).getTime()).toBe(lockUntil.getTime());
    expect(restored!.passwordResetToken).toBe('live-reset-hash');
    expect(restored!.passwordResetTokens).toHaveLength(1);
  });
});

describe('restore tombstones + credentials (staging scenario)', () => {
  it('backup before deletion + password change: deleted stays gone, old password rejected, new works', async () => {
    const cookie = await adminCookie();
    const adminUser = await User.findOne({ email: admin.email });
    const victim = await User.create({
      name: 'Victim',
      email: 'victim@example.com',
      password: 'victimpass123',
    });
    const changer = await User.create({
      name: 'Changer',
      email: 'changer@example.com',
      password: 'oldpassword123',
    });
    await MealPlan.create({ user: victim._id, weekStartDate: new Date() });
    await GroceryList.create({
      user: victim._id,
      items: [{ ingredient: 'water' }],
    });
    const recipe = await Recipe.create({
      title: 'Victim Soup',
      ingredients: [{ name: 'water', quantity: 1, unit: 'cup' }],
      instructions: ['Boil.'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      imageUrl: 'https://example.com/images/victim-soup.jpg',
      createdBy: victim._id,
    });

    // Backup taken BEFORE the deletion and the password change.
    const exported = await request(app).get('/api/admin/backup').set('Cookie', cookie);
    expect(exported.status).toBe(200);
    expect(exported.body.collections.accounttombstones).toEqual([]);

    // Admin deletes the victim (no deletion request exists), and the
    // changer changes their password.
    await deleteAdminUser(String(adminUser!._id), String(victim._id));
    expect(await AccountTombstone.findById(victim._id)).not.toBeNull();
    const changerDoc = await User.findById(changer._id).select('+password');
    changerDoc!.password = 'newpassword123';
    await changerDoc!.save();

    // Restore the pre-deletion backup over the live database.
    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send(exported.body);
    expect(res.status).toBe(200);
    expect(res.body.reconciled.tombstonesApplied).toBe(1);
    // user + meal plan + grocery list + recipe suppressed.
    expect(res.body.reconciled.suppressedTombstoned).toBe(4);

    // Deleted account and its data stay gone; the recipe survives as
    // a community recipe (the deletion kept it), not re-owned.
    expect(await User.findById(victim._id)).toBeNull();
    expect(await MealPlan.countDocuments({ user: victim._id })).toBe(0);
    expect(await GroceryList.countDocuments({ user: victim._id })).toBe(0);
    const keptRecipe = await Recipe.findById(recipe._id);
    expect(String(keptRecipe!.createdBy)).toBe(String(COMMUNITY_OWNER_ID));
    const victimLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'victim@example.com', password: 'victimpass123' });
    expect(victimLogin.status).toBe(401);

    // Old password stays rejected; the current one works.
    const oldLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'changer@example.com', password: 'oldpassword123' });
    expect(oldLogin.status).toBe(401);
    await loginCookie('changer@example.com', 'newpassword123');

    // Tombstones ride the next export... (restore bumped the admin's
    // tokenVersion too, so sign in again first)
    const exported2 = await request(app)
      .get('/api/admin/backup')
      .set('Cookie', await adminCookie());
    expect(exported2.body.collections.accounttombstones).toHaveLength(1);
    expect(exported2.body.collections.accounttombstones[0]._id).toBe(String(victim._id));

    // ...and a backup-carried tombstone alone (no live tombstone,
    // clean-database style) still suppresses the account.
    await AccountTombstone.deleteMany({});
    const withTombstone = JSON.parse(JSON.stringify(exported.body)) as {
      collections: Record<string, unknown[]>;
      counts: Record<string, number>;
    };
    withTombstone.collections.accounttombstones = exported2.body.collections.accounttombstones;
    withTombstone.counts.accounttombstones = 1;
    const res2 = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', await adminCookie())
      .send(withTombstone);
    expect(res2.status).toBe(200);
    expect(await User.findById(victim._id)).toBeNull();
    expect(await MealPlan.countDocuments({ user: victim._id })).toBe(0);
    expect(await AccountTombstone.findById(victim._id)).not.toBeNull();
  });
});

describe('restore recipe normalizedTitle', () => {
  it('sets normalizedTitle and suffixes duplicate titles within the backup', async () => {
    const cookie = await adminCookie();
    const fixture = buildFixtureBackup();
    const collections = fixture.collections as Record<string, Record<string, unknown>[]>;
    const original = collections.recipes![0] as Record<string, unknown>;
    const duplicate = {
      ...original,
      _id: new Types.ObjectId().toString(),
      slug: 'restored-soup-copy',
    };
    delete (original as Record<string, unknown>).normalizedTitle;
    collections.recipes = [original, duplicate];
    (fixture.counts as Record<string, number>).recipes = 2;
    const res = await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture);
    expect(res.status).toBe(200);
    const db = mongoose.connection.db!;
    const recipes = await db.collection('recipes').find({}).sort({ title: 1 }).toArray();
    expect(recipes).toHaveLength(2);
    expect(recipes.map((r) => r.normalizedTitle).sort()).toEqual([
      'restored-soup',
      'restored-soup-2',
    ]);
    expect(recipes.map((r) => r.title).sort()).toEqual(['Restored Soup', 'Restored Soup (2)']);
  });

  it('suffixes a restored recipe whose title collides with a live recipe', async () => {
    const cookie = await adminCookie();
    const adminUser = await User.findOne({ email: admin.email });
    const db = mongoose.connection.db!;
    await db.collection('recipes').insertOne({
      _id: new Types.ObjectId(),
      title: 'Restored Soup',
      slug: 'restored-soup-live',
      normalizedTitle: 'restored-soup',
      ingredients: [],
      instructions: [],
      createdBy: adminUser!._id,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send(buildFixtureBackup());
    expect(res.status).toBe(200);
    const recipes = await db.collection('recipes').find({}).toArray();
    expect(recipes).toHaveLength(2);
    expect(recipes.map((r) => r.normalizedTitle).sort()).toEqual([
      'restored-soup',
      'restored-soup-2',
    ]);
  });
});
