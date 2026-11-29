import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { env } from '../config/env';
import { User } from '../models/User';
import { DeletionSettings } from '../models/DeletionSettings';
import { getDeletionSettings } from '../services/deletionSettings';
import { tokenFromCookie } from '../test/auth';

const app = createApp();

const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };

const DEFAULTS = {
  tokenTtlDays: 30,
  graceDays: 30,
  flagThreshold: 3,
  suspensionDays: 30,
  inactivityDays: 30,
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
  // The env fallback tests mutate this; restore the parsed default so
  // other tests in this file see the plain defaults.
  env.DELETION_INACTIVITY_DAYS = 30;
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

  it('takes inactivityDays from DELETION_INACTIVITY_DAYS until a document exists', async () => {
    env.DELETION_INACTIVITY_DAYS = 0;
    await expect(getDeletionSettings()).resolves.toEqual({
      ...DEFAULTS,
      inactivityDays: 0,
    });
  });

  it('returns the saved values once a document exists', async () => {
    await DeletionSettings.create({
      key: 'deletion',
      tokenTtlDays: 7,
      graceDays: 14,
      flagThreshold: 2,
      suspensionDays: 5,
      inactivityDays: 10,
    });
    await expect(getDeletionSettings()).resolves.toEqual({
      tokenTtlDays: 7,
      graceDays: 14,
      flagThreshold: 2,
      suspensionDays: 5,
      inactivityDays: 10,
    });
  });

  it('never lets the env var override a saved value', async () => {
    await DeletionSettings.create({
      key: 'deletion',
      ...DEFAULTS,
      inactivityDays: 7,
    });
    env.DELETION_INACTIVITY_DAYS = 0;
    await expect(getDeletionSettings()).resolves.toEqual({
      ...DEFAULTS,
      inactivityDays: 7,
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

  it('saves a partial patch and keeps the other defaults', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .patch('/api/admin/deletion-settings')
      .set('Cookie', cookie)
      .send({ graceDays: 14 });
    expect(res.status).toBe(200);
    expect(res.body.settings).toEqual({ ...DEFAULTS, graceDays: 14 });
    // A later GET sees the saved value, not the default.
    const get = await request(app)
      .get('/api/admin/deletion-settings')
      .set('Cookie', cookie);
    expect(get.body.settings.graceDays).toBe(14);
  });

  it('saves all five values at once', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .patch('/api/admin/deletion-settings')
      .set('Cookie', cookie)
      .send({
        tokenTtlDays: 7,
        graceDays: 14,
        flagThreshold: 2,
        suspensionDays: 5,
        inactivityDays: 0,
      });
    expect(res.status).toBe(200);
    expect(res.body.settings).toEqual({
      tokenTtlDays: 7,
      graceDays: 14,
      flagThreshold: 2,
      suspensionDays: 5,
      inactivityDays: 0,
    });
  });

  it.each([
    ['tokenTtlDays', 0],
    ['graceDays', 0],
    ['flagThreshold', 0],
    ['suspensionDays', 0],
    ['inactivityDays', -1],
  ])('rejects %s = %s with 400', async (field, value) => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .patch('/api/admin/deletion-settings')
      .set('Cookie', cookie)
      .send({ [field]: value });
    expect(res.status).toBe(400);
  });

  it.each([
    ['tokenTtlDays', 366],
    ['graceDays', 366],
    ['suspensionDays', 366],
    ['inactivityDays', 366],
    ['flagThreshold', 11],
  ])('rejects %s = %s with 400', async (field, value) => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .patch('/api/admin/deletion-settings')
      .set('Cookie', cookie)
      .send({ [field]: value });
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
      .send({ resetTokenTtlDays: 7 });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/auth/deletion-policy', () => {
  it('returns the live day values without a session', async () => {
    const res = await request(app).get('/api/auth/deletion-policy');
    expect(res.status).toBe(200);
    expect(res.body.policy).toEqual({ graceDays: 30, tokenTtlDays: 30 });
  });

  it('returns saved values once the admin has saved them', async () => {
    await DeletionSettings.create({
      key: 'deletion',
      ...DEFAULTS,
      graceDays: 14,
      tokenTtlDays: 7,
    });
    const res = await request(app).get('/api/auth/deletion-policy');
    expect(res.status).toBe(200);
    expect(res.body.policy).toEqual({ graceDays: 14, tokenTtlDays: 7 });
  });
});
