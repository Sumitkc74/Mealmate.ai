import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { LoginSecuritySettings } from '../models/LoginSecuritySettings';
import { upsertLoginSecuritySettings } from '../services/loginSecuritySettings';

const app = createApp();

const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };

beforeAll(async () => {
  await connectInMemoryDB();
});

beforeEach(async () => {
  await User.create(admin);
  await User.create(regular);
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

async function failedLogin(email: string): Promise<number> {
  const res = await request(app)
    .post('/api/auth/login')
    .send({ email, password: 'wrongpassword1' });
  return res.status;
}

describe('GET /api/admin/security-settings', () => {
  it('returns the defaults when nothing has been saved yet', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .get('/api/admin/security-settings')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.settings).toEqual({
      maxFailedLogins: 5,
      lockDurationMinutes: 15,
    });
  });

  it('rejects unauthenticated requests with 401 and non-admins with 403', async () => {
    const signedOut = await request(app).get('/api/admin/security-settings');
    expect(signedOut.status).toBe(401);

    const cookie = await loginCookie(regular.email, regular.password);
    const forbidden = await request(app)
      .get('/api/admin/security-settings')
      .set('Cookie', cookie);
    expect(forbidden.status).toBe(403);
  });
});

describe('PATCH /api/admin/security-settings', () => {
  it('saves the new values and reads them back', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const saved = await request(app)
      .patch('/api/admin/security-settings')
      .set('Cookie', cookie)
      .send({ maxFailedLogins: 2, lockDurationMinutes: 60 });
    expect(saved.status).toBe(200);
    expect(saved.body.settings).toEqual({
      maxFailedLogins: 2,
      lockDurationMinutes: 60,
    });

    const read = await request(app)
      .get('/api/admin/security-settings')
      .set('Cookie', cookie);
    expect(read.body.settings).toEqual({
      maxFailedLogins: 2,
      lockDurationMinutes: 60,
    });
  });

  it('applies a partial patch and keeps the other value', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    await request(app)
      .patch('/api/admin/security-settings')
      .set('Cookie', cookie)
      .send({ maxFailedLogins: 3, lockDurationMinutes: 30 });
    const patched = await request(app)
      .patch('/api/admin/security-settings')
      .set('Cookie', cookie)
      .send({ lockDurationMinutes: 45 });
    expect(patched.status).toBe(200);
    expect(patched.body.settings).toEqual({
      maxFailedLogins: 3,
      lockDurationMinutes: 45,
    });
  });

  it('rejects empty, out-of-range, and non-integer values with 400', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const cases: Array<Record<string, unknown>> = [
      {},
      { maxFailedLogins: 0 },
      { maxFailedLogins: 21 },
      { maxFailedLogins: 2.5 },
      { lockDurationMinutes: 0 },
      { lockDurationMinutes: 1441 },
      { lockDurationMinutes: 1.5 },
    ];
    for (const body of cases) {
      const res = await request(app)
        .patch('/api/admin/security-settings')
        .set('Cookie', cookie)
        .send(body);
      expect(res.status).toBe(400);
    }
  });

  it('rejects unauthenticated requests with 401 and non-admins with 403', async () => {
    const signedOut = await request(app)
      .patch('/api/admin/security-settings')
      .send({ maxFailedLogins: 2 });
    expect(signedOut.status).toBe(401);

    const cookie = await loginCookie(regular.email, regular.password);
    const forbidden = await request(app)
      .patch('/api/admin/security-settings')
      .set('Cookie', cookie)
      .send({ maxFailedLogins: 2 });
    expect(forbidden.status).toBe(403);
  });
});

describe('login lockout honors the saved values (audit item #6)', () => {
  it('locks after the saved number of failed sign-ins', async () => {
    const adminCookie = await loginCookie(admin.email, admin.password);
    await request(app)
      .patch('/api/admin/security-settings')
      .set('Cookie', adminCookie)
      .send({ maxFailedLogins: 2, lockDurationMinutes: 15 });

    expect(await failedLogin(regular.email)).toBe(401);
    expect(await failedLogin(regular.email)).toBe(401);
    // The second failure locked the account: even the right password
    // is refused now.
    const locked = await request(app)
      .post('/api/auth/login')
      .send({ email: regular.email, password: regular.password });
    expect(locked.status).toBe(401);
    expect(locked.body.message).toMatch(/temporarily locked/);
  });

  it('locks for the saved duration', async () => {
    const adminCookie = await loginCookie(admin.email, admin.password);
    await request(app)
      .patch('/api/admin/security-settings')
      .set('Cookie', adminCookie)
      .send({ maxFailedLogins: 1, lockDurationMinutes: 1 });

    expect(await failedLogin(regular.email)).toBe(401);
    const user = await User.findOne({ email: regular.email }).select(
      '+lockUntil +failedLoginAttempts'
    );
    expect(user?.lockUntil).toBeDefined();
    const deltaMs = (user?.lockUntil?.getTime() ?? 0) - Date.now();
    // One minute, give or take the milliseconds the request took.
    expect(deltaMs).toBeGreaterThan(50_000);
    expect(deltaMs).toBeLessThanOrEqual(60_000);
  });

  it('keeps the 5-attempt / 15-minute defaults when nothing is saved', async () => {
    // Four failures: the right password still works.
    for (let i = 0; i < 4; i++) {
      expect(await failedLogin(regular.email)).toBe(401);
    }
    const stillOpen = await request(app)
      .post('/api/auth/login')
      .send({ email: regular.email, password: regular.password });
    expect(stillOpen.status).toBe(200);

    // Five more failures lock the account.
    for (let i = 0; i < 5; i++) {
      expect(await failedLogin(regular.email)).toBe(401);
    }
    const locked = await request(app)
      .post('/api/auth/login')
      .send({ email: regular.email, password: regular.password });
    expect(locked.status).toBe(401);
    expect(locked.body.message).toMatch(/temporarily locked/);
  });
});

describe('failed login attempts decay', () => {
  async function setPolicy(maxFailedLogins: number, lockDurationMinutes: number) {
    const adminCookie = await loginCookie(admin.email, admin.password);
    await request(app)
      .patch('/api/admin/security-settings')
      .set('Cookie', adminCookie)
      .send({ maxFailedLogins, lockDurationMinutes });
  }

  async function seedAttempts(times: Date[]) {
    await User.updateOne(
      { email: regular.email },
      { $set: { failedLoginAttempts: times.length, failedLoginAttemptTimes: times } }
    );
  }

  it('does not lock when prior failures are older than the window', async () => {
    await setPolicy(2, 15);
    const old = new Date(Date.now() - 16 * 60 * 1000);
    await seedAttempts([old, old]);

    expect(await failedLogin(regular.email)).toBe(401);
    const user = await User.findOne({ email: regular.email }).select(
      '+failedLoginAttempts +failedLoginAttemptTimes +lockUntil'
    );
    expect(user?.lockUntil).toBeUndefined();
    expect(user?.failedLoginAttempts).toBe(1);
    expect(user?.failedLoginAttemptTimes).toHaveLength(1);

    // The right password still works (and clears the count).
    const ok = await request(app)
      .post('/api/auth/login')
      .send({ email: regular.email, password: regular.password });
    expect(ok.status).toBe(200);
  });

  it('still locks when prior failures are inside the window', async () => {
    await setPolicy(2, 15);
    await seedAttempts([new Date(Date.now() - 60 * 1000)]);

    expect(await failedLogin(regular.email)).toBe(401);
    const locked = await request(app)
      .post('/api/auth/login')
      .send({ email: regular.email, password: regular.password });
    expect(locked.status).toBe(401);
    expect(locked.body.message).toMatch(/temporarily locked/);
  });

  it('uses the admin-configured duration as the decay window', async () => {
    await setPolicy(2, 1);
    await seedAttempts([new Date(Date.now() - 2 * 60 * 1000)]);

    expect(await failedLogin(regular.email)).toBe(401);
    const user = await User.findOne({ email: regular.email }).select(
      '+failedLoginAttempts +lockUntil'
    );
    expect(user?.lockUntil).toBeUndefined();
    expect(user?.failedLoginAttempts).toBe(1);
  });
});

describe('parallel failed logins', () => {
  it('parallel failures accumulate atomically and lock the account', async () => {
    // 10 parallel wrong passwords against the default 5-attempt limit:
    // a stale absolute count would record ~1 attempt and never lock.
    const results = await Promise.all(
      Array.from({ length: 10 }, () => failedLogin(regular.email))
    );
    expect(results.every((status) => status === 401)).toBe(true);
    const stored = await User.findOne({ email: regular.email }).select(
      '+lockUntil +failedLoginAttempts'
    );
    expect(stored?.lockUntil?.getTime()).toBeGreaterThan(Date.now());
    // Correct password is refused while locked.
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: regular.email, password: regular.password });
    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/locked/i);
  });

  it('failures below the limit count each parallel attempt', async () => {
    await Promise.all(
      Array.from({ length: 3 }, () => failedLogin(regular.email))
    );
    const stored = await User.findOne({ email: regular.email }).select(
      '+failedLoginAttempts +failedLoginAttemptTimes'
    );
    expect(stored?.failedLoginAttempts).toBe(3);
    expect(stored?.failedLoginAttemptTimes).toHaveLength(3);
  });
});

describe('concurrent first-time security settings upsert', () => {
  it('parallel first saves both succeed and leave one singleton', async () => {
    await LoginSecuritySettings.syncIndexes();
    const results = await Promise.all([
      upsertLoginSecuritySettings({ maxFailedLogins: 3 }),
      upsertLoginSecuritySettings({ maxFailedLogins: 4 }),
      upsertLoginSecuritySettings({ lockDurationMinutes: 30 }),
    ]);
    expect(results).toHaveLength(3);
    expect(await LoginSecuritySettings.countDocuments({})).toBe(1);
  });
});
