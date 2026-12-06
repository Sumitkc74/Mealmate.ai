import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { Recipe, COMMUNITY_OWNER_ID } from '../models/Recipe';

const app = createApp();

const admin = {
  name: 'Admin',
  email: 'admin@example.com',
  password: 'adminpass123',
  role: 'admin' as const,
};
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };

const UNKNOWN_ID = '111111111111111111111111';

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

async function adminCookie(): Promise<string> {
  return loginCookie(admin.email, admin.password);
}

async function userId(email: string): Promise<string> {
  const user = await User.findOne({ email }).select('_id');
  return String(user?._id);
}

function recipeAttrs(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Test Soup',
    ingredients: [{ name: 'tomato', quantity: 2, unit: 'cups' }],
    instructions: ['Boil the tomatoes.'],
    prepTime: 10,
    cookTime: 20,
    servings: 2,
    ...overrides,
  };
}

describe('GET /api/admin/review-queue', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/admin/review-queue');
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app).get('/api/admin/review-queue').set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('returns tagged and AI-pending recipes, newest first, and excludes verified ones', async () => {
    const submitter = await userId(regular.email);
    // Oldest: tagged needs-review, submitted by the regular user.
    await Recipe.create(
      recipeAttrs({
        title: 'Tagged Soup',
        tags: ['needs-review'],
        createdBy: submitter,
        createdAt: new Date('2026-11-26T12:00:00.000Z'),
      })
    );
    // Newest: AI check was unavailable, community-owned.
    await Recipe.create(
      recipeAttrs({
        title: 'Pending Soup',
        aiReviewPending: true,
        createdBy: COMMUNITY_OWNER_ID,
        createdAt: new Date('2026-11-28T12:00:00.000Z'),
      })
    );
    // Verified: no tag, no pending flag — never in the queue.
    await Recipe.create(
      recipeAttrs({
        title: 'Verified Soup',
        createdBy: submitter,
        createdAt: new Date('2026-11-27T12:00:00.000Z'),
      })
    );

    const cookie = await adminCookie();
    const res = await request(app).get('/api/admin/review-queue').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
    // Newest first.
    expect(res.body.items[0].title).toBe('Pending Soup');
    expect(res.body.items[0].verdict).toBe('needs_review');
    expect(res.body.items[0].reason).toBe('ai-unavailable');
    expect(res.body.items[0].aiReviewPending).toBe(true);
    expect(res.body.items[0].submitter).toEqual({
      name: 'Community',
      email: null,
    });
    expect(res.body.items[1].title).toBe('Tagged Soup');
    expect(res.body.items[1].reason).toBe('needs-review');
    expect(res.body.items[1].aiReviewPending).toBe(false);
    expect(res.body.items[1].submitter).toEqual({
      name: 'Regular',
      email: 'regular@example.com',
    });
  });

  it('returns an empty list when the queue is clear', async () => {
    const cookie = await adminCookie();
    const res = await request(app).get('/api/admin/review-queue').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
  });

  it('shows an unknown submitter when the owner account is gone', async () => {
    const ghost = '222222222222222222222222';
    await Recipe.create(
      recipeAttrs({
        title: 'Orphan Soup',
        tags: ['needs-review'],
        createdBy: ghost,
        createdAt: new Date('2026-11-28T12:00:00.000Z'),
      })
    );
    const cookie = await adminCookie();
    const res = await request(app).get('/api/admin/review-queue').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].submitter).toEqual({
      name: 'Unknown',
      email: null,
    });
  });
});

describe('POST /api/admin/review-queue/:id/approve', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).post(`/api/admin/review-queue/${UNKNOWN_ID}/approve`);
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .post(`/api/admin/review-queue/${UNKNOWN_ID}/approve`)
      .set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('returns 404 for an unknown recipe', async () => {
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/review-queue/${UNKNOWN_ID}/approve`)
      .set('Cookie', cookie);
    expect(res.status).toBe(404);
  });

  it('returns 400 when the recipe is not in a reviewable state', async () => {
    const recipe = await Recipe.create(recipeAttrs({ title: 'Verified Soup' }));
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/review-queue/${recipe._id}/approve`)
      .set('Cookie', cookie);
    expect(res.status).toBe(400);
  });

  it('clears the needs-review tag and the recipe leaves the queue', async () => {
    const submitter = await userId(regular.email);
    const recipe = await Recipe.create(
      recipeAttrs({
        title: 'Tagged Soup',
        tags: ['needs-review', 'soup'],
        createdBy: submitter,
      })
    );
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/review-queue/${recipe._id}/approve`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.recipe.title).toBe('Tagged Soup');
    const fresh = await Recipe.findById(recipe._id);
    expect(fresh?.tags).toEqual(['soup']);
    expect(fresh?.aiReviewPending).toBe(false);
    const list = await request(app).get('/api/admin/review-queue').set('Cookie', cookie);
    expect(list.body.items).toEqual([]);
  });

  it('clears the pending AI flag and the recipe leaves the queue', async () => {
    const recipe = await Recipe.create(
      recipeAttrs({ title: 'Pending Soup', aiReviewPending: true })
    );
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/review-queue/${recipe._id}/approve`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    const fresh = await Recipe.findById(recipe._id);
    expect(fresh?.aiReviewPending).toBe(false);
    expect(fresh?.tags ?? []).not.toContain('needs-review');
    const list = await request(app).get('/api/admin/review-queue').set('Cookie', cookie);
    expect(list.body.items).toEqual([]);
  });
});

describe('stored gatekeeper verification in the review queue', () => {
  const verification = {
    score: 55,
    verdict: 'needs_review' as const,
    summary: 'Title and ingredients do not line up.',
    issues: [
      {
        severity: 'warning' as const,
        category: 'coherence',
        message: 'Title mentions chicken but no chicken is listed.',
        field: 'title',
      },
    ],
    aiUnavailable: false,
    checkedAt: new Date('2026-12-01T12:00:00.000Z'),
  };

  it('carries the stored score, summary and issues; legacy rows get null', async () => {
    await Recipe.create(
      recipeAttrs({
        title: 'Checked Soup',
        tags: ['needs-review'],
        verification,
        createdAt: new Date('2026-11-28T12:00:00.000Z'),
      })
    );
    await Recipe.create(
      recipeAttrs({
        title: 'Legacy Soup',
        tags: ['needs-review'],
        createdAt: new Date('2026-11-27T12:00:00.000Z'),
      })
    );
    const cookie = await adminCookie();
    const res = await request(app).get('/api/admin/review-queue').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.items[0].verification).toEqual({
      score: 55,
      verdict: 'needs_review',
      summary: 'Title and ingredients do not line up.',
      issues: verification.issues,
      aiUnavailable: false,
      checkedAt: '2026-12-01T12:00:00.000Z',
    });
    expect(res.body.items[1].verification).toBeNull();
  });

  it('keeps the stored verification as history after approval', async () => {
    const recipe = await Recipe.create(
      recipeAttrs({ title: 'Checked Soup', tags: ['needs-review'], verification })
    );
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/review-queue/${recipe._id}/approve`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    const fresh = await Recipe.findById(recipe._id);
    expect(fresh?.verification?.score).toBe(55);
    expect(fresh?.verification?.summary).toBe(verification.summary);
  });
});

describe('review approve version precondition', () => {
  it('stale If-Match approve 409s and leaves the recipe queued', async () => {
    const recipe = await Recipe.create(
      recipeAttrs({ title: 'Stale Soup', tags: ['needs-review'] })
    );
    const cookie = await adminCookie();
    const res = await request(app)
      .post(`/api/admin/review-queue/${recipe._id}/approve`)
      .set('Cookie', cookie)
      .set('If-Match', '99');
    expect(res.status).toBe(409);
    const fresh = await Recipe.findById(recipe._id).lean();
    expect(fresh?.tags).toContain('needs-review');
    const ok = await request(app)
      .post(`/api/admin/review-queue/${recipe._id}/approve`)
      .set('Cookie', cookie)
      .set('If-Match', String(fresh?.__v ?? 0));
    expect(ok.status).toBe(200);
    expect(ok.body.recipe.version).toBe((fresh?.__v ?? 0) + 1);
  });
});
