import { Types } from 'mongoose';
import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { Recipe } from '../models/Recipe';
import { MealPlan, normalizeMealPlanDays } from '../models/MealPlan';
import { createMealPlanSchema } from '../validators/mealPlanSchemas';
import { aggregateGroceryItems, collectRecipesFromPlan } from '../utils/groceryAggregator';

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

const app = createApp();
let token: string;
let userId: string;
let stewId: string;
let saladId: string;

beforeAll(async () => {
  await connectInMemoryDB();
});
beforeEach(async () => {
  const reg = await request(app).post('/api/auth/register').send({
    name: 'Portions',
    email: 'portions@x.com',
    password: 'password123',
    termsAccepted: true,
    dietaryConsent: true,
  });
  token = tokenFromCookie(reg);
  const user = await User.findOne({ email: 'portions@x.com' });
  userId = String(user!._id);
  const stew = await Recipe.create({
    title: 'Stew',
    ingredients: [{ name: 'potato', quantity: 400, unit: 'g' }],
    instructions: ['cook'],
    prepTime: 5,
    cookTime: 20,
    servings: 4,
    nutrition: { calories: 100, protein: 10, carbs: 10, fat: 5 },
    createdBy: userId,
  });
  stewId = String(stew._id);
  const salad = await Recipe.create({
    title: 'Salad',
    ingredients: [{ name: 'lettuce', quantity: 100, unit: 'g' }],
    instructions: ['toss'],
    prepTime: 5,
    cookTime: 0,
    servings: 2,
    nutrition: { calories: 50, protein: 2, carbs: 5, fat: 1 },
    createdBy: userId,
  });
  saladId = String(salad._id);
});
afterEach(async () => {
  await clearDB();
});
afterAll(async () => {
  await disconnectInMemoryDB();
});

describe('portions validator', () => {
  const base = { weekStartDate: '2026-01-05' };
  it('accepts sparse whole servings 1-8 and a missing portions map', () => {
    expect(
      createMealPlanSchema.safeParse({
        ...base,
        days: [{ day: 'Monday', dinner: [stewId], portions: { dinner: { [stewId]: 2 } } }],
      }).success
    ).toBe(true);
    expect(
      createMealPlanSchema.safeParse({ ...base, days: [{ day: 'Monday', dinner: [stewId] }] })
        .success
    ).toBe(true);
  });

  it('rejects 0, 9, fractions, unknown slots, and non-ObjectId keys', () => {
    for (const portions of [
      { dinner: { [stewId]: 0 } },
      { dinner: { [stewId]: 9 } },
      { dinner: { [stewId]: 1.5 } },
      { brunch: { [stewId]: 2 } },
      { dinner: { 'not-an-id': 2 } },
    ]) {
      expect(
        createMealPlanSchema.safeParse({
          ...base,
          days: [{ day: 'Monday', dinner: [stewId], portions }],
        }).success
      ).toBe(false);
    }
  });
});

describe('normalizeMealPlanDays portions', () => {
  it('prunes absent recipes, remaps drinks portions, later duplicate wins', () => {
    const days = normalizeMealPlanDays([
      {
        day: 'Monday',
        dinner: [stewId],
        drinks: [saladId],
        portions: {
          dinner: { [stewId]: 2, [saladId]: 3 },
          drinks: { [saladId]: 1 },
          lunch: { [stewId]: 5 },
        },
      },
      { day: 'Monday', dinner: [stewId], portions: { dinner: { [stewId]: 6 } } },
    ]);
    expect(days).toHaveLength(1);
    // Salad merged drinks -> dinner carrying its drinks portions (1);
    // the stray dinner.salad (3) and lunch entries are pruned, and the
    // later duplicate entry's stew portions (6) win.
    expect(days[0]!.dinner.map(String)).toEqual([stewId, saladId]);
    expect(days[0]!.portions).toEqual({ dinner: { [stewId]: 6, [saladId]: 1 } });
  });

  it('stores no portions field when everything is default', () => {
    const days = normalizeMealPlanDays([{ day: 'Monday', dinner: [stewId] }]);
    expect(days[0]!.portions).toBeUndefined();
  });
});

describe('portions API + grocery + nutrition', () => {
  it('saves portions, scales grocery by portions/servings, nutrition by portions', async () => {
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({
        weekStartDate: '2026-01-05',
        days: [
          {
            day: 'Monday',
            dinner: [stewId],
            // Cook 2 of the 4-serving stew.
            portions: { dinner: { [stewId]: 2 } },
          },
          // Tuesday salad: no portions = default 2 servings.
          { day: 'Tuesday', lunch: [saladId] },
        ],
      });
    expect(create.status).toBe(201);
    const planId = create.body.plan.id;
    const monday = create.body.plan.days.find((d: { day: string }) => d.day === 'Monday');
    expect(monday.portions).toEqual({ dinner: { [stewId]: 2 } });
    const tuesday = create.body.plan.days.find((d: { day: string }) => d.day === 'Tuesday');
    expect(tuesday.portions).toBeUndefined();

    const gen = await request(app)
      .post('/api/grocery/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ mealPlanId: planId });
    expect(gen.status).toBe(201);
    const byIngredient = Object.fromEntries(
      gen.body.list.items.map((i: { ingredient: string; quantity: number }) => [
        i.ingredient,
        i.quantity,
      ])
    );
    // Potato 400g x 2/4 = 200g; lettuce full recipe at default.
    expect(byIngredient).toEqual({ potato: 200, lettuce: 100 });

    const nutrition = await request(app)
      .get(`/api/nutrition/mealplan/${planId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(nutrition.status).toBe(200);
    // Stew 100 kcal/serving x 2 + salad 50 x 2 (default) = 300.
    expect(nutrition.body.total.calories).toBe(300);
    expect(nutrition.body.mealsPlanned).toBe(2);
    expect(nutrition.body.servingsPlanned).toBe(4);
  });

  it('default portions keep grocery full and nutrition at servings total', async () => {
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({
        weekStartDate: '2026-01-12',
        days: [{ day: 'Monday', dinner: [stewId] }],
      });
    const planId = create.body.plan.id;
    const gen = await request(app)
      .post('/api/grocery/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ mealPlanId: planId });
    expect(gen.body.list.items[0].quantity).toBe(400);
    const nutrition = await request(app)
      .get(`/api/nutrition/mealplan/${planId}`)
      .set('Authorization', `Bearer ${token}`);
    // 100 kcal/serving x 4 servings cooked.
    expect(nutrition.body.total.calories).toBe(400);
    expect(nutrition.body.servingsPlanned).toBe(4);
  });

  it('removing or clearing a recipe drops its portions', async () => {
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({
        weekStartDate: '2026-01-19',
        days: [
          {
            day: 'Monday',
            dinner: [stewId, saladId],
            portions: { dinner: { [stewId]: 2, [saladId]: 1 } },
          },
        ],
      });
    const planId = create.body.plan.id;

    const removed = await request(app)
      .post(`/api/mealplans/${planId}/assign`)
      .set('Authorization', `Bearer ${token}`)
      .send({ day: 'Monday', slot: 'dinner', recipeId: stewId, action: 'remove' });
    expect(removed.status).toBe(200);
    const monday = removed.body.plan.days.find((d: { day: string }) => d.day === 'Monday');
    expect(monday.portions).toEqual({ dinner: { [saladId]: 1 } });

    const cleared = await request(app)
      .post(`/api/mealplans/${planId}/assign`)
      .set('Authorization', `Bearer ${token}`)
      .send({ day: 'Monday', slot: 'dinner', action: 'clear' });
    expect(cleared.status).toBe(200);
    const stored = await MealPlan.findById(planId);
    expect(stored!.days[0]!.portions?.dinner?.[saladId]).toBeUndefined();
  });

  it('PATCH days without portions resets to default; stale entries prune', async () => {
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({
        weekStartDate: '2026-01-26',
        days: [
          {
            day: 'Monday',
            dinner: [stewId],
            portions: { dinner: { [stewId]: 2, [saladId]: 3 } },
          },
        ],
      });
    expect(create.status).toBe(201);
    // Salad is not in the box: its portions entry was pruned on save.
    const monday = create.body.plan.days.find((d: { day: string }) => d.day === 'Monday');
    expect(monday.portions).toEqual({ dinner: { [stewId]: 2 } });

    const planId = create.body.plan.id;
    const patch = await request(app)
      .patch(`/api/mealplans/${planId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ days: [{ day: 'Monday', dinner: [stewId] }] });
    expect(patch.status).toBe(200);
    const patchedMonday = patch.body.plan.days.find(
      (d: { day: string }) => d.day === 'Monday'
    );
    expect(patchedMonday.portions).toBeUndefined();
  });
});

describe('collectRecipesFromPlan portions scaling', () => {
  it('scales each occurrence by its own portions', () => {
    const stew = {
      _id: new Types.ObjectId(stewId),
      title: 'Stew',
      servings: 4,
      ingredients: [{ name: 'potato', quantity: 400, unit: 'g' }],
    } as never;
    const collected = collectRecipesFromPlan([
      { dinner: [stew], portions: { dinner: { [stewId]: 2 } } },
      { dinner: [stew], portions: { dinner: { [stewId]: 4 } } },
      { dinner: [stew] },
    ]);
    const items = aggregateGroceryItems(collected);
    // 200 + 400 + 400 (default) = 1000g across 3 planned occurrences.
    expect(items).toHaveLength(1);
    expect(items[0]!.quantity).toBe(1000);
    expect(items[0]!.portions).toBe(3);
    expect(items[0]!.portionAmounts).toEqual([{ quantity: 1000 / 3, unit: 'g' }]);
  });
});
