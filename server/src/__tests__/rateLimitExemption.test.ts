import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { verifyRecipeWithAiService } from '../services/aiClient';
import { skipAdminRateLimit } from '../middleware/rateLimitSkip';
import {
  isMailConfigured,
  sendPasswordResetEmail,
} from '../services/mailer';

// Mock the AI-service call: by default it fails (service unreachable), so
// the deterministic fallback runs — verification is then a fast local
// check, which is what the limiter tests need (31+ calls per test).
jest.mock('../services/aiClient', () => ({
  ...jest.requireActual('../services/aiClient'),
  verifyRecipeWithAiService: jest.fn(),
}));
const mockedVerify = verifyRecipeWithAiService as jest.Mock;
mockedVerify.mockRejectedValue(new Error('ai-service unavailable'));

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

const mockedIsMailConfigured = isMailConfigured as jest.Mock;
const mockedSendPasswordResetEmail = sendPasswordResetEmail as jest.Mock;

const app = createApp();

const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };
const victim = { name: 'Victim', email: 'victim@example.com', password: 'victimpass123' };

const validRecipe = {
  title: 'Creamy Garlic Butter Pasta',
  description: 'Rich and savory pasta tossed in garlic and butter sauce.',
  ingredients: [
    { name: 'pasta', quantity: 250, unit: 'g' },
    { name: 'garlic', quantity: 4, unit: 'cloves' },
    { name: 'butter', quantity: 50, unit: 'g' },
    { name: 'parmesan cheese', quantity: 30, unit: 'g' },
  ],
  instructions: [
    'Boil salted water and cook pasta until al dente.',
    'Melt butter in a pan and sauté minced garlic until fragrant.',
    'Toss pasta in garlic butter and mix in grated parmesan cheese to serve.',
  ],
  cuisine: 'italian',
  prepTime: 10,
  cookTime: 15,
  servings: 2,
  imageUrl: 'https://example.com/images/garlic-butter-pasta.jpg',
};

beforeAll(async () => {
  await connectInMemoryDB();
});

beforeEach(async () => {
  mockedIsMailConfigured.mockReturnValue(true);
  mockedSendPasswordResetEmail.mockClear();
  await User.create(admin);
  await User.create(regular);
  await User.create(victim);
});

afterEach(async () => {
  await clearDB();
});

afterAll(async () => {
  await disconnectInMemoryDB();
});

async function bearer(email: string, password: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return tokenFromCookie(res);
}

async function userId(email: string): Promise<string> {
  const user = await User.findOne({ email }).select('_id');
  return String(user?._id);
}

async function verifyAs(token: string, ip: string) {
  return request(app)
    .post('/api/recipes/verify')
    .set('Authorization', `Bearer ${token}`)
    .set('X-Forwarded-For', ip)
    .send(validRecipe);
}

describe('skipAdminRateLimit', () => {
  it('skips only signed-in admin requests', () => {
    expect(skipAdminRateLimit({ user: { role: 'admin' } } as never)).toBe(true);
    expect(skipAdminRateLimit({ user: { role: 'user' } } as never)).toBe(false);
    expect(skipAdminRateLimit({} as never)).toBe(false);
  });
});

describe('aiCostLimiter admin exemption (audit item #6)', () => {
  it('still limits a signed-in non-admin after 30 AI calls from one IP', async () => {
    const token = await bearer(regular.email, regular.password);
    const ip = '10.0.0.11';
    for (let i = 0; i < 30; i++) {
      const res = await verifyAs(token, ip);
      expect(res.status).toBe(200);
    }
    const limited = await verifyAs(token, ip);
    expect(limited.status).toBe(429);
    expect(limited.body.message).toMatch(/AI generation quota/);
  }, 60_000);

  it('keys the limit per account: another account on the same IP is unaffected', async () => {
    const token = await bearer(regular.email, regular.password);
    const otherToken = await bearer(victim.email, victim.password);
    const ip = '10.0.0.21';
    for (let i = 0; i < 30; i++) {
      const res = await verifyAs(token, ip);
      expect(res.status).toBe(200);
    }
    expect((await verifyAs(token, ip)).status).toBe(429);
    // Same IP, different account: its own bucket, still allowed.
    expect((await verifyAs(otherToken, ip)).status).toBe(200);
  }, 60_000);

  it('keys the limit per account: switching IP does not reset it', async () => {
    const token = await bearer(regular.email, regular.password);
    for (let i = 0; i < 30; i++) {
      const res = await verifyAs(token, '10.0.0.22');
      expect(res.status).toBe(200);
    }
    expect((await verifyAs(token, '10.0.0.23')).status).toBe(429);
  }, 60_000);

  it('falls back to per-IP limiting for guests', async () => {
    const recommendAsGuest = (ip: string) =>
      request(app)
        .post('/api/ai/recipes/recommend')
        .set('X-Forwarded-For', ip)
        .send({ ingredients: [], scope: 'database' });
    for (let i = 0; i < 30; i++) {
      const res = await recommendAsGuest('10.0.0.24');
      expect(res.status).toBe(200);
    }
    expect((await recommendAsGuest('10.0.0.24')).status).toBe(429);
    // A different guest IP has its own bucket.
    expect((await recommendAsGuest('10.0.0.25')).status).toBe(200);
  }, 60_000);

  it('does not limit a signed-in admin', async () => {
    const token = await bearer(admin.email, admin.password);
    const ip = '10.0.0.12';
    for (let i = 0; i < 35; i++) {
      const res = await verifyAs(token, ip);
      expect(res.status).toBe(200);
    }
  }, 60_000);

  it('rejects a signed-out caller with 401 before the limiter', async () => {
    const res = await request(app)
      .post('/api/recipes/verify')
      .set('X-Forwarded-For', '10.0.0.13')
      .send(validRecipe);
    expect(res.status).toBe(401);
  });
});

describe('authLimiter admin exemption (audit item #6)', () => {
  it('send-password-reset: signed-out 401, non-admin 403, admin 200', async () => {
    const id = await userId(victim.email);
    const signedOut = await request(app).post(
      `/api/admin/users/${id}/send-password-reset`
    );
    expect(signedOut.status).toBe(401);

    const regularCookie = await (async () => {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: regular.email, password: regular.password });
      expect(res.status).toBe(200);
      return `mealmate_token=${tokenFromCookie(res)}`;
    })();
    const forbidden = await request(app)
      .post(`/api/admin/users/${id}/send-password-reset`)
      .set('Cookie', regularCookie);
    expect(forbidden.status).toBe(403);

    const adminCookie = await (async () => {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: admin.email, password: admin.password });
      expect(res.status).toBe(200);
      return `mealmate_token=${tokenFromCookie(res)}`;
    })();
    const ok = await request(app)
      .post(`/api/admin/users/${id}/send-password-reset`)
      .set('Cookie', adminCookie);
    expect(ok.status).toBe(200);
    expect(mockedSendPasswordResetEmail).toHaveBeenCalled();
  });

  it('cancel-deletion: signed-out 401, signed-in user without a scheduled deletion 404', async () => {
    const signedOut = await request(app).post('/api/auth/cancel-deletion');
    expect(signedOut.status).toBe(401);

    const token = await bearer(regular.email, regular.password);
    const res = await request(app)
      .post('/api/auth/cancel-deletion')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
  });
});
