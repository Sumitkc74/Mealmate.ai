/**
 * Targeted branch-coverage tests (task 11) for the gaps the main
 * suites do not reach: auth token extraction/role branches,
 * constraint-enforcement parsing edges, and failure-recovery / sync
 * behaviour (stale profile snapshot -> 409 -> retry, monotonic
 * dismissed hints, AI outage -> database suggestions, error mapping).
 * Each test asserts behaviour, not just line coverage.
 */
import request from 'supertest';
import { Types } from 'mongoose';
import { z } from 'zod';

jest.mock('../services/aiClient', () => ({
  getRecommendations: jest.fn(),
  getSimilarRecipes: jest.fn(),
  searchRecipesByMeaning: jest.fn(),
  generateWeekPlan: jest.fn(),
  getAssistantReply: jest.fn(),
  parsePantryText: jest.fn(),
  getCapabilities: jest.fn(),
  getKnowledgeSubstitutes: jest.fn(),
  getKnowledgePairings: jest.fn(),
  getRecipeFootprint: jest.fn(),
  computeRecipeFootprints: jest.fn(),
  ragQuery: jest.fn(),
  ragSuggest: jest.fn(),
  agentChat: jest.fn(),
}));
jest.mock('../services/chatActions', () => ({ applyChatActions: jest.fn() }));

import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { Recipe } from '../models/Recipe';
import { getRecommendations } from '../services/aiClient';
import { extractToken, protect, requireRole } from '../middleware/authMiddleware';
import { errorHandler, notFoundHandler } from '../middleware/errorHandler';
import { AppError } from '../utils/AppError';
import { signAccessToken } from '../utils/jwt';
import { findDietaryConflict, parseSearchIntent, withinMaxTotalMinutes } from '../utils/dietary';

const mockedRecommend = getRecommendations as jest.MockedFunction<typeof getRecommendations>;
const app = createApp();

beforeAll(async () => {
  await connectInMemoryDB();
});
afterEach(async () => {
  await clearDB();
  jest.clearAllMocks();
});
afterAll(async () => {
  await disconnectInMemoryDB();
});

async function register(email = 'branch@example.com') {
  const res = await request(app).post('/api/auth/register').send({
    name: 'Branch Tester',
    email,
    password: 'BranchPass123',
    termsAccepted: true,
    dietaryConsent: true,
  });
  expect(res.status).toBe(201);
  return { token: tokenFromCookie(res), user: res.body.user };
}

describe('auth token extraction and role branches', () => {
  const reqWith = (headers: Record<string, string>, cookies: Record<string, unknown> = {}) =>
    ({ headers, cookies }) as never;

  it('cookie wins; empty cookie falls back to a trimmed Bearer token', () => {
    expect(
      extractToken(
        reqWith({ authorization: 'Bearer header-token' }, { mealmate_token: 'cookie-token' })
      )
    ).toBe('cookie-token');
    expect(
      extractToken(reqWith({ authorization: 'Bearer  spaced-token  ' }, { mealmate_token: '' }))
    ).toBe('spaced-token');
    expect(extractToken(reqWith({}, { mealmate_token: 42 }))).toBeNull();
  });

  it('rejects missing, scheme-only, and lowercase-scheme headers', () => {
    expect(extractToken(reqWith({}))).toBeNull();
    expect(extractToken(reqWith({ authorization: 'Bearer' }))).toBeNull();
    expect(extractToken(reqWith({ authorization: 'Bearer   ' }))).toBeNull();
    expect(extractToken(reqWith({ authorization: 'bearer token' }))).toBeNull();
    expect(extractToken(reqWith({ authorization: 'Basic token' }))).toBeNull();
  });

  it('requireRole: anonymous 401, wrong role 403, right role passes', () => {
    const run = (user: unknown) => {
      const next = jest.fn();
      requireRole('admin')({ user } as never, {} as never, next);
      return next;
    };
    expect((run(undefined).mock.calls[0]?.[0] as AppError).statusCode).toBe(401);
    expect(
      (run({ sub: 'x', role: 'user', tokenVersion: 0 }).mock.calls[0]?.[0] as AppError).statusCode
    ).toBe(403);
    expect(run({ sub: 'x', role: 'admin', tokenVersion: 0 })).toHaveBeenCalledWith();
  });

  it('database role wins over a stale admin claim in the JWT', async () => {
    const { user } = await register();
    const staleAdminToken = signAccessToken({
      sub: user.id ?? user._id,
      role: 'admin',
      tokenVersion: 0,
    });
    const req = {
      headers: { authorization: `Bearer ${staleAdminToken}` },
      cookies: {},
    } as never;
    const next = jest.fn();
    await protect(req, {} as never, next);
    expect(next).toHaveBeenCalledWith();
    expect((req as { user?: { role: string } }).user?.role).toBe('user');
    const roleNext = jest.fn();
    requireRole('admin')(req, {} as never, roleNext);
    expect((roleNext.mock.calls[0]?.[0] as AppError).statusCode).toBe(403);
  });

  it('revoked (tokenVersion bump) and deleted-account tokens stop working', async () => {
    const { token, user } = await register();
    const auth = { Authorization: `Bearer ${token}` };
    expect((await request(app).get('/api/mealplans').set(auth)).status).toBe(200);

    await User.updateOne({ _id: user.id ?? user._id }, { $inc: { tokenVersion: 1 } });
    const revoked = await request(app).get('/api/mealplans').set(auth);
    expect(revoked.status).toBe(401);
    expect(revoked.body.message).toMatch(/sign in again/i);
    // Optional-auth surfaces treat the same token as a guest, not an error.
    const guest = await request(app).get('/api/auth/me').set(auth);
    expect(guest.status).toBe(200);
    expect(guest.body.user).toBeNull();

    const second = await register('deleted@example.com');
    await User.deleteOne({ _id: second.user.id ?? second.user._id });
    const deleted = await request(app)
      .get('/api/mealplans')
      .set({ Authorization: `Bearer ${second.token}` });
    expect(deleted.status).toBe(401);
  });

  it('malformed tokens get a plain 401 on protected routes, guest on public ones', async () => {
    const bad = { Authorization: 'Bearer not-a-real-token' };
    const protectedRes = await request(app).get('/api/mealplans').set(bad);
    expect(protectedRes.status).toBe(401);
    expect(protectedRes.body.message).not.toMatch(/jwt|token.*malformed/i);
    const publicRes = await request(app).get('/api/auth/me').set(bad);
    expect(publicRes.status).toBe(200);
    expect(publicRes.body.user).toBeNull();
  });
});

describe('constraint-enforcement parsing branches', () => {
  it('negated diets do not trigger; explicit caps beat the quick default', () => {
    expect(parseSearchIntent('not vegan chicken dinner').dietaryPreferences).toEqual([]);
    expect(parseSearchIntent('non-vegetarian curry').dietaryPreferences).toEqual([]);
    expect(parseSearchIntent('quick dinner in under 45 minutes').maxTotalMinutes).toBe(30);
    expect(parseSearchIntent('dinner in under 15 minutes').maxTotalMinutes).toBe(15);
    expect(parseSearchIntent('slow Sunday stew').maxTotalMinutes).toBeNull();
  });

  it('time ceiling: known total decides, quick tag only fills unknown time', () => {
    expect(withinMaxTotalMinutes({ prepTime: 10, cookTime: 25, tags: ['quick'] }, 30)).toBe(false);
    expect(withinMaxTotalMinutes({ totalTime: 20 }, 30)).toBe(true);
    expect(withinMaxTotalMinutes({ tags: ['30-minute'] }, 30)).toBe(true);
    expect(withinMaxTotalMinutes({ tags: ['dinner'] }, 30)).toBe(false);
    expect(withinMaxTotalMinutes({}, null)).toBe(true);
  });

  it('soft preferences never conflict; hard diets match whole words only', () => {
    expect(findDietaryConflict(['beef', 'cheese'], ['keto', 'mediterranean'])).toBeNull();
    expect(findDietaryConflict(['eggplant', 'coconut milk'], ['vegan'])).toBeNull();
    expect(findDietaryConflict(['eggplant', 'egg'], ['vegan'])?.ingredient).toBe('egg');
    expect(findDietaryConflict(['coconut milk'], ['dairy-free'])).toBeNull();
    expect(findDietaryConflict(['buttermilk'], ['dairy-free'])).not.toBeNull();
    expect(findDietaryConflict([], ['vegan'])).toBeNull();
    expect(findDietaryConflict(['beef'], undefined)).toBeNull();
  });
});

describe('failure recovery and sync branches', () => {
  it('stale profile snapshot is a 409 that writes nothing; fresh retry succeeds', async () => {
    const { token } = await register();
    const auth = { Authorization: `Bearer ${token}` };
    const first = await request(app)
      .patch('/api/auth/me')
      .set(auth)
      .send({ pantry: [{ ingredient: 'rice' }] });
    expect(first.status).toBe(200);
    const version = first.body.user.profileVersion as number;

    const stale = await request(app)
      .patch('/api/auth/me')
      .set(auth)
      .send({ pantry: [{ ingredient: 'stale-write' }], expectedVersion: version - 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.message).toMatch(/changed since it was loaded/i);

    const afterStale = await request(app).get('/api/auth/me').set(auth);
    expect(
      afterStale.body.user.pantry.map((item: { ingredient: string }) => item.ingredient)
    ).toEqual(['rice']);

    // Recovery: reload the version and retry; the string form of the
    // precondition (what some clients send) is accepted too.
    const retry = await request(app)
      .patch('/api/auth/me')
      .set(auth)
      .send({
        pantry: [{ ingredient: 'rice' }, { ingredient: 'lentils' }],
        expectedVersion: String(afterStale.body.user.profileVersion),
      });
    expect(retry.status).toBe(200);
    expect(retry.body.user.pantry.map((item: { ingredient: string }) => item.ingredient)).toEqual([
      'rice',
      'lentils',
    ]);
  });

  it('dismissed hints are monotonic: a stale snapshot cannot un-dismiss', async () => {
    const { token } = await register();
    const auth = { Authorization: `Bearer ${token}` };
    await request(app)
      .patch('/api/auth/me')
      .set(auth)
      .send({ dismissedHints: ['tour'] });
    const second = await request(app)
      .patch('/api/auth/me')
      .set(auth)
      .send({ dismissedHints: ['pantry-tip'] });
    expect(second.status).toBe(200);
    expect(new Set(second.body.user.dismissedHints)).toEqual(new Set(['tour', 'pantry-tip']));
  });

  it('grocery generation for a missing plan fails plainly, then a real plan works', async () => {
    const { token } = await register();
    const auth = { Authorization: `Bearer ${token}` };
    const missing = await request(app)
      .post('/api/grocery/generate')
      .set(auth)
      .send({ mealPlanId: String(new Types.ObjectId()) });
    expect(missing.status).toBe(404);
    expect(missing.body.message).toBeTruthy();
    expect(missing.body.message).not.toMatch(/ObjectId|CastError|stack/i);

    const plan = await request(app)
      .post('/api/mealplans')
      .set(auth)
      .send({ weekStartDate: '2026-01-05' });
    expect(plan.status).toBe(201);
    const generated = await request(app)
      .post('/api/grocery/generate')
      .set(auth)
      .send({ mealPlanId: plan.body.plan.id ?? plan.body.plan._id });
    expect([200, 201]).toContain(generated.status);
    expect(generated.body.list.items).toEqual([]);
  });

  it('AI outage falls back to database pantry suggestions, not an error', async () => {
    const { token } = await register();
    const auth = { Authorization: `Bearer ${token}` };
    await Recipe.create({
      title: 'Garlic Rice',
      slug: 'garlic-rice',
      ingredients: [{ name: 'rice' }, { name: 'garlic' }],
      instructions: ['cook'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      difficulty: 'easy',
      tags: ['dinner'],
    });
    await request(app)
      .patch('/api/auth/me')
      .set(auth)
      .send({ pantry: [{ ingredient: 'rice' }, { ingredient: 'garlic' }] });
    mockedRecommend.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    const res = await request(app)
      .post('/api/ai/recipes/recommend')
      .set(auth)
      .send({ scope: 'all', top_k: 5 });
    expect(res.status).toBe(200);
    expect(res.body.strategy).toBe('database');
    expect(res.body.results.map((result: { title: string }) => result.title)).toEqual([
      'Garlic Rice',
    ]);
  });
});

describe('error mapping branches', () => {
  function runError(err: unknown) {
    const res = {
      statusCode: 0,
      body: undefined as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(body: unknown) {
        this.body = body;
        return this;
      },
    };
    errorHandler(err, { originalUrl: '/x', method: 'GET' } as never, res as never, jest.fn());
    return res;
  }

  it('maps validation, cast, too-large, and app errors to plain messages', () => {
    const zod = runError(
      new z.ZodError([{ code: 'custom', path: ['name'], message: 'Please enter your name.' }])
    );
    expect(zod.statusCode).toBe(400);
    expect((zod.body as { message: string }).message).toBe('Please enter your name.');

    const technicalZod = runError(
      new z.ZodError([
        { code: 'custom', path: ['name'], message: 'String must contain at least 2 character(s)' },
      ])
    );
    expect((technicalZod.body as { message: string }).message).toBe(
      'Please check what you entered and try again.'
    );

    const tooLarge = runError(
      Object.assign(new Error('request entity too large'), { type: 'entity.too.large' })
    );
    expect(tooLarge.statusCode).toBe(413);

    const appError = runError(AppError.conflict('Changed. Reload and try again.'));
    expect(appError.statusCode).toBe(409);
    expect((appError.body as { message: string }).message).toMatch(/Reload/);
  });

  it('notFoundHandler never echoes the requested URL', () => {
    const next = jest.fn();
    notFoundHandler({ originalUrl: '/secret-probe' } as never, {} as never, next);
    const err = next.mock.calls[0]?.[0] as AppError;
    expect(err.statusCode).toBe(404);
    expect(err.message).not.toContain('secret-probe');
  });
});
