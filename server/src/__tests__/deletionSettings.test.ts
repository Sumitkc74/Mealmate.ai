import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { User } from '../models/User';
import { DeletionSettings } from '../models/DeletionSettings';
import { getDeletionSettings, upsertDeletionSettings } from '../services/deletionSettings';
import { tokenFromCookie } from '../test/auth';

const app = createApp();

const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };

const DEFAULTS = {
  graceDays: 30,
};

beforeAll(async () => {
  await connectInMemoryDB();
});

beforeEach(async () => {
  await User.create(regular);
  await User.create(admin);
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

describe('getDeletionSettings', () => {
  it('returns the defaults when no document has been saved yet', async () => {
    await expect(getDeletionSettings()).resolves.toEqual(DEFAULTS);
  });

  it('returns the saved value once a document exists', async () => {
    await DeletionSettings.create({
      key: 'deletion',
      graceDays: 14,
    });
    await expect(getDeletionSettings()).resolves.toEqual({
      graceDays: 14,
    });
  });
});

describe('GET /api/admin/deletion-settings', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/admin/deletion-settings');
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .get('/api/admin/deletion-settings')
      .set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('returns the defaults for an admin when nothing has been saved', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .get('/api/admin/deletion-settings')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.settings).toEqual(DEFAULTS);
  });
});

describe('PATCH /api/admin/deletion-settings', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app)
      .patch('/api/admin/deletion-settings')
      .send({ graceDays: 14 });
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .patch('/api/admin/deletion-settings')
      .set('Cookie', cookie)
      .send({ graceDays: 14 });
    expect(res.status).toBe(403);
  });

  it('saves the grace period', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .patch('/api/admin/deletion-settings')
      .set('Cookie', cookie)
      .send({ graceDays: 14 });
    expect(res.status).toBe(200);
    expect(res.body.settings).toEqual({ graceDays: 14 });
    // A later GET sees the saved value, not the default.
    const get = await request(app)
      .get('/api/admin/deletion-settings')
      .set('Cookie', cookie);
    expect(get.body.settings.graceDays).toBe(14);
  });

  it.each([[0], [366]])('rejects graceDays = %s with 400', async (value) => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .patch('/api/admin/deletion-settings')
      .set('Cookie', cookie)
      .send({ graceDays: value });
    expect(res.status).toBe(400);
  });

  it('rejects non-integer values with 400', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .patch('/api/admin/deletion-settings')
      .set('Cookie', cookie)
      .send({ graceDays: 14.5 });
    expect(res.status).toBe(400);
  });

  it('rejects a non-number value with 400', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .patch('/api/admin/deletion-settings')
      .set('Cookie', cookie)
      .send({ graceDays: '14' });
    expect(res.status).toBe(400);
  });

  it('rejects an empty patch with 400', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .patch('/api/admin/deletion-settings')
      .set('Cookie', cookie)
      .send({});
    expect(res.status).toBe(400);
  });

  it('rejects an unknown field with 400', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .patch('/api/admin/deletion-settings')
      .set('Cookie', cookie)
      .send({ tokenTtlDays: 7 });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/auth/deletion-policy', () => {
  it('returns the grace period without a session', async () => {
    const res = await request(app).get('/api/auth/deletion-policy');
    expect(res.status).toBe(200);
    expect(res.body.policy).toEqual({ graceDays: 30 });
  });

  it('returns the saved value once the admin has saved it', async () => {
    await DeletionSettings.create({
      key: 'deletion',
      graceDays: 14,
    });
    const res = await request(app).get('/api/auth/deletion-policy');
    expect(res.status).toBe(200);
    expect(res.body.policy).toEqual({ graceDays: 14 });
  });
});

describe('concurrent first-time settings upsert', () => {
  it('parallel first saves both succeed and leave one singleton', async () => {
    await DeletionSettings.syncIndexes();
    const results = await Promise.all([
      upsertDeletionSettings({ graceDays: 10 }),
      upsertDeletionSettings({ graceDays: 20 }),
      upsertDeletionSettings({ graceDays: 30 }),
    ]);
    expect(results).toHaveLength(3);
    expect(await DeletionSettings.countDocuments({})).toBe(1);
  });
});
