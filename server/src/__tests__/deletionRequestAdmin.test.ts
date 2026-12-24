import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { DeletionRequest } from '../models/DeletionRequest';

const app = createApp();

const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };
const victim = { name: 'Victim', email: 'victim@example.com', password: 'victimpass123' };
const victim2 = { name: 'Victim Two', email: 'victim2@example.com', password: 'victim2pass123' };

const DAY_MS = 24 * 60 * 60 * 1000;

beforeAll(async () => {
  await connectInMemoryDB();
  await DeletionRequest.syncIndexes();
});

beforeEach(async () => {
  await User.create(admin);
  await User.create(regular);
  await User.create(victim);
  await User.create(victim2);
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
    deleteRecipes: false,
    status: 'scheduled',
    deleteAt: new Date(Date.now() + 30 * DAY_MS),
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

  it('returns all requests, newest first, with account emails and the recipe choice', async () => {
    await makeRequest({
      status: 'cancelled',
      deleteRecipes: true,
      createdAt: new Date(Date.now() - 3 * DAY_MS),
    });
    await makeRequest({
      status: 'scheduled',
      deleteRecipes: false,
      heldForReview: true,
      createdAt: new Date(Date.now() - DAY_MS),
    });
    const cookie = await adminCookie();
    const res = await request(app)
      .get('/api/admin/deletion-requests')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.requests).toHaveLength(2);
    // Newest first: the scheduled one, then the cancelled one.
    expect(res.body.requests[0]).toMatchObject({
      accountEmail: victim.email,
      accountDeleted: false,
      status: 'scheduled',
      deleteRecipes: false,
      heldForReview: true,
    });
    expect(res.body.requests[0].deleteAt).toBeTruthy();
    expect(res.body.requests[1]).toMatchObject({
      status: 'cancelled',
      deleteRecipes: true,
      heldForReview: false,
    });
    // No request-flow fields leak into the list anymore.
    expect(res.body.requests[0]).not.toHaveProperty('contactEmail');
    expect(res.body.requests[0]).not.toHaveProperty('flagCount');
    expect(res.body.requests[0]).not.toHaveProperty('requesterEmail');
  });

  it('filters by status and rejects an unknown status with 400', async () => {
    await makeRequest({ status: 'cancelled' });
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
    // A removed public-flow status is not a valid filter anymore.
    const legacy = await request(app)
      .get('/api/admin/deletion-requests?status=pending-approval')
      .set('Cookie', cookie);
    expect(legacy.status).toBe(400);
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
    const req = await makeRequest({ status: 'cancelled' });
    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/cancel-deletion')
      .set('Cookie', cookie)
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(400);
    expect((await DeletionRequest.findById(req._id))!.status).toBe('cancelled');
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

  it('does not cancel an already-claimed request: 400, claim intact', async () => {
    const req = await makeRequest({
      status: 'deleting',
      claimedAt: new Date(),
      deleteAt: new Date(Date.now() - 1000),
    });
    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/cancel-deletion')
      .set('Cookie', cookie)
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/can no longer be cancelled/i);
    expect((await DeletionRequest.findById(req._id))!.status).toBe('deleting');
  });

  it('cancels a held, unclaimed deleting request and clears the hold', async () => {
    const req = await makeRequest({
      status: 'deleting',
      heldForReview: true,
      deleteAt: new Date(Date.now() - 1000),
    });
    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/cancel-deletion')
      .set('Cookie', cookie)
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(200);
    const after = await DeletionRequest.findById(req._id);
    expect(after!.status).toBe('cancelled');
    expect(after!.heldForReview).toBe(false);
  });

  it('refuses a held deleting request a worker has claimed', async () => {
    const req = await makeRequest({
      status: 'deleting',
      heldForReview: true,
      claimedAt: new Date(),
      deleteAt: new Date(Date.now() - 1000),
    });
    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/cancel-deletion')
      .set('Cookie', cookie)
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(400);
    expect((await DeletionRequest.findById(req._id))!.status).toBe('deleting');
  });

  it('refuses a non-held deleting request', async () => {
    const req = await makeRequest({
      status: 'deleting',
      heldForReview: false,
      deleteAt: new Date(Date.now() - 1000),
    });
    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/cancel-deletion')
      .set('Cookie', cookie)
      .send({ requestId: String(req._id) });
    expect(res.status).toBe(400);
    expect((await DeletionRequest.findById(req._id))!.status).toBe('deleting');
  });
});

describe('POST /api/admin/deletion-requests/:id/release', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const req = await makeRequest({ status: 'scheduled', heldForReview: true });
    const res = await request(app).post(
      `/api/admin/deletion-requests/${String(req._id)}/release`
    );
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const req = await makeRequest({ status: 'scheduled', heldForReview: true });
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .post(`/api/admin/deletion-requests/${String(req._id)}/release`)
      .set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('rejects an unknown id with 404 and a malformed id with 400', async () => {
    const cookie = await adminCookie();
    const unknown = await request(app)
      .post('/api/admin/deletion-requests/000000000000000000000000/release')
      .set('Cookie', cookie);
    expect(unknown.status).toBe(404);
    const malformed = await request(app)
      .post('/api/admin/deletion-requests/not-an-id/release')
      .set('Cookie', cookie);
    expect(malformed.status).toBe(400);
  });

  it('releases a held request so the sweep can process it', async () => {
    const req = await makeRequest({
      status: 'scheduled',
      heldForReview: true,
      deleteAt: new Date(Date.now() + 30 * DAY_MS),
    });
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/deletion-requests/${String(req._id)}/release`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.request).toMatchObject({
      id: String(req._id),
      status: 'scheduled',
      heldForReview: false,
    });
    expect((await DeletionRequest.findById(req._id))!.heldForReview).toBe(false);
  });

  it('releasing a request that is not held succeeds idempotently', async () => {
    const req = await makeRequest({ status: 'scheduled' });
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/deletion-requests/${String(req._id)}/release`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.request).toMatchObject({
      id: String(req._id),
      status: 'scheduled',
      heldForReview: false,
    });
  });
});
