import bcrypt from 'bcryptjs';
import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { MealPlan, DAYS_OF_WEEK } from '../models/MealPlan';
import { DeletionRequest } from '../models/DeletionRequest';
import { AbuseUnblock } from '../models/AbuseUnblock';
import {
  processPendingDeletions,
  countAbuseFlags,
  pauseDeletionWorker,
  resumeDeletionWorker,
  isDeletionWorkerPaused,
} from '../services/accountDeletion';
import {
  isMailConfigured,
  sendDeletionConfirmEmail,
  sendDeletionReviewEmail,
  sendDeletionReportNoticeToVictim,
  sendDeletionApprovedToRequester,
  sendDeletionApprovedToAccountOwner,
  sendDeletionDeclinedToRequester,
  sendContactVerifyEmail,
} from '../services/mailer';

jest.mock('../services/mailer', () => ({
  isMailConfigured: jest.fn(),
  sendPasswordResetEmail: jest.fn(),
  sendDeletionConfirmEmail: jest.fn(),
  sendDeletionReviewEmail: jest.fn(),
  sendDeletionReportNoticeToVictim: jest.fn(),
  sendDeletionApprovedToRequester: jest.fn(),
  sendDeletionApprovedToAccountOwner: jest.fn(),
  sendDeletionDeclinedToRequester: jest.fn(),
  sendContactVerifyEmail: jest.fn(),
  frontendBaseUrl: jest.fn(() => 'http://localhost:3000'),
  ownerInbox: jest.fn(() => 'owner@example.com'),
}));

const mockedIsMailConfigured = isMailConfigured as jest.Mock;
const mockedConfirmMail = sendDeletionConfirmEmail as jest.Mock;
const mockedReviewMail = sendDeletionReviewEmail as jest.Mock;
const mockedReportNoticeMail = sendDeletionReportNoticeToVictim as jest.Mock;
const mockedApprovedToRequester = sendDeletionApprovedToRequester as jest.Mock;
const mockedApprovedToOwner = sendDeletionApprovedToAccountOwner as jest.Mock;
const mockedDeclinedMail = sendDeletionDeclinedToRequester as jest.Mock;
const mockedContactVerifyMail = sendContactVerifyEmail as jest.Mock;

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
  const unblockId = new Types.ObjectId();
  const now = Date.now();
  const twoDaysAgo = new Date(now - 2 * 24 * 60 * 60 * 1000);
  const oneDayAgo = new Date(now - 1 * 24 * 60 * 60 * 1000);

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
    dismissedHints: [],
    createdAt: twoDaysAgo,
    updatedAt: twoDaysAgo,
  };
  const userB = {
    _id: userBId,
    name: 'Suspended',
    email: 'suspended@example.com',
    password: bcrypt.hashSync('suspendedpass123', 10),
    role: 'user',
    tokenVersion: 0,
    suspendedUntil: new Date(now + 10 * 24 * 60 * 60 * 1000),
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
  const days = DAYS_OF_WEEK.map((day) => ({
    day,
    dinner: day === 'Monday' ? recipeId : undefined,
    snacks: [],
  }));
  const plan = {
    _id: planId,
    user: userAId,
    weekStartDate: new Date('2026-01-05T12:00:00.000Z'),
    days,
    createdAt: twoDaysAgo,
    updatedAt: twoDaysAgo,
  };
  const flagged = () => ({
    _id: new Types.ObjectId(),
    user: userAId,
    contactEmail: 'forgiven@example.com',
    contactEmailVerified: true,
    claimedName: 'Forgiven',
    deleteRecipes: false,
    status: 'flagged',
    createdAt: twoDaysAgo,
    // Flags raised before the unblock: forgiven, must not count.
    updatedAt: twoDaysAgo,
  });
  const missingUserId = new Types.ObjectId();
  const deletionRequests = [
    flagged(),
    flagged(),
    flagged(),
    {
      _id: new Types.ObjectId(),
      user: missingUserId,
      contactEmail: 'gone@example.com',
      contactEmailVerified: false,
      claimedName: 'Gone',
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(now - 1000),
      createdAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    },
    {
      _id: new Types.ObjectId(),
      user: userAId,
      contactEmail: 'keepme@example.com',
      contactEmailVerified: false,
      claimedName: 'Restored',
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(now + 30 * 24 * 60 * 60 * 1000),
      createdAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    },
    {
      _id: new Types.ObjectId(),
      user: userAId,
      contactEmail: 'reachme@example.com',
      contactEmailVerified: false,
      claimedName: 'Restored',
      deleteRecipes: false,
      status: 'pending-confirmation',
      createdAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    },
    {
      _id: new Types.ObjectId(),
      user: userAId,
      contactEmail: 'reviewme@example.com',
      contactEmailVerified: false,
      claimedName: 'Restored',
      deleteRecipes: false,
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
        tokenTtlDays: 30,
        graceDays: 45,
        flagThreshold: 3,
        suspensionDays: 30,
        inactivityDays: 30,
        createdAt: twoDaysAgo,
        updatedAt: twoDaysAgo,
      },
    ],
    abuseunblocks: [
      {
        _id: unblockId,
        contactEmail: 'forgiven@example.com',
        unblockedAt: oneDayAgo,
        createdAt: oneDayAgo,
        updatedAt: oneDayAgo,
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
  await connectInMemoryDB();
});

beforeEach(async () => {
  mockedIsMailConfigured.mockReset();
  mockedConfirmMail.mockReset();
  mockedReviewMail.mockReset();
  mockedReportNoticeMail.mockReset();
  mockedApprovedToRequester.mockReset();
  mockedApprovedToOwner.mockReset();
  mockedDeclinedMail.mockReset();
  mockedContactVerifyMail.mockReset();
  mockedIsMailConfigured.mockReturnValue(true);
  mockedConfirmMail.mockResolvedValue(undefined);
  mockedReviewMail.mockResolvedValue(undefined);
  mockedReportNoticeMail.mockResolvedValue(undefined);
  mockedApprovedToRequester.mockResolvedValue(undefined);
  mockedApprovedToOwner.mockResolvedValue(undefined);
  mockedDeclinedMail.mockResolvedValue(undefined);
  mockedContactVerifyMail.mockResolvedValue(undefined);
  await User.create(admin);
});

afterEach(async () => {
  resumeDeletionWorker();
  await clearDB();
});

afterAll(async () => {
  await disconnectInMemoryDB();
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
    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send(bad);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Unsupported backup format version/i);
    expect(await User.countDocuments()).toBe(1);
    expect(await DeletionRequest.countDocuments()).toBe(0);
    expect(isDeletionWorkerPaused()).toBe(false);
  });

  it('rejects a counts mismatch and imports nothing', async () => {
    const cookie = await adminCookie();
    const bad = buildFixtureBackup();
    (bad.counts as Record<string, number>).users = 99;
    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send(bad);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/counts do not match/i);
    expect(await User.countDocuments()).toBe(1);
    expect(isDeletionWorkerPaused()).toBe(false);
  });

  it('rejects a file with no users collection and imports nothing', async () => {
    const cookie = await adminCookie();
    const bad = buildFixtureBackup();
    const collections = bad.collections as Record<string, unknown>;
    delete collections.users;
    delete (bad.counts as Record<string, number>).users;
    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send(bad);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/no users collection/i);
    expect(await User.countDocuments()).toBe(1);
  });

  it('restores the whole drill fixture: sign-in, plan, settings, suspension, forgiven strikes', async () => {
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
      deletionrequests: 7,
      deletionsettings: 1,
      abuseunblocks: 1,
    });
    // One scheduled request reconciled (account gone), one kept.
    expect(res.body.reconciled).toEqual({ completed: 1, keptScheduled: 1 });
    // Both outstanding links reissued.
    expect(res.body.reissued).toEqual({ confirmation: 1, review: 1 });
    expect(res.body.mailFailures).toEqual([]);
    // Contact-verification and report tokens are out of scope.
    expect(res.body.skipped).toContain('contact-verification tokens not reissued');
    expect(res.body.skipped).toContain('report tokens not reissued');
    expect(isDeletionWorkerPaused()).toBe(false);

    // The missing-account scheduled request is completed; the live one
    // is still scheduled. (Asserted before any sign-in as the restored
    // user: signing in cancels their live requests.)
    const gone = await DeletionRequest.findOne({ contactEmail: 'gone@example.com' });
    expect(gone!.status).toBe('completed');
    const kept = await DeletionRequest.findOne({ contactEmail: 'keepme@example.com' });
    expect(kept!.status).toBe('scheduled');

    // The reissued links carry fresh tokens.
    const pendingConfirm = await DeletionRequest.findOne({
      contactEmail: 'reachme@example.com',
    }).select('+confirmTokenHash +confirmTokenExpires');
    expect(pendingConfirm!.confirmTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(pendingConfirm!.confirmTokenExpires!.getTime()).toBeGreaterThan(Date.now());
    const pendingApproval = await DeletionRequest.findOne({
      contactEmail: 'reviewme@example.com',
    }).select('+approveTokenHash +approveTokenExpires');
    expect(pendingApproval!.approveTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(pendingApproval!.approveTokenExpires!.getTime()).toBeGreaterThan(Date.now());
    expect(mockedConfirmMail).toHaveBeenCalledTimes(1);
    expect(mockedConfirmMail.mock.calls[0][0]).toBe('restored@example.com');
    expect(mockedReviewMail).toHaveBeenCalledTimes(1);
    expect(mockedReviewMail.mock.calls[0][0]).toBe('owner@example.com');

    // (3) Deletion settings survived.
    const settingsRes = await request(app)
      .get('/api/admin/deletion-settings')
      .set('Cookie', cookie);
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.body.settings.graceDays).toBe(45);
    expect(settingsRes.body.settings.flagThreshold).toBe(3);

    // (5) Forgiven strikes stay forgiven.
    expect(await countAbuseFlags('forgiven@example.com')).toBe(0);
    expect(
      await AbuseUnblock.findOne({ contactEmail: 'forgiven@example.com' })
    ).not.toBeNull();

    // (4) The suspension still applies.
    const suspendedLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'suspended@example.com', password: 'suspendedpass123' });
    expect(suspendedLogin.status).toBe(401);
    expect(suspendedLogin.body.message).toMatch(/suspended/i);

    // (1) The restored user can sign in.
    const restoredCookie = await loginCookie(
      'restored@example.com',
      'restoredpass123'
    );

    // (2) The meal plan still references its recipe.
    const restoredUser = await User.findOne({ email: 'restored@example.com' });
    const plan = await MealPlan.findOne({ user: restoredUser!._id });
    const planRes = await request(app)
      .get(`/api/mealplans/${String(plan!._id)}`)
      .set('Cookie', restoredCookie);
    expect(planRes.status).toBe(200);
    const monday = planRes.body.plan.days.find(
      (d: { day: string }) => d.day === 'Monday'
    );
    expect(monday.dinner).not.toBeNull();
    expect(monday.dinner.title).toBe('Restored Soup');
  });

  it('re-running a restore is safe: the same import twice changes nothing', async () => {
    const cookie = await adminCookie();
    const fixture = buildFixtureBackup();
    expect((await request(app).post('/api/admin/restore').set('Cookie', cookie).send(fixture)).status).toBe(200);
    const second = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send(fixture);
    expect(second.status).toBe(200);
    expect(second.body.imported.users).toBe(2);
    expect(await User.countDocuments()).toBe(3);
    expect(await DeletionRequest.countDocuments()).toBe(7);
  });

  it('a mail failure does not fail the restore — it is listed', async () => {
    const cookie = await adminCookie();
    mockedConfirmMail.mockRejectedValueOnce(new Error('SMTP down'));
    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send(buildFixtureBackup());
    expect(res.status).toBe(200);
    expect(res.body.reissued.confirmation).toBe(0);
    expect(res.body.reissued.review).toBe(1);
    expect(res.body.mailFailures).toHaveLength(1);
    expect(res.body.mailFailures[0].kind).toBe('confirmation');
    expect(res.body.mailFailures[0].error).toMatch(/SMTP down/);
    // The request is still restored, with a fresh token, for a later retry.
    const pendingConfirm = await DeletionRequest.findOne({
      contactEmail: 'reachme@example.com',
    }).select('+confirmTokenHash');
    expect(pendingConfirm!.confirmTokenHash).toMatch(/^[0-9a-f]{64}$/);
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
      contactEmail: 'reachme@example.com',
      claimedName: 'Sweep',
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(Date.now() - 1000),
    });

    pauseDeletionWorker();
    expect(isDeletionWorkerPaused()).toBe(true);
    expect(await processPendingDeletions()).toEqual({ checked: 0, deleted: 0 });
    expect(await User.findById(u._id)).not.toBeNull();

    resumeDeletionWorker();
    expect(isDeletionWorkerPaused()).toBe(false);
    expect(await processPendingDeletions()).toEqual({ checked: 1, deleted: 1 });
    expect(await User.findById(u._id)).toBeNull();
  });
});
