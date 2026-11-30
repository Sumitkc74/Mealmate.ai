import { createHash } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { DeletionRequest } from '../models/DeletionRequest';
import {
  isMailConfigured,
  sendDeletionReviewEmail,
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
  frontendBaseUrl: jest.fn(() => 'http://localhost:3000'),
  ownerInbox: jest.fn(() => 'owner@example.com'),
}));

const mockedIsMailConfigured = isMailConfigured as jest.Mock;
const mockedReviewMail = sendDeletionReviewEmail as jest.Mock;

const app = createApp();

const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };
const victim = { name: 'Victim', email: 'victim@example.com', password: 'victimpass123' };
const victim2 = { name: 'Victim Two', email: 'victim2@example.com', password: 'victim2pass123' };

const DAY_MS = 24 * 60 * 60 * 1000;
const OLD_TOKEN = 'old-review-token-value';

beforeAll(async () => {
  await connectInMemoryDB();
  await DeletionRequest.syncIndexes();
});

beforeEach(async () => {
  await User.create(admin);
  await User.create(regular);
  await User.create(victim);
  await User.create(victim2);
  mockedIsMailConfigured.mockReset();
  mockedReviewMail.mockReset();
  mockedIsMailConfigured.mockReturnValue(true);
});

afterEach(async () => {
  await clearDB();
});

afterAll(async () => {
  await disconnectInMemoryDB();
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

/** One request, with createdAt passed at create time (updateOne cannot backdate it). */
async function makeRequest(overrides: Record<string, unknown> = {}) {
  return DeletionRequest.create({
    user: await userId(victim.email),
    contactEmail: 'requester@example.com',
    claimedName: 'Victim',
    deleteRecipes: false,
    status: 'pending-approval',
    ...overrides,
  });
}

describe('GET /api/admin/deletion-requests', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/admin/deletion-requests');
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .get('/api/admin/deletion-requests')
      .set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('returns all requests, newest first, with account emails and flag counts', async () => {
    // Two flagged requests from the same contact: the live flag count is 2.
    // Flags only count once the contact email is verified.
    await makeRequest({
      status: 'flagged',
      contactEmail: 'ghost@example.com',
      contactEmailVerified: true,
      createdAt: new Date(Date.now() - 3 * DAY_MS),
    });
    await makeRequest({
      status: 'flagged',
      contactEmail: 'ghost@example.com',
      contactEmailVerified: true,
      createdAt: new Date(Date.now() - 2 * DAY_MS),
    });
    await makeRequest({
      status: 'scheduled',
      deleteAt: new Date(Date.now() + 30 * DAY_MS),
      createdAt: new Date(Date.now() - DAY_MS),
    });
    const cookie = await adminCookie();
    const res = await request(app)
      .get('/api/admin/deletion-requests')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.requests).toHaveLength(3);
    // Newest first: the scheduled one, then the two flagged ones.
    expect(res.body.requests[0]).toMatchObject({
      accountEmail: victim.email,
      accountDeleted: false,
      status: 'scheduled',
      flagCount: 0,
    });
    expect(res.body.requests[0].deleteAt).toBeTruthy();
    expect(res.body.requests[1]).toMatchObject({
      contactEmail: 'ghost@example.com',
      status: 'flagged',
      flagCount: 2,
    });
    expect(res.body.requests[2].deleteAt).toBeNull();
  });

  it('filters by status and rejects an unknown status with 400', async () => {
    await makeRequest({ status: 'pending-approval' });
    await makeRequest({ status: 'scheduled' });
    const cookie = await adminCookie();
    const filtered = await request(app)
      .get('/api/admin/deletion-requests?status=scheduled')
      .set('Cookie', cookie);
    expect(filtered.status).toBe(200);
    expect(filtered.body.requests).toHaveLength(1);
    expect(filtered.body.requests[0].status).toBe('scheduled');
    const bad = await request(app)
      .get('/api/admin/deletion-requests?status=bogus')
      .set('Cookie', cookie);
    expect(bad.status).toBe(400);
  });

  it('marks the account as deleted when the user is gone', async () => {
    await makeRequest({ user: await userId(victim2.email) });
    await User.deleteOne({ email: victim2.email });
    const cookie = await adminCookie();
    const res = await request(app)
      .get('/api/admin/deletion-requests')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.requests).toHaveLength(1);
    expect(res.body.requests[0]).toMatchObject({
      accountEmail: null,
      accountDeleted: true,
    });
  });
});

describe('POST /api/admin/resend-review', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const req = await makeRequest();
    const res = await request(app)
      .post('/api/admin/resend-review')
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const req = await makeRequest();
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .post('/api/admin/resend-review')
      .set('Cookie', cookie)
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(403);
  });

  it('rejects an unknown id with 404 and a malformed id with 400', async () => {
    const cookie = await adminCookie();
    const unknown = await request(app)
      .post('/api/admin/resend-review')
      .set('Cookie', cookie)
      .send({ requestId: '000000000000000000000000' });
    expect(unknown.status).toBe(404);
    const malformed = await request(app)
      .post('/api/admin/resend-review')
      .set('Cookie', cookie)
      .send({ requestId: 'not-an-id' });
    expect(malformed.status).toBe(400);
  });

  it('rejects a request that is not awaiting review with 400', async () => {
    const req = await makeRequest({ status: 'scheduled' });
    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/resend-review')
      .set('Cookie', cookie)
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(400);
    expect(mockedReviewMail).not.toHaveBeenCalled();
  });

  it('returns 503 when mail is not configured', async () => {
    mockedIsMailConfigured.mockReturnValue(false);
    const req = await makeRequest();
    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/resend-review')
      .set('Cookie', cookie)
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(503);
    expect(mockedReviewMail).not.toHaveBeenCalled();
  });

  it('re-sends the review email with a fresh token and invalidates the old link', async () => {
    const req = await makeRequest({
      approveTokenHash: createHash('sha256').update(OLD_TOKEN).digest('hex'),
      approveTokenExpires: new Date(Date.now() + 30 * DAY_MS),
    });
    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/resend-review')
      .set('Cookie', cookie)
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(200);
    expect(res.body.request).toMatchObject({
      id: String(req._id),
      status: 'pending-approval',
    });
    expect(mockedReviewMail).toHaveBeenCalledTimes(1);
    const [to, , approveUrl] = mockedReviewMail.mock.calls[0];
    expect(to).toBe('owner@example.com');
    expect(approveUrl).toContain('/approve-deletion?token=');
    expect(approveUrl).not.toContain(OLD_TOKEN);
    // The stored hash changed and the expiry is ~30 days out (live setting).
    const stored = await DeletionRequest.findById(req._id).select(
      '+approveTokenHash +approveTokenExpires'
    );
    expect(stored?.approveTokenHash).not.toBe(
      createHash('sha256').update(OLD_TOKEN).digest('hex')
    );
    expect(stored?.approveTokenExpires?.getTime()).toBeGreaterThan(
      Date.now() + 29 * DAY_MS
    );
    // The old link no longer resolves: the preview rejects it.
    const preview = await request(app)
      .post('/api/auth/deletion-request-preview')
      .set('Cookie', cookie)
      .send({ token: OLD_TOKEN });
    expect(preview.status).toBe(400);
  });
});

describe('POST /api/admin/cancel-deletion', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const req = await makeRequest({ status: 'scheduled' });
    const res = await request(app)
      .post('/api/admin/cancel-deletion')
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const req = await makeRequest({ status: 'scheduled' });
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .post('/api/admin/cancel-deletion')
      .set('Cookie', cookie)
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(403);
  });

  it('rejects an unknown id with 404 and a malformed id with 400', async () => {
    const cookie = await adminCookie();
    const unknown = await request(app)
      .post('/api/admin/cancel-deletion')
      .set('Cookie', cookie)
      .send({ requestId: '000000000000000000000000' });
    expect(unknown.status).toBe(404);
    const malformed = await request(app)
      .post('/api/admin/cancel-deletion')
      .set('Cookie', cookie)
      .send({ requestId: 'not-an-id' });
    expect(malformed.status).toBe(400);
  });

  it('rejects a request that is not scheduled with 400', async () => {
    const req = await makeRequest({ status: 'pending-approval' });
    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/cancel-deletion')
      .set('Cookie', cookie)
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(400);
    expect((await DeletionRequest.findById(req._id))!.status).toBe('pending-approval');
  });

  it('cancels a scheduled deletion', async () => {
    const req = await makeRequest({
      status: 'scheduled',
      deleteAt: new Date(Date.now() + 30 * DAY_MS),
    });
    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/cancel-deletion')
      .set('Cookie', cookie)
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(200);
    expect(res.body.request).toMatchObject({
      id: String(req._id),
      status: 'cancelled',
    });
    expect((await DeletionRequest.findById(req._id))!.status).toBe('cancelled');
  });
});
