import { createHash, randomBytes } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { DeletionRequest } from '../models/DeletionRequest';
import { Recipe, COMMUNITY_OWNER_ID } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import {
  processPendingDeletions,
  countAbuseFlags,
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

const user = { name: 'Deleter', email: 'deleter@example.com', password: 'longpass123' };
// The owner's decision endpoints need the signed-in admin account.
const admin = {
  name: 'Admin',
  email: 'admin@example.com',
  password: 'adminpass123',
  role: 'admin' as const,
};

/** Log in and return the session cookie (mealmate_token=...). */
async function loginCookie(email: string, password: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return `mealmate_token=${tokenFromCookie(res)}`;
}

async function adminCookie(): Promise<string> {
  return loginCookie(admin.email, admin.password);
}

beforeAll(async () => {
  await connectInMemoryDB();
  await DeletionRequest.syncIndexes();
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
  // Create the user directly (not via the API) so these tests do not spend
  // the auth rate-limit budget (20 requests / 15 min) on registrations.
  // Last sign-in 31 days ago: the deletion-request flow only accepts
  // accounts inactive for 30+ days, and this fixture is the request target.
  await User.create({
    ...user,
    lastSignInAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
  });
  await User.create(admin);
});

afterEach(async () => {
  await clearDB();
});

afterAll(async () => {
  await disconnectInMemoryDB();
});

function tokenFromUrl(url: string): string {
  return new URL(url).searchParams.get('token') as string;
}

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/** A raw token shaped like the ones the controller generates (64 hex chars). */
const RAW_TOKEN =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

describe('POST /api/auth/request-deletion', () => {
  it('returns 503 when mail is not configured', async () => {
    mockedIsMailConfigured.mockReturnValue(false);
    const res = await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: user.email,
        contactEmail: 'reachme@example.com',
        name: user.name,
        cannotAccessEmail: false,
      });
    expect(res.status).toBe(503);
    expect(mockedConfirmMail).not.toHaveBeenCalled();
    expect(mockedReviewMail).not.toHaveBeenCalled();
    expect(await DeletionRequest.countDocuments()).toBe(0);
  });

  it('email-access path: creates a pending-confirmation request and emails a confirm link', async () => {
    const res = await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: user.email,
        contactEmail: 'reachme@example.com',
        name: user.name,
        recipe: 'My Soup',
        deleteRecipes: false,
        cannotAccessEmail: false,
      });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/request received/i);
    expect(mockedConfirmMail).toHaveBeenCalledTimes(1);
    expect(mockedConfirmMail.mock.calls[0][0]).toBe(user.email);
    expect(mockedReviewMail).not.toHaveBeenCalled();
    // The email-access path is the owner themselves: no victim notice.
    expect(mockedReportNoticeMail).not.toHaveBeenCalled();
    // The contact address gets its own verification link, so a flag on
    // this request can count as a strike once the requester proves they
    // control it.
    expect(mockedContactVerifyMail).toHaveBeenCalledTimes(1);
    expect(mockedContactVerifyMail.mock.calls[0][0]).toBe('reachme@example.com');
    const verifyUrl = mockedContactVerifyMail.mock.calls[0][1] as string;
    expect(verifyUrl).toContain('/verify-contact-email?token=');
    expect(tokenFromUrl(verifyUrl)).toHaveLength(64);

    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' }).select(
      '+confirmTokenHash +confirmTokenExpires +contactVerifyTokenHash +contactVerifyTokenExpires'
    );
    expect(stored).not.toBeNull();
    expect(stored!.status).toBe('pending-confirmation');
    expect(stored!.deleteRecipes).toBe(false);
    expect(stored!.claimedName).toBe(user.name);
    expect(stored!.claimedRecipe).toBe('My Soup');
    expect(stored!.confirmTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored!.confirmTokenExpires?.getTime()).toBeGreaterThan(Date.now());
    expect(stored!.contactEmailVerified).toBe(false);
    expect(stored!.contactVerifyTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored!.contactVerifyTokenExpires?.getTime()).toBeGreaterThan(Date.now());
    expect(tokenFromUrl(mockedConfirmMail.mock.calls[0][1] as string)).toHaveLength(64);
  });

  it('lost-email path: creates a pending-approval request and emails the owner the real account details', async () => {
    const dbUser = await User.findOne({ email: user.email });
    await Recipe.create({
      title: 'Deleter Soup',
      ingredients: [{ name: 'water' }],
      instructions: ['boil'],
      prepTime: 5,
      cookTime: 10,
      servings: 1,
      imageUrl: 'https://example.com/images/deleter-soup.jpg',
      createdBy: dbUser!._id,
    });

    const res = await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: user.email,
        contactEmail: 'reachme@example.com',
        name: user.name,
        recipe: 'Deleter Soup',
        deleteRecipes: true,
        cannotAccessEmail: true,
      });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/request received/i);
    expect(mockedReviewMail).toHaveBeenCalledTimes(1);
    expect(mockedConfirmMail).not.toHaveBeenCalled();
    // The contact address gets its own verification link here too.
    expect(mockedContactVerifyMail).toHaveBeenCalledTimes(1);
    expect(mockedContactVerifyMail.mock.calls[0][0]).toBe('reachme@example.com');
    const verifyUrl = mockedContactVerifyMail.mock.calls[0][1] as string;
    expect(verifyUrl).toContain('/verify-contact-email?token=');
    expect(tokenFromUrl(verifyUrl)).toHaveLength(64);

    // The review email goes to the owner's inbox, carries the account's
    // real details next to what the requester claimed, and an Approve link.
    const [to, details, approveUrl] = mockedReviewMail.mock.calls[0] as [
      string,
      Record<string, unknown>,
      string,
    ];
    expect(to).toBe('owner@example.com');
    expect(details.accountEmail).toBe(user.email);
    expect(details.accountName).toBe(user.name);
    expect(details.claimedName).toBe(user.name);
    expect(details.claimedRecipe).toBe('Deleter Soup');
    expect(details.recipeCount).toBe(1);
    expect(details.recipeTitles).toContain('Deleter Soup');
    expect(details.deleteRecipes).toBe(true);
    expect(details.contactEmailVerified).toBe(false);
    expect(approveUrl).toContain('/approve-deletion?token=');
    expect(tokenFromUrl(approveUrl)).toHaveLength(64);
    // First request from this contact: no history to show yet.
    expect(details.priorFlags).toBe(0);
    expect(details.priorRequests).toBe(0);

    // The victim (registered email) gets a notice with their own report
    // link — a separate token from the owner's approve link.
    expect(mockedReportNoticeMail).toHaveBeenCalledTimes(1);
    const [noticeTo, noticeName, reportUrl] = mockedReportNoticeMail.mock
      .calls[0] as [string, string, string];
    expect(noticeTo).toBe(user.email);
    expect(noticeName).toBe(user.name);
    expect(reportUrl).toContain('/report-deletion?token=');
    expect(tokenFromUrl(reportUrl)).toHaveLength(64);
    expect(tokenFromUrl(reportUrl)).not.toBe(tokenFromUrl(approveUrl));

    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' }).select(
      '+approveTokenHash +approveTokenExpires +reportTokenHash +reportTokenExpiresAt +contactVerifyTokenHash +contactVerifyTokenExpires'
    );
    expect(stored!.status).toBe('pending-approval');
    expect(stored!.deleteRecipes).toBe(true);
    expect(stored!.approveTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored!.reportTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored!.reportTokenExpiresAt?.getTime()).toBeGreaterThan(Date.now());
    expect(stored!.contactEmailVerified).toBe(false);
    expect(stored!.contactVerifyTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored!.contactVerifyTokenExpires?.getTime()).toBeGreaterThan(Date.now());
  });

  it('records the signed-in requester on the request', async () => {
    const requester = await User.create({
      name: 'Requester',
      email: 'requester@example.com',
      password: 'longpass123',
    });
    const cookie = await loginCookie(requester.email, 'longpass123');
    const res = await request(app)
      .post('/api/auth/request-deletion')
      .set('Cookie', cookie)
      .send({
        email: user.email,
        contactEmail: 'reachme@example.com',
        name: user.name,
        cannotAccessEmail: true,
      });
    expect(res.status).toBe(200);
    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' });
    expect(stored).not.toBeNull();
    expect(String(stored!.requesterId)).toBe(String(requester._id));
  });

  it('records no requester for a signed-out submission', async () => {
    const res = await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: user.email,
        contactEmail: 'reachme@example.com',
        name: user.name,
        cannotAccessEmail: true,
      });
    expect(res.status).toBe(200);
    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' });
    expect(stored).not.toBeNull();
    expect(stored!.requesterId).toBeUndefined();
  });

  it('answers the same for an unknown email and sends nothing', async () => {
    const res = await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: 'nobody@example.com',
        contactEmail: 'reachme@example.com',
        name: 'Nobody',
        cannotAccessEmail: false,
      });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/request received/i);
    expect(mockedConfirmMail).not.toHaveBeenCalled();
    expect(mockedReviewMail).not.toHaveBeenCalled();
    expect(await DeletionRequest.countDocuments()).toBe(0);
  });

  it('validates input', async () => {
    const res = await request(app)
      .post('/api/auth/request-deletion')
      .send({ email: 'bad', contactEmail: 'also-bad', name: 'X' });
    expect(res.status).toBe(400);
  });

  it('refuses a recently active account, with the same generic answer', async () => {
    // The fixture user is inactive (31 days). Make a second user who
    // signed in an hour ago: their request is silently dropped.
    await User.create({
      name: 'Active',
      email: 'active@example.com',
      password: 'longpass123',
      lastSignInAt: new Date(Date.now() - 60 * 60 * 1000),
    });
    const res = await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: 'active@example.com',
        contactEmail: 'reachme@example.com',
        name: 'Active',
        cannotAccessEmail: false,
      });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/request received/i);
    expect(mockedConfirmMail).not.toHaveBeenCalled();
    expect(mockedReviewMail).not.toHaveBeenCalled();
    expect(await DeletionRequest.countDocuments()).toBe(0);
  });

  it('falls back to the creation date when no sign-in is on record', async () => {
    // No lastSignInAt: created just now, so still active — refused.
    await User.create({
      name: 'Fresh',
      email: 'fresh@example.com',
      password: 'longpass123',
    });
    const refused = await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: 'fresh@example.com',
        contactEmail: 'reachme@example.com',
        name: 'Fresh',
        cannotAccessEmail: false,
      });
    expect(refused.status).toBe(200);
    expect(await DeletionRequest.countDocuments()).toBe(0);

    // No lastSignInAt either, but created 31 days ago (explicit createdAt
    // at create time — Mongoose guards createdAt against later updates):
    // the fallback now says inactive, so the request goes through.
    await User.create({
      name: 'Old',
      email: 'old@example.com',
      password: 'longpass123',
      createdAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
    });
    const allowed = await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: 'old@example.com',
        contactEmail: 'reachme@example.com',
        name: 'Old',
        cannotAccessEmail: false,
      });
    expect(allowed.status).toBe(200);
    expect(await DeletionRequest.countDocuments()).toBe(1);
    expect(mockedConfirmMail).toHaveBeenCalledTimes(1);
  });

  it('leaves a scheduled deletion alone and creates nothing', async () => {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    // A new public request must never displace an approved deletion:
    // same generic answer, no new request, no mail, scheduled untouched.
    const res = await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: user.email,
        contactEmail: 'reachme@example.com',
        name: user.name,
        cannotAccessEmail: false,
      });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/request received/i);
    expect(await DeletionRequest.countDocuments()).toBe(1);
    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' });
    expect(stored!.status).toBe('scheduled');
    expect(mockedConfirmMail).not.toHaveBeenCalled();
    expect(mockedReviewMail).not.toHaveBeenCalled();
    expect(mockedContactVerifyMail).not.toHaveBeenCalled();
  });

  it('supersedes a pending-approval request and creates a new one', async () => {
    const dbUser = await User.findOne({ email: user.email });
    const old = await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'pending-approval',
      approveTokenHash: hashToken(RAW_TOKEN),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const res = await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: user.email,
        contactEmail: 'reachme@example.com',
        name: user.name,
        cannotAccessEmail: false,
      });
    expect(res.status).toBe(200);
    expect((await DeletionRequest.findById(old._id))!.status).toBe('cancelled');
    expect(await DeletionRequest.countDocuments()).toBe(2);
    const created = await DeletionRequest.findOne({
      status: 'pending-confirmation',
    });
    expect(created).not.toBeNull();
    expect(mockedConfirmMail).toHaveBeenCalledTimes(1);
  });

  it('still returns the generic answer when the confirmation email fails', async () => {
    mockedConfirmMail.mockRejectedValueOnce(new Error('Resend down'));
    const res = await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: user.email,
        contactEmail: 'reachme@example.com',
        name: user.name,
        cannotAccessEmail: false,
      });
    // A failed send must not turn into an error that reveals an
    // eligible account exists: the request is created either way.
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/request received/i);
    expect(await DeletionRequest.countDocuments()).toBe(1);
    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' });
    expect(stored!.status).toBe('pending-confirmation');
  });

  it('still returns the generic answer when the review email fails', async () => {
    mockedReviewMail.mockRejectedValueOnce(new Error('Resend down'));
    const res = await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: user.email,
        contactEmail: 'reachme@example.com',
        name: user.name,
        cannotAccessEmail: true,
      });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/request received/i);
    expect(await DeletionRequest.countDocuments()).toBe(1);
    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' });
    expect(stored!.status).toBe('pending-approval');
  });
});

describe('POST /api/auth/verify-contact-email', () => {
  /** A request whose contact email has a verification token to click. */
  async function makeVerifiableRequest(): Promise<string> {
    const dbUser = await User.findOne({ email: user.email });
    const rawToken = randomBytes(32).toString('hex');
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'pending-confirmation',
      contactVerifyTokenHash: hashToken(rawToken),
      contactVerifyTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    return rawToken;
  }

  async function verify(token: string, cookie?: string) {
    const req = request(app).post('/api/auth/verify-contact-email');
    if (cookie) req.set('Cookie', cookie);
    return req.send({ token });
  }

  it('marks a valid contact email verified and keeps the token hash', async () => {
    const token = await makeVerifiableRequest();
    const res = await verify(token);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/verified/i);
    expect(res.body.details).toEqual({
      accountEmail: user.email,
      contactEmail: 'reachme@example.com',
      status: 'pending-confirmation',
      nextStep: 'The account owner still needs to confirm the request from their email.',
    });
    const stored = await DeletionRequest.findOne({
      contactEmail: 'reachme@example.com',
    }).select('+contactVerifyTokenHash +contactVerifyTokenExpires');
    expect(stored!.contactEmailVerified).toBe(true);
    // The hash is kept so a repeat click can answer "already used";
    // only the expiry is cleared, and the verified flag blocks reuse.
    expect(stored!.contactVerifyTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored!.contactVerifyTokenExpires).toBeUndefined();
  });

  it('rejects reusing a token as already used', async () => {
    const token = await makeVerifiableRequest();
    expect((await verify(token)).status).toBe(200);
    const reuse = await verify(token);
    expect(reuse.status).toBe(400);
    expect(reuse.body.message).toMatch(/already been used/i);
  });

  it('rejects a bogus token', async () => {
    const res = await verify('deadbeef');
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/invalid verification link/i);
  });

  it('rejects an expired token', async () => {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'pending-confirmation',
      contactVerifyTokenHash: hashToken(RAW_TOKEN),
      contactVerifyTokenExpires: new Date(Date.now() - 1000),
    });
    const res = await verify(RAW_TOKEN);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/expired/i);
  });

  it('refuses a signed-in non-admin without consuming the token', async () => {
    const token = await makeVerifiableRequest();
    const cookie = await loginCookie(user.email, user.password);
    const refused = await verify(token, cookie);
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/sign out/i);
    // The 409 happened before any token lookup, so the same token
    // still verifies fine once the caller is a guest.
    const res = await verify(token);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/verified/i);
  });

  it('lets a signed-in admin verify', async () => {
    const token = await makeVerifiableRequest();
    const cookie = await adminCookie();
    const res = await verify(token, cookie);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/verified/i);
  });

  it('returns a null account email when the account is gone', async () => {
    const token = await makeVerifiableRequest();
    await User.deleteOne({ email: user.email });
    const res = await verify(token);
    expect(res.status).toBe(200);
    expect(res.body.details.accountEmail).toBeNull();
    expect(res.body.details.contactEmail).toBe('reachme@example.com');
  });
});

describe('POST /api/auth/confirm-deletion', () => {
  async function requestConfirmToken(): Promise<string> {
    await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: user.email,
        contactEmail: 'reachme@example.com',
        name: user.name,
        cannotAccessEmail: false,
      });
    return tokenFromUrl(mockedConfirmMail.mock.calls[0][1] as string);
  }

  it('confirms with a valid token and starts the 30-day clock', async () => {
    const token = await requestConfirmToken();
    const res = await request(app).post('/api/auth/confirm-deletion').send({ token });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/scheduled/i);
    const deleteAt = new Date(res.body.deleteAt as string).getTime();
    expect(deleteAt).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60 * 1000);
    expect(deleteAt).toBeLessThan(Date.now() + 31 * 24 * 60 * 60 * 1000);

    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' });
    expect(stored!.status).toBe('scheduled');
    expect(stored!.deleteAt?.getTime()).toBe(deleteAt);
  });

  it('rejects reusing a token', async () => {
    const token = await requestConfirmToken();
    await request(app).post('/api/auth/confirm-deletion').send({ token });
    const again = await request(app).post('/api/auth/confirm-deletion').send({ token });
    expect(again.status).toBe(400);
  });

  it('rejects a bogus token', async () => {
    const res = await request(app)
      .post('/api/auth/confirm-deletion')
      .send({ token: 'deadbeef' });
    expect(res.status).toBe(400);
  });

  it('rejects an expired token', async () => {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'pending-confirmation',
      confirmTokenHash: hashToken(RAW_TOKEN),
      confirmTokenExpires: new Date(Date.now() - 1000),
    });
    const res = await request(app)
      .post('/api/auth/confirm-deletion')
      .send({ token: RAW_TOKEN });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/expired/i);
    expect(res.body.details.retryable).toBe(true);
  });

  it('says a cancelled request was cancelled by sign-in, not "invalid"', async () => {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'cancelled',
      confirmTokenHash: hashToken(RAW_TOKEN),
      confirmTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const res = await request(app)
      .post('/api/auth/confirm-deletion')
      .send({ token: RAW_TOKEN });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/cancelled because the account owner signed in/i);
    expect(res.body.details.retryable).toBe(true);
  });
});

describe('POST /api/auth/approve-deletion', () => {
  // The owner's endpoints need the signed-in admin session:
  // log in as admin once per test; every owner call below
  // carries the cookie.
  let cookie: string;
  beforeEach(async () => {
    cookie = await adminCookie();
  });

  async function createPendingApproval(): Promise<string> {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      claimedRecipe: 'Deleter Soup',
      deleteRecipes: false,
      status: 'pending-approval',
      approveTokenHash: hashToken(RAW_TOKEN),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    return RAW_TOKEN;
  }

  it('approves with a valid token and sends the two emails', async () => {
    const token = await createPendingApproval();
    const res = await request(app).post('/api/auth/approve-deletion').set('Cookie', cookie).send({ token });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/approved/i);
    const deleteAt = new Date(res.body.deleteAt as string).getTime();
    expect(deleteAt).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60 * 1000);

    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' });
    expect(stored!.status).toBe('scheduled');
    expect(stored!.deleteAt?.getTime()).toBe(deleteAt);

    // The requester is emailed with NO sign-in link (they cannot sign in;
    // replying is how they change their mind). The call carries only the
    // address and the date — there is no URL argument at all.
    expect(mockedApprovedToRequester).toHaveBeenCalledTimes(1);
    expect(mockedApprovedToRequester.mock.calls[0][0]).toBe('reachme@example.com');
    expect(mockedApprovedToRequester.mock.calls[0]).toHaveLength(2);
    expect(mockedApprovedToRequester.mock.calls[0][1]).toBeInstanceOf(Date);
    // The account owner is emailed WITH a sign-in link, so they can sign
    // in and cancel the deletion.
    expect(mockedApprovedToOwner).toHaveBeenCalledTimes(1);
    expect(mockedApprovedToOwner.mock.calls[0][0]).toBe(user.email);
    expect(mockedApprovedToOwner.mock.calls[0][1]).toBeInstanceOf(Date);
    expect(mockedApprovedToOwner.mock.calls[0][2]).toContain('/login');
  });

  it('rejects reusing a token', async () => {
    const token = await createPendingApproval();
    await request(app).post('/api/auth/approve-deletion').set('Cookie', cookie).send({ token });
    const again = await request(app).post('/api/auth/approve-deletion').set('Cookie', cookie).send({ token });
    expect(again.status).toBe(400);
    // The two emails go out once, on the first (valid) approval only.
    expect(mockedApprovedToRequester).toHaveBeenCalledTimes(1);
    expect(mockedApprovedToOwner).toHaveBeenCalledTimes(1);
  });

  it('rejects a bogus token', async () => {
    const res = await request(app)
      .post('/api/auth/approve-deletion').set('Cookie', cookie)
      .send({ token: 'deadbeef' });
    expect(res.status).toBe(400);
    expect(mockedApprovedToRequester).not.toHaveBeenCalled();
    expect(mockedApprovedToOwner).not.toHaveBeenCalled();
  });

  it('says a cancelled request was cancelled by sign-in, not "invalid"', async () => {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      claimedRecipe: 'Deleter Soup',
      deleteRecipes: false,
      status: 'cancelled',
      approveTokenHash: hashToken(RAW_TOKEN),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const res = await request(app)
      .post('/api/auth/approve-deletion').set('Cookie', cookie)
      .send({ token: RAW_TOKEN });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/cancelled because the account owner signed in/i);
    expect(res.body.details.retryable).toBe(true);
    expect(mockedApprovedToRequester).not.toHaveBeenCalled();
    expect(mockedApprovedToOwner).not.toHaveBeenCalled();
  });

  it('says an already-approved request was already approved', async () => {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      claimedRecipe: 'Deleter Soup',
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      approveTokenHash: hashToken(RAW_TOKEN),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const res = await request(app)
      .post('/api/auth/approve-deletion').set('Cookie', cookie)
      .send({ token: RAW_TOKEN });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/already approved/i);
    expect(res.body.details.retryable).toBe(false);
    expect(mockedApprovedToRequester).not.toHaveBeenCalled();
    expect(mockedApprovedToOwner).not.toHaveBeenCalled();
  });

  it('says an expired approval link has expired', async () => {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      claimedRecipe: 'Deleter Soup',
      deleteRecipes: false,
      status: 'pending-approval',
      approveTokenHash: hashToken(RAW_TOKEN),
      approveTokenExpires: new Date(Date.now() - 1000),
    });
    const res = await request(app)
      .post('/api/auth/approve-deletion').set('Cookie', cookie)
      .send({ token: RAW_TOKEN });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/has expired/i);
    expect(res.body.details.retryable).toBe(true);
    expect(mockedApprovedToRequester).not.toHaveBeenCalled();
    expect(mockedApprovedToOwner).not.toHaveBeenCalled();
  });

  it('a bogus token is retryable', async () => {
    const res = await request(app)
      .post('/api/auth/approve-deletion').set('Cookie', cookie)
      .send({ token: 'deadbeef' });
    expect(res.status).toBe(400);
    expect(res.body.details.retryable).toBe(true);
  });

  it('still approves when the account-owner warning email fails', async () => {
    // Live case (Nov 28): the approval was saved, then the warning email
    // to a fake @example.com address was rejected and the owner saw a 500
    // for an approval that had already succeeded. The emails are
    // notifications: a failure is logged, never an error page.
    mockedApprovedToOwner.mockRejectedValueOnce(new Error('recipient rejected'));
    const token = await createPendingApproval();
    const res = await request(app).post('/api/auth/approve-deletion').set('Cookie', cookie).send({ token });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/approved/i);
    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' });
    expect(stored!.status).toBe('scheduled');
    expect(mockedApprovedToRequester).toHaveBeenCalledTimes(1);
  });

  it('still approves when the requester receipt email fails', async () => {
    mockedApprovedToRequester.mockRejectedValueOnce(new Error('recipient rejected'));
    const token = await createPendingApproval();
    const res = await request(app).post('/api/auth/approve-deletion').set('Cookie', cookie).send({ token });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/approved/i);
    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' });
    expect(stored!.status).toBe('scheduled');
    expect(mockedApprovedToOwner).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/auth/deletion-request-preview', () => {
  // The owner's endpoints need the signed-in admin session:
  // log in as admin once per test; every owner call below
  // carries the cookie.
  let cookie: string;
  beforeEach(async () => {
    cookie = await adminCookie();
  });

  async function createPendingApproval(): Promise<string> {
    const dbUser = await User.findOne({ email: user.email });
    await Recipe.create({
      title: 'Deleter Soup',
      ingredients: [{ name: 'water' }],
      instructions: ['boil'],
      prepTime: 5,
      cookTime: 10,
      servings: 1,
      imageUrl: 'https://example.com/images/deleter-soup.jpg',
      createdBy: dbUser!._id,
    });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      claimedRecipe: 'Deleter Soup',
      deleteRecipes: true,
      status: 'pending-approval',
      approveTokenHash: hashToken(RAW_TOKEN),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    return RAW_TOKEN;
  }

  it('returns the account details and the claim, and decides nothing', async () => {
    const token = await createPendingApproval();
    const res = await request(app)
      .post('/api/auth/deletion-request-preview').set('Cookie', cookie)
      .send({ token });
    expect(res.status).toBe(200);
    expect(res.body.request.accountEmail).toBe(user.email);
    expect(res.body.request.accountName).toBe(user.name);
    expect(res.body.request.recipeCount).toBe(1);
    expect(res.body.request.recipeTitles).toEqual(['Deleter Soup']);
    expect(res.body.request.claimedName).toBe(user.name);
    expect(res.body.request.claimedRecipe).toBe('Deleter Soup');
    expect(res.body.request.contactEmail).toBe('reachme@example.com');
    expect(res.body.request.deleteRecipes).toBe(true);
    // First request from this contact: both counts are zero, and the
    // page shows the line anyway.
    expect(res.body.request.priorFlags).toBe(0);
    expect(res.body.request.priorRequests).toBe(0);
    // Preview only: the request is still pending, nothing was emailed.
    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' });
    expect(stored!.status).toBe('pending-approval');
    expect(mockedApprovedToRequester).not.toHaveBeenCalled();
    expect(mockedApprovedToOwner).not.toHaveBeenCalled();
    expect(mockedDeclinedMail).not.toHaveBeenCalled();
  });

  it('rejects a bogus token', async () => {
    const res = await request(app)
      .post('/api/auth/deletion-request-preview').set('Cookie', cookie)
      .send({ token: 'deadbeef' });
    expect(res.status).toBe(400);
    expect(res.body.details.retryable).toBe(true);
  });

  it('says an already-approved request was already approved', async () => {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      approveTokenHash: hashToken(RAW_TOKEN),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const res = await request(app)
      .post('/api/auth/deletion-request-preview').set('Cookie', cookie)
      .send({ token: RAW_TOKEN });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/already approved/i);
    expect(res.body.details.retryable).toBe(false);
  });

  it('preview counts earlier requests from the same contact', async () => {
    const dbUser = await User.findOne({ email: user.email });
    // An earlier request from the same contact (any status counts).
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'cancelled',
    });
    const token = await createPendingApproval();
    const res = await request(app)
      .post('/api/auth/deletion-request-preview').set('Cookie', cookie)
      .send({ token });
    expect(res.status).toBe(200);
    expect(res.body.request.priorRequests).toBe(1);
    expect(res.body.request.priorFlags).toBe(0);
  });

  it('says a declined request was declined', async () => {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'rejected',
      approveTokenHash: hashToken(RAW_TOKEN),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const res = await request(app)
      .post('/api/auth/deletion-request-preview').set('Cookie', cookie)
      .send({ token: RAW_TOKEN });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/declined/i);
    expect(res.body.details.retryable).toBe(true);
  });
});

describe('POST /api/auth/reject-deletion', () => {
  // The owner's endpoints need the signed-in admin session:
  // log in as admin once per test; every owner call below
  // carries the cookie.
  let cookie: string;
  beforeEach(async () => {
    cookie = await adminCookie();
  });

  async function createPendingApproval(): Promise<string> {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      claimedRecipe: 'Deleter Soup',
      deleteRecipes: false,
      status: 'pending-approval',
      approveTokenHash: hashToken(RAW_TOKEN),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    return RAW_TOKEN;
  }

  it('declines with a valid token and emails the requester', async () => {
    const token = await createPendingApproval();
    const res = await request(app).post('/api/auth/reject-deletion').set('Cookie', cookie).send({ token });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/declined/i);
    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' });
    expect(stored!.status).toBe('rejected');
    expect(stored!.deleteAt).toBeUndefined();
    expect(mockedDeclinedMail).toHaveBeenCalledTimes(1);
    expect(mockedDeclinedMail.mock.calls[0][0]).toBe('reachme@example.com');
    expect(mockedApprovedToRequester).not.toHaveBeenCalled();
    expect(mockedApprovedToOwner).not.toHaveBeenCalled();
    // The account itself is untouched.
    expect(await User.findOne({ email: user.email })).not.toBeNull();
  });

  it('still declines when the decline email fails', async () => {
    mockedDeclinedMail.mockRejectedValueOnce(new Error('recipient rejected'));
    const token = await createPendingApproval();
    const res = await request(app).post('/api/auth/reject-deletion').set('Cookie', cookie).send({ token });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/declined/i);
    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' });
    expect(stored!.status).toBe('rejected');
  });

  it('rejects a bogus token', async () => {
    const res = await request(app)
      .post('/api/auth/reject-deletion').set('Cookie', cookie)
      .send({ token: 'deadbeef' });
    expect(res.status).toBe(400);
    expect(mockedDeclinedMail).not.toHaveBeenCalled();
  });

  it('rejects reusing a token', async () => {
    const token = await createPendingApproval();
    await request(app).post('/api/auth/reject-deletion').set('Cookie', cookie).send({ token });
    const again = await request(app).post('/api/auth/reject-deletion').set('Cookie', cookie).send({ token });
    expect(again.status).toBe(400);
    // The token is spent on decline (like approve), so a reuse finds
    // nothing — the decline email still went out exactly once.
    expect(again.body.message).toMatch(/invalid or expired/i);
    expect(mockedDeclinedMail).toHaveBeenCalledTimes(1);
  });

  it('approve after a decline finds the spent token invalid', async () => {
    const token = await createPendingApproval();
    await request(app).post('/api/auth/reject-deletion').set('Cookie', cookie).send({ token });
    const res = await request(app).post('/api/auth/approve-deletion').set('Cookie', cookie).send({ token });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/invalid or expired/i);
    expect(res.body.details.retryable).toBe(true);
  });
});

describe('POST /api/auth/flag-deletion', () => {
  // The owner's endpoints need the signed-in admin session:
  // log in as admin once per test; every owner call below
  // carries the cookie.
  let cookie: string;
  beforeEach(async () => {
    cookie = await adminCookie();
  });

  const abuser = { name: 'Abuser', email: 'abuser@example.com', password: 'longpass123' };

  /** A pending-approval request against the fixture user, from contactEmail. */
  async function createPendingApproval(
    contactEmail: string,
    verified = false
  ): Promise<string> {
    const dbUser = await User.findOne({ email: user.email });
    const rawToken = randomBytes(32).toString('hex');
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail,
      claimedName: user.name,
      claimedRecipe: 'Deleter Soup',
      deleteRecipes: false,
      status: 'pending-approval',
      approveTokenHash: hashToken(rawToken),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      contactEmailVerified: verified,
    });
    return rawToken;
  }

  async function flag(token: string) {
    return request(app).post('/api/auth/flag-deletion').set('Cookie', cookie).send({ token });
  }

  it('flags with a valid token: request closed, account untouched, no email', async () => {
    await User.create(abuser);
    const token = await createPendingApproval(abuser.email, true);
    const res = await flag(token);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/flagged as abuse/i);
    expect(res.body.suspended).toBe(false);
    const stored = await DeletionRequest.findOne({ contactEmail: abuser.email });
    expect(stored!.status).toBe('flagged');
    expect(stored!.approveTokenHash).toBeUndefined();
    // The account itself is untouched, and nobody was emailed.
    expect(await User.findOne({ email: user.email })).not.toBeNull();
    expect(mockedApprovedToRequester).not.toHaveBeenCalled();
    expect(mockedApprovedToOwner).not.toHaveBeenCalled();
    expect(mockedDeclinedMail).not.toHaveBeenCalled();
  });

  it('refuses to flag an unverified contact: request stays live', async () => {
    await User.create(abuser);
    const token = await createPendingApproval(abuser.email);
    const res = await flag(token);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/hasn't been verified/i);
    expect(res.body.message).toMatch(/Disapprove/i);
    // The request is untouched — still awaiting review, tokens intact —
    // so the admin can Disapprove it instead.
    const stored = await DeletionRequest.findOne({ contactEmail: abuser.email }).select(
      '+approveTokenHash +approveTokenExpires'
    );
    expect(stored!.status).toBe('pending-approval');
    expect(stored!.approveTokenHash).toBeDefined();
    expect(await countAbuseFlags(abuser.email)).toBe(0);
    // No suspension, sign-in works.
    const after = await User.findOne({ email: abuser.email }).select('+suspendedUntil');
    expect(after!.suspendedUntil).toBeUndefined();
    expect(after!.tokenVersion).toBe(0);
  });

  it('does not count a flag when the contact email is the victim’s own', async () => {
    const token = await createPendingApproval(user.email, true);
    const res = await flag(token);
    expect(res.status).toBe(200);
    // The request is still killed, but it earns no strike — otherwise an
    // attacker could get a victim suspended by using the victim's own
    // address as the contact.
    const stored = await DeletionRequest.findOne({ contactEmail: user.email });
    expect(stored!.status).toBe('flagged');
    expect(await countAbuseFlags(user.email)).toBe(0);
  });

  it('suspends the requester at 3 flags and blocks their sign-in', async () => {
    await User.create(abuser);
    for (let i = 0; i < 2; i += 1) {
      const res = await flag(await createPendingApproval(abuser.email, true));
      expect(res.status).toBe(200);
      expect(res.body.suspended).toBe(false);
    }
    // Two flags: still fine.
    const before = await User.findOne({ email: abuser.email }).select('+suspendedUntil');
    expect(before!.suspendedUntil).toBeUndefined();
    expect(before!.tokenVersion).toBe(0);

    const third = await flag(await createPendingApproval(abuser.email, true));
    expect(third.status).toBe(200);
    expect(third.body.suspended).toBe(true);
    const after = await User.findOne({ email: abuser.email }).select('+suspendedUntil');
    expect(after!.suspendedUntil!.getTime()).toBeGreaterThan(Date.now());
    expect(after!.suspendedUntil!.getTime()).toBeLessThanOrEqual(
      Date.now() + 30 * 24 * 60 * 60 * 1000 + 60 * 1000
    );
    // Sessions killed at the same time.
    expect(after!.tokenVersion).toBe(1);

    // The flag shows on the account at sign-in, with how to dispute it.
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: abuser.email, password: abuser.password });
    expect(login.status).toBe(401);
    expect(login.body.message).toMatch(/suspended until/i);
    expect(login.body.message).toMatch(/flagged for abuse/i);
    expect(login.body.message).toMatch(/owner@example.com/);
  });

  it('lets a suspended-then-expired account sign in again', async () => {
    await User.create({
      ...abuser,
      suspendedUntil: new Date(Date.now() - 1000),
    });
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: abuser.email, password: abuser.password });
    expect(login.status).toBe(200);
  });

  it('blocks new requests from an unregistered contact email at 3 flags', async () => {
    const stranger = 'stranger@example.com';
    for (let i = 0; i < 3; i += 1) {
      expect((await flag(await createPendingApproval(stranger, true))).status).toBe(200);
    }
    expect(await countAbuseFlags(stranger)).toBe(3);
    const before = await DeletionRequest.countDocuments();
    const res = await request(app)
      .post('/api/auth/request-deletion')
      .send({
        email: user.email,
        contactEmail: stranger,
        name: user.name,
        cannotAccessEmail: true,
      });
    // Same generic answer as always — the block is never revealed.
    expect(res.status).toBe(200);
    expect(await DeletionRequest.countDocuments()).toBe(before);
    expect(mockedReviewMail).not.toHaveBeenCalled();
  });

  it('preview shows prior flags and a flagged request says so', async () => {
    await User.create(abuser);
    await flag(await createPendingApproval(abuser.email, true));
    const token = await createPendingApproval(abuser.email, true);
    const preview = await request(app)
      .post('/api/auth/deletion-request-preview').set('Cookie', cookie)
      .send({ token });
    expect(preview.status).toBe(200);
    expect(preview.body.request.priorFlags).toBe(1);

    // A flagged request's token is spent, so the flagged message is
    // reached via a request that still carries its token (same pattern as
    // the declined/scheduled preview tests).
    const dbUser = await User.findOne({ email: user.email });
    const flaggedToken = randomBytes(32).toString('hex');
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: abuser.email,
      claimedName: user.name,
      deleteRecipes: false,
      status: 'flagged',
      approveTokenHash: hashToken(flaggedToken),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const again = await request(app)
      .post('/api/auth/deletion-request-preview').set('Cookie', cookie)
      .send({ token: flaggedToken });
    expect(again.status).toBe(400);
    expect(again.body.message).toMatch(/flagged as abuse/i);
    expect(again.body.details.retryable).toBe(true);
  });

  it('rejects a bogus token and a reused token', async () => {
    const bogus = await flag('deadbeef');
    expect(bogus.status).toBe(400);
    await User.create(abuser);
    const token = await createPendingApproval(abuser.email, true);
    expect((await flag(token)).status).toBe(200);
    const reuse = await flag(token);
    expect(reuse.status).toBe(400);
    expect(reuse.body.message).toMatch(/invalid or expired/i);
  });
});

describe('owner endpoints require an admin session', () => {
  async function createPendingApproval(): Promise<string> {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      claimedRecipe: 'Deleter Soup',
      deleteRecipes: false,
      status: 'pending-approval',
      approveTokenHash: hashToken(RAW_TOKEN),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    return RAW_TOKEN;
  }

  const ownerEndpoints = [
    '/api/auth/deletion-request-preview',
    '/api/auth/approve-deletion',
    '/api/auth/reject-deletion',
    '/api/auth/flag-deletion',
  ] as const;

  it.each(ownerEndpoints)('POST %s without a session returns 401', async (path) => {
    const token = await createPendingApproval();
    const res = await request(app).post(path).send({ token });
    expect(res.status).toBe(401);
  });

  it.each(ownerEndpoints)(
    'POST %s as a signed-in non-admin returns 403',
    async (path) => {
      // Log in as the regular fixture user first, then create the
      // request — signing in cancels live requests, so the login must
      // come first. The 403 fires in middleware, before the handler
      // ever looks the token up.
      const regularCookie = await loginCookie(user.email, user.password);
      const token = await createPendingApproval();
      const res = await request(app)
        .post(path)
        .set('Cookie', regularCookie)
        .send({ token });
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/insufficient role/i);
    }
  );
});

describe('POST /api/auth/report-deletion', () => {
  // The owner's endpoints need the signed-in admin session:
  // log in as admin once per test; every owner call below
  // carries the cookie.
  let cookie: string;
  beforeEach(async () => {
    cookie = await adminCookie();
  });

  const abuser = { name: 'Abuser', email: 'abuser@example.com', password: 'longpass123' };

  /**
   * A pending-approval request against the fixture user, from contactEmail,
   * with both an approve token and a separate report token (distinct raw
   * values, like the controller generates).
   */
  async function createPendingApprovalWithReport(
    contactEmail: string,
    verified = false
  ): Promise<{ approveToken: string; reportToken: string }> {
    const dbUser = await User.findOne({ email: user.email });
    const approveToken = randomBytes(32).toString('hex');
    const reportToken = randomBytes(32).toString('hex');
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail,
      claimedName: user.name,
      claimedRecipe: 'Deleter Soup',
      deleteRecipes: false,
      status: 'pending-approval',
      approveTokenHash: hashToken(approveToken),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      reportTokenHash: hashToken(reportToken),
      reportTokenExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      contactEmailVerified: verified,
    });
    return { approveToken, reportToken };
  }

  /** A pending-approval request with only an approve token (flag helper). */
  async function createPendingApproval(
    contactEmail: string,
    verified = false
  ): Promise<string> {
    const dbUser = await User.findOne({ email: user.email });
    const rawToken = randomBytes(32).toString('hex');
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail,
      claimedName: user.name,
      claimedRecipe: 'Deleter Soup',
      deleteRecipes: false,
      status: 'pending-approval',
      approveTokenHash: hashToken(rawToken),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      contactEmailVerified: verified,
    });
    return rawToken;
  }

  async function report(token: string) {
    return request(app).post('/api/auth/report-deletion').send({ token });
  }

  it('reports with a valid token: request flagged, both tokens spent, no email', async () => {
    await User.create(abuser);
    const { approveToken, reportToken } =
      await createPendingApprovalWithReport(abuser.email, true);
    const res = await report(reportToken);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/cancelled and reported/i);
    expect(res.body.suspended).toBe(false);
    const stored = await DeletionRequest.findOne({
      contactEmail: abuser.email,
    }).select(
      '+approveTokenHash +approveTokenExpires +reportTokenHash +reportTokenExpiresAt'
    );
    expect(stored!.status).toBe('flagged');
    expect(stored!.approveTokenHash).toBeUndefined();
    expect(stored!.approveTokenExpires).toBeUndefined();
    expect(stored!.reportTokenHash).toBeUndefined();
    expect(stored!.reportTokenExpiresAt).toBeUndefined();
    // The account itself is untouched, and nobody was emailed.
    expect(await User.findOne({ email: user.email })).not.toBeNull();
    expect(mockedApprovedToRequester).not.toHaveBeenCalled();
    expect(mockedApprovedToOwner).not.toHaveBeenCalled();
    expect(mockedDeclinedMail).not.toHaveBeenCalled();
    expect(mockedReviewMail).not.toHaveBeenCalled();
    // The approve token died with the request: the owner cannot approve it
    // now, and the spent token reads as invalid (same as after a decline).
    const approve = await request(app)
      .post('/api/auth/approve-deletion').set('Cookie', cookie)
      .send({ token: approveToken });
    expect(approve.status).toBe(400);
    expect(approve.body.message).toMatch(/invalid or expired/i);
  });

  it('suspends the requester at 3 flags, like an owner flag', async () => {
    await User.create(abuser);
    // Two owner flags first (same strike counting as a victim report).
    for (let i = 0; i < 2; i += 1) {
      const flag = await request(app)
        .post('/api/auth/flag-deletion').set('Cookie', cookie)
        .send({ token: await createPendingApproval(abuser.email, true) });
      expect(flag.status).toBe(200);
      expect(flag.body.suspended).toBe(false);
    }
    const { reportToken } = await createPendingApprovalWithReport(abuser.email, true);
    const third = await report(reportToken);
    expect(third.status).toBe(200);
    expect(third.body.suspended).toBe(true);
    const after = await User.findOne({ email: abuser.email }).select('+suspendedUntil');
    expect(after!.suspendedUntil!.getTime()).toBeGreaterThan(Date.now());
    expect(after!.tokenVersion).toBe(1);

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: abuser.email, password: abuser.password });
    expect(login.status).toBe(401);
    expect(login.body.message).toMatch(/suspended until/i);
  });

  it('declines instead of flagging when the contact is unverified — no strike even at 3 reports', async () => {
    await User.create(abuser);
    for (let i = 0; i < 3; i += 1) {
      const { reportToken } = await createPendingApprovalWithReport(abuser.email);
      const res = await report(reportToken);
      expect(res.status).toBe(200);
      expect(res.body.message).toMatch(/declined instead of flagged as abuse/i);
      expect(res.body.suspended).toBe(false);
      const stored = await DeletionRequest.findOne({ contactEmail: abuser.email });
      expect(stored!.status).toBe('rejected');
    }
    // Three reports, none verified: no strike, no suspension, sign-in works.
    expect(await countAbuseFlags(abuser.email)).toBe(0);
    const after = await User.findOne({ email: abuser.email }).select('+suspendedUntil');
    expect(after!.suspendedUntil).toBeUndefined();
    expect(after!.tokenVersion).toBe(0);
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: abuser.email, password: abuser.password });
    expect(login.status).toBe(200);
    // The account itself is untouched.
    expect(await User.findOne({ email: user.email })).not.toBeNull();
  });

  it('rejects a bogus token and a reused token', async () => {
    const bogus = await report('deadbeef');
    expect(bogus.status).toBe(400);
    expect(bogus.body.message).toMatch(/Invalid or expired report link/i);
    await User.create(abuser);
    const { reportToken } = await createPendingApprovalWithReport(abuser.email, true);
    expect((await report(reportToken)).status).toBe(200);
    const reuse = await report(reportToken);
    expect(reuse.status).toBe(400);
    expect(reuse.body.message).toMatch(/invalid or expired/i);
  });

  it('rejects an expired report token', async () => {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'pending-approval',
      reportTokenHash: hashToken(RAW_TOKEN),
      reportTokenExpiresAt: new Date(Date.now() - 1000),
    });
    const res = await report(RAW_TOKEN);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/report link has expired/i);
    expect(res.body.details.retryable).toBe(true);
  });

  it('an approve token is not a report token', async () => {
    const { approveToken } = await createPendingApprovalWithReport('reachme@example.com');
    const res = await report(approveToken);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Invalid or expired report link/i);
  });

  it('says a cancelled request was cancelled by sign-in', async () => {
    const dbUser = await User.findOne({ email: user.email });
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'cancelled',
      reportTokenHash: hashToken(RAW_TOKEN),
      reportTokenExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const res = await report(RAW_TOKEN);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/cancelled because the account owner signed in/i);
    expect(res.body.details.retryable).toBe(true);
  });
});

describe('POST /api/auth/deletion-report-preview', () => {
  it('returns the account details and the requester history, and decides nothing', async () => {
    const dbUser = await User.findOne({ email: user.email });
    const reportToken = randomBytes(32).toString('hex');
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      claimedRecipe: 'Deleter Soup',
      deleteRecipes: false,
      status: 'pending-approval',
      reportTokenHash: hashToken(reportToken),
      reportTokenExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const res = await request(app)
      .post('/api/auth/deletion-report-preview')
      .send({ token: reportToken });
    expect(res.status).toBe(200);
    expect(res.body.request.accountEmail).toBe(user.email);
    expect(res.body.request.accountName).toBe(user.name);
    expect(res.body.request.contactEmail).toBe('reachme@example.com');
    expect(res.body.request.priorFlags).toBe(0);
    expect(res.body.request.priorRequests).toBe(0);
    // Preview only: the request is still pending, nothing was emailed.
    const stored = await DeletionRequest.findOne({ contactEmail: 'reachme@example.com' });
    expect(stored!.status).toBe('pending-approval');
    expect(mockedApprovedToRequester).not.toHaveBeenCalled();
    expect(mockedApprovedToOwner).not.toHaveBeenCalled();
    expect(mockedDeclinedMail).not.toHaveBeenCalled();
  });

  it('rejects a bogus token', async () => {
    const res = await request(app)
      .post('/api/auth/deletion-report-preview')
      .send({ token: 'deadbeef' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Invalid or expired report link/i);
    expect(res.body.details.retryable).toBe(true);
  });

  it('an approve token is not a report-preview token', async () => {
    const dbUser = await User.findOne({ email: user.email });
    const approveToken = randomBytes(32).toString('hex');
    await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'pending-approval',
      approveTokenHash: hashToken(approveToken),
      approveTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const res = await request(app)
      .post('/api/auth/deletion-report-preview')
      .send({ token: approveToken });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Invalid or expired report link/i);
  });
});

describe('sign-in cancels pending deletions', () => {
  it('a successful login cancels scheduled and unconfirmed requests', async () => {
    const dbUser = await User.findOne({ email: user.email });
    const scheduled = await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'reachme@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const unconfirmed = await DeletionRequest.create({
      user: dbUser!._id,
      contactEmail: 'other@example.com',
      claimedName: user.name,
      deleteRecipes: false,
      status: 'pending-confirmation',
      confirmTokenHash: hashToken(RAW_TOKEN),
      confirmTokenExpires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: user.password });
    expect(res.status).toBe(200);

    expect((await DeletionRequest.findById(scheduled._id))!.status).toBe('cancelled');
    expect((await DeletionRequest.findById(unconfirmed._id))!.status).toBe('cancelled');
    // And the user is still there, with the sign-in recorded.
    const after = await User.findById(dbUser!._id);
    expect(after).not.toBeNull();
    expect(after!.lastSignInAt).toBeInstanceOf(Date);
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
      contactEmail: 'reachme@example.com',
      claimedName: 'Sweep',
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
    expect(result).toEqual({ checked: 2, deleted: 2 });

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
    expect(await processPendingDeletions()).toEqual({ checked: 0, deleted: 0 });
  });

  it('does not delete a scheduled request cancelled by sign-in before the sweep', async () => {
    const past = new Date(Date.now() - 1000);
    const { userId } = await seedUser('cancelme@example.com', false, past);
    // The owner signs in before the sweep runs: the scheduled deletion
    // is cancelled, so the sweep must leave the account alone.
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'cancelme@example.com', password: 'longpass123' });
    expect(login.status).toBe(200);
    expect(await processPendingDeletions()).toEqual({ checked: 0, deleted: 0 });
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
    // The owner signs in after the claim: too late — the claim is the
    // point of no return, so the request is NOT cancelled.
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'claimed@example.com', password: 'longpass123' });
    expect(login.status).toBe(200);
    expect((await DeletionRequest.findOne({ user: userId }))!.status).toBe(
      'deleting'
    );
    // A fresh claim is still being worked on, so this sweep leaves it.
    expect(await processPendingDeletions()).toEqual({ checked: 0, deleted: 0 });
    expect(await User.findById(userId)).not.toBeNull();
    // Once the claim goes stale, the next sweep reclaims and finishes it.
    await DeletionRequest.updateOne(
      { user: userId },
      { $set: { claimedAt: new Date(Date.now() - 11 * 60 * 1000) } }
    );
    expect(await processPendingDeletions()).toEqual({ checked: 1, deleted: 1 });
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
    expect(await processPendingDeletions()).toEqual({ checked: 1, deleted: 1 });
    expect(await User.findById(userId)).toBeNull();
    const done = await DeletionRequest.findOne({ user: userId });
    expect(done!.status).toBe('completed');
    // The reclaim refreshed claimedAt — the sweep did not just process
    // the old claim as-is.
    expect(done!.claimedAt!.getTime()).toBeGreaterThan(Date.now() - 60 * 1000);
  });
});
