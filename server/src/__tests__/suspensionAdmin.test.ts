import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { User } from '../models/User';
import { DeletionRequest } from '../models/DeletionRequest';
import { AbuseUnblock } from '../models/AbuseUnblock';
import {
  countAbuseFlags,
  isContactBlockedFromRequests,
  suspendRequesterForAbuse,
} from '../services/accountDeletion';
import { tokenFromCookie } from '../test/auth';

const app = createApp();

const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };
// The account the test requesters ask to delete (never the requester).
const victim = { name: 'Victim', email: 'victim@example.com', password: 'victimpass123' };
// A registered requester: 3 flags suspend their account.
const requester = { name: 'Requester', email: 'requester@example.com', password: 'requesterpass123' };
// An unregistered contact: 3 flags block the email itself.
const GHOST = 'ghost@example.com';

const DAY_MS = 24 * 60 * 60 * 1000;

beforeAll(async () => {
  await connectInMemoryDB();
});

beforeEach(async () => {
  await User.create(admin);
  await User.create(regular);
  await User.create(victim);
  await User.create(requester);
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

async function victimId(): Promise<string> {
  const user = await User.findOne({ email: victim.email }).select('_id');
  return String(user?._id);
}

/** One flagged request: contactEmail asked to delete the victim's account. */
async function flagRequest(contactEmail: string): Promise<void> {
  await DeletionRequest.create({
    user: await victimId(),
    contactEmail,
    claimedName: 'Victim',
    deleteRecipes: false,
    status: 'flagged',
    // Only flags on a verified contact email count as strikes.
    contactEmailVerified: true,
  });
}

/**
 * Backdate flagged requests so they are unambiguously "before" any later
 * unblock: the native collection update bypasses Mongoose's timestamps,
 * which would otherwise stamp updatedAt with now.
 */
async function backdateFlags(contactEmail: string, msAgo = DAY_MS): Promise<void> {
  await DeletionRequest.collection.updateMany(
    { contactEmail, status: 'flagged' },
    { $set: { updatedAt: new Date(Date.now() - msAgo) } }
  );
}

async function flagTimes(contactEmail: string, n: number): Promise<void> {
  for (let i = 0; i < n; i++) await flagRequest(contactEmail);
  await backdateFlags(contactEmail);
}

async function suspend(email: string, until = new Date(Date.now() + 30 * DAY_MS)): Promise<void> {
  await User.updateOne({ email }, { $set: { suspendedUntil: until, tokenVersion: 1 } });
}

describe('GET /api/admin/suspended-users', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/admin/suspended-users');
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .get('/api/admin/suspended-users')
      .set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('lists only currently suspended accounts, with flag counts', async () => {
    await flagTimes(requester.email, 3);
    await suspend(requester.email);
    // An expired suspension is not listed: it already lifted itself.
    await User.create({
      name: 'Expired',
      email: 'expired@example.com',
      password: 'expiredpass123',
      suspendedUntil: new Date(Date.now() - DAY_MS),
    });
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .get('/api/admin/suspended-users')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.suspendedUsers).toHaveLength(1);
    expect(res.body.suspendedUsers[0]).toMatchObject({
      email: requester.email,
      name: requester.name,
      flagCount: 3,
    });
    expect(new Date(res.body.suspendedUsers[0].suspendedUntil).getTime()).toBeGreaterThan(Date.now());
  });

  it('returns an empty list when nobody is suspended', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .get('/api/admin/suspended-users')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.suspendedUsers).toEqual([]);
  });
});

describe('POST /api/admin/lift-suspension', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app)
      .post('/api/admin/lift-suspension')
      .send({ email: requester.email });
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .post('/api/admin/lift-suspension')
      .set('Cookie', cookie)
      .send({ email: requester.email });
    expect(res.status).toBe(403);
  });

  it('rejects an invalid email with 400', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .post('/api/admin/lift-suspension')
      .set('Cookie', cookie)
      .send({ email: 'not-an-email' });
    expect(res.status).toBe(400);
  });

  it('returns 404 for an unknown email', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .post('/api/admin/lift-suspension')
      .set('Cookie', cookie)
      .send({ email: 'nobody@example.com' });
    expect(res.status).toBe(404);
  });

  it('returns 400 for an account that is not suspended', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .post('/api/admin/lift-suspension')
      .set('Cookie', cookie)
      .send({ email: regular.email });
    expect(res.status).toBe(400);
  });

  it('clears the suspension and the user can sign in again', async () => {
    await flagTimes(requester.email, 3);
    await suspend(requester.email);
    // While suspended, sign-in is blocked even with the right password.
    const blocked = await request(app)
      .post('/api/auth/login')
      .send({ email: requester.email, password: requester.password });
    expect(blocked.status).toBe(401);
    expect(blocked.body.message).toMatch(/suspended until/i);

    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .post('/api/admin/lift-suspension')
      .set('Cookie', cookie)
      .send({ email: requester.email });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      email: requester.email,
      suspended: false,
    });

    const user = await User.findOne({ email: requester.email }).select('+suspendedUntil');
    expect(user?.suspendedUntil).toBeUndefined();

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: requester.email, password: requester.password });
    expect(login.status).toBe(200);
  });

  it('does not bump tokenVersion on lift', async () => {
    await suspend(requester.email);
    const cookie = await loginCookie(admin.email, admin.password);
    await request(app)
      .post('/api/admin/lift-suspension')
      .set('Cookie', cookie)
      .send({ email: requester.email });
    const user = await User.findOne({ email: requester.email });
    // Still 1 (set by the suspension itself) — the lift added no bump.
    expect(user?.tokenVersion).toBe(1);
  });

  it('forgives the strikes: one more flag does not re-suspend', async () => {
    await flagTimes(requester.email, 3);
    await suspend(requester.email);
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .post('/api/admin/lift-suspension')
      .set('Cookie', cookie)
      .send({ email: requester.email });
    expect(res.status).toBe(200);
    // The count restarts — the three old flags no longer count.
    await expect(countAbuseFlags(requester.email)).resolves.toBe(0);
    await expect(isContactBlockedFromRequests(requester.email)).resolves.toBe(false);

    // One new flag is a single strike, not a re-suspension.
    await flagRequest(requester.email);
    await expect(countAbuseFlags(requester.email)).resolves.toBe(1);
    expect(await suspendRequesterForAbuse(requester.email)).toBe(false);
    const user = await User.findOne({ email: requester.email }).select('+suspendedUntil');
    expect(user?.suspendedUntil).toBeUndefined();
  });

  it('keeps the flagged requests as the audit trail', async () => {
    await flagTimes(requester.email, 3);
    await suspend(requester.email);
    const cookie = await loginCookie(admin.email, admin.password);
    await request(app)
      .post('/api/admin/lift-suspension')
      .set('Cookie', cookie)
      .send({ email: requester.email });
    await expect(
      DeletionRequest.countDocuments({ contactEmail: requester.email, status: 'flagged' })
    ).resolves.toBe(3);
  });
});

describe('GET /api/admin/blocked-contacts', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/admin/blocked-contacts');
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .get('/api/admin/blocked-contacts')
      .set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('lists unregistered contacts at the flag threshold, with counts', async () => {
    await flagTimes(GHOST, 3);
    // Below threshold: not blocked, not listed.
    await flagTimes('almost@example.com', 2);
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .get('/api/admin/blocked-contacts')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.blockedContacts).toEqual([
      { contactEmail: GHOST, flagCount: 3 },
    ]);
  });

  it('excludes registered accounts — their case is a suspension, not a block', async () => {
    await flagTimes(requester.email, 3);
    await suspend(requester.email);
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .get('/api/admin/blocked-contacts')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.blockedContacts).toEqual([]);
  });
});

describe('POST /api/admin/unblock-contact', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app)
      .post('/api/admin/unblock-contact')
      .send({ email: GHOST });
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .post('/api/admin/unblock-contact')
      .set('Cookie', cookie)
      .send({ email: GHOST });
    expect(res.status).toBe(403);
  });

  it('rejects an invalid email with 400', async () => {
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .post('/api/admin/unblock-contact')
      .set('Cookie', cookie)
      .send({ email: 'not-an-email' });
    expect(res.status).toBe(400);
  });

  it('returns 400 for an email that belongs to a registered account', async () => {
    await flagTimes(requester.email, 3);
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .post('/api/admin/unblock-contact')
      .set('Cookie', cookie)
      .send({ email: requester.email });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/lift its suspension/i);
  });

  it('returns 400 for a contact that is not currently blocked', async () => {
    await flagTimes(GHOST, 2);
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .post('/api/admin/unblock-contact')
      .set('Cookie', cookie)
      .send({ email: GHOST });
    expect(res.status).toBe(400);
  });

  it('unblocks: the contact is submittable again', async () => {
    await flagTimes(GHOST, 3);
    await expect(isContactBlockedFromRequests(GHOST)).resolves.toBe(true);
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app)
      .post('/api/admin/unblock-contact')
      .set('Cookie', cookie)
      .send({ email: GHOST });
    expect(res.status).toBe(200);
    expect(res.body.contact).toMatchObject({
      contactEmail: GHOST,
      blocked: false,
      flagCount: 0,
    });
    await expect(isContactBlockedFromRequests(GHOST)).resolves.toBe(false);
    await expect(countAbuseFlags(GHOST)).resolves.toBe(0);
    // The unblock itself is recorded.
    await expect(AbuseUnblock.countDocuments({ contactEmail: GHOST })).resolves.toBe(1);
  });

  it('a later flag counts fresh — it does not instantly re-block', async () => {
    await flagTimes(GHOST, 3);
    const cookie = await loginCookie(admin.email, admin.password);
    await request(app)
      .post('/api/admin/unblock-contact')
      .set('Cookie', cookie)
      .send({ email: GHOST });
    // A fourth flag is a single fresh strike, not a re-block.
    await flagRequest(GHOST);
    await expect(countAbuseFlags(GHOST)).resolves.toBe(1);
    await expect(isContactBlockedFromRequests(GHOST)).resolves.toBe(false);
  });

  it('keeps the flagged requests as the audit trail', async () => {
    await flagTimes(GHOST, 3);
    const cookie = await loginCookie(admin.email, admin.password);
    await request(app)
      .post('/api/admin/unblock-contact')
      .set('Cookie', cookie)
      .send({ email: GHOST });
    await expect(
      DeletionRequest.countDocuments({ contactEmail: GHOST, status: 'flagged' })
    ).resolves.toBe(3);
  });
});
