import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';

const app = createApp();

beforeAll(async () => {
  await connectInMemoryDB();
});
afterEach(async () => {
  await clearDB();
});
afterAll(async () => {
  await disconnectInMemoryDB();
});

async function registerUser() {
  const reg = await request(app)
    .post('/api/auth/register')
    .send({ name: 'Test', email: 'p@x.com', password: 'longpass123' , termsAccepted: true, dietaryConsent: true });
  return tokenFromCookie(reg);
}

describe('PATCH /api/auth/me', () => {
  it('updates pantry items', async () => {
    const token = await registerUser();
    const res = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({
        pantry: [
          { ingredient: 'Olive Oil', unit: 'ml', quantity: '500' },
          { ingredient: 'salt' },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.user.pantry).toHaveLength(2);
    expect(res.body.user.pantry[0].ingredient).toBe('olive oil'); // lowercased by zod + schema
    expect(res.body.user.pantry[1].ingredient).toBe('salt');
  });

  it('updates dietary preferences and allergies', async () => {
    const token = await registerUser();
    const res = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ dietaryPreferences: ['vegetarian'], allergies: ['peanuts'] });
    expect(res.status).toBe(200);
    expect(res.body.user.dietaryPreferences).toEqual(['vegetarian']);
    expect(res.body.user.allergies).toEqual(['peanuts']);
  });

  it('rejects empty body', async () => {
    const token = await registerUser();
    const res = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(res.status).toBe(400);
  });

  it('stores dismissed hint keys on the profile', async () => {
    const token = await registerUser();
    const res = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ dismissedHints: ['deletion-requests-intro'] });
    expect(res.status).toBe(200);
    expect(res.body.user.dismissedHints).toEqual(['deletion-requests-intro']);
    // GET /me returns them too, so dismissals survive across browsers.
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.dismissedHints).toEqual(['deletion-requests-intro']);
  });

  it('returns dismissed hints as an empty list by default', async () => {
    const token = await registerUser();
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.dismissedHints).toEqual([]);
  });

  it('stores and clears household size; keeps cooked nutrition snapshot', async () => {
    const token = await registerUser();
    const set = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({
        householdSize: 3,
        cookingHistory: [
          {
            recipeId: 'r1',
            recipeTitle: 'Soup',
            cookedAt: '2026-12-23T18:00:00.000Z',
            servingsCooked: 3,
            nutritionPerServing: { calories: 300, protein: 10, carbs: 40, fat: 8 },
          },
        ],
      });
    expect(set.status).toBe(200);
    expect(set.body.user.householdSize).toBe(3);
    expect(set.body.user.cookingHistory[0].nutritionPerServing).toMatchObject({
      calories: 300,
      protein: 10,
    });
    const bad = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ householdSize: 99 });
    expect(bad.status).toBe(400);
    const cleared = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ householdSize: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.user.householdSize).toBeUndefined();
  });

  it('requires authentication', async () => {
    const res = await request(app).patch('/api/auth/me').send({ name: 'New name' });
    expect(res.status).toBe(401);
  });

  it('exposes and bumps profileVersion on every update', async () => {
    const token = await registerUser();
    const first = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ allergies: ['peanuts'] });
    expect(first.body.user.profileVersion).toBe(1);
    const second = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ allergies: ['peanuts', 'soy'] });
    expect(second.body.user.profileVersion).toBe(2);
  });

  it('concurrent updates to different fields both survive', async () => {
    const token = await registerUser();
    const [a, b] = await Promise.all([
      request(app)
        .patch('/api/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .send({ pantry: [{ ingredient: 'rice' }] }),
      request(app)
        .patch('/api/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .send({ allergies: ['peanuts'] }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(me.body.user.pantry.map((i: { ingredient: string }) => i.ingredient)).toEqual(['rice']);
    expect(me.body.user.allergies).toEqual(['peanuts']);
  });

  it('concurrent pantry additions from one snapshot merge instead of overwriting', async () => {
    const token = await registerUser();
    await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ pantry: [{ ingredient: 'rice' }] });
    // Force the overlap: delay the first profile CAS so both requests
    // read the same profileVersion and the loser must merge.
    const original = User.findOneAndUpdate.bind(User);
    let delayed = false;
    const spy = jest
      .spyOn(User, 'findOneAndUpdate')
      .mockImplementation(((...args: unknown[]) => {
        if (!delayed) {
          delayed = true;
          return (async () => {
            await new Promise((resolve) => setTimeout(resolve, 100));
            return (original as (...a: unknown[]) => unknown)(...args);
          })();
        }
        return (original as (...a: unknown[]) => unknown)(...args);
      }) as never);
    try {
      const [a, b] = await Promise.all([
        request(app)
          .patch('/api/auth/me')
          .set('Authorization', `Bearer ${token}`)
          .send({ pantry: [{ ingredient: 'rice' }, { ingredient: 'beans' }] }),
        request(app)
          .patch('/api/auth/me')
          .set('Authorization', `Bearer ${token}`)
          .send({ pantry: [{ ingredient: 'rice' }, { ingredient: 'oats' }] }),
      ]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(
      me.body.user.pantry
        .map((i: { ingredient: string }) => i.ingredient)
        .sort()
    ).toEqual(['beans', 'oats', 'rice']);
  });

  it('a sequential pantry/allergy removal is still honored', async () => {
    const token = await registerUser();
    await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ pantry: [{ ingredient: 'rice' }], allergies: ['peanuts'] });
    const res = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ pantry: [], allergies: [] });
    expect(res.body.user.pantry).toEqual([]);
    expect(res.body.user.allergies).toEqual([]);
  });

  it('dismissed hints and cooking history union against a stale snapshot', async () => {
    const token = await registerUser();
    await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({
        dismissedHints: ['hint-a'],
        cookingHistory: [
          { recipeId: 'r1', recipeTitle: 'Soup', cookedAt: '2026-01-01T00:00:00.000Z' },
        ],
      });
    // Stale snapshot that never saw hint-a / r1.
    const res = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({
        dismissedHints: ['hint-b'],
        cookingHistory: [
          { recipeId: 'r2', recipeTitle: 'Salad', cookedAt: '2026-01-02T00:00:00.000Z' },
        ],
      });
    expect(res.body.user.dismissedHints.sort()).toEqual(['hint-a', 'hint-b']);
    expect(
      res.body.user.cookingHistory.map((h: { recipeId: string }) => h.recipeId)
    ).toEqual(['r1', 'r2']);
  });

  it('enforces expectedUpdatedAt/expectedVersion precondition with 409 on mismatch', async () => {
    const token = await registerUser();
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    const { updatedAt, version } = me.body.user;
    expect(typeof updatedAt).toBe('string');
    expect(version).toBe(0);

    // Matching precondition: snapshot is authoritative.
    const ok = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({
        allergies: ['peanuts'],
        expectedUpdatedAt: updatedAt,
        expectedVersion: version,
      });
    expect(ok.status).toBe(200);
    expect(ok.body.user.version).toBe(1);

    // Stale precondition (the pre-update snapshot): 409, nothing written.
    const stale = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({
        allergies: [],
        expectedUpdatedAt: updatedAt,
        expectedVersion: version,
      });
    expect(stale.status).toBe(409);
    const after = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(after.body.user.allergies).toEqual(['peanuts']);

    // Version-only and updatedAt-only mismatches are each 409.
    const badVersion = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ allergies: [], expectedVersion: 99 });
    expect(badVersion.status).toBe(409);
    const badUpdatedAt = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({
        allergies: [],
        expectedUpdatedAt: '2020-01-01T00:00:00.000Z',
      });
    expect(badUpdatedAt.status).toBe(409);

    // A precondition alone is not an update.
    const empty = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ expectedUpdatedAt: after.body.user.updatedAt });
    expect(empty.status).toBe(400);
  });
});
