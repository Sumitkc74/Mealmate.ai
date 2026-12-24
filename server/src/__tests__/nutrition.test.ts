import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { Recipe } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';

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

beforeAll(async () => {
  await connectInMemoryDB();
});
afterEach(async () => {
  await clearDB();
});
afterAll(async () => {
  await disconnectInMemoryDB();
});

async function register() {
  const reg = await request(app).post('/api/auth/register').send({
    name: 'Nutri',
    email: 'nutri@example.com',
    password: 'longpass123',
    termsAccepted: true,
    dietaryConsent: true,
  });
  const user = await User.findOne({ email: 'nutri@example.com' });
  return { token: tokenFromCookie(reg), userId: String(user!._id) };
}

describe('GET /api/nutrition/mealplan/:id', () => {
  it('averages over planned days and flags missing nutrition', async () => {
    const { token, userId } = await register();
    const base = {
      ingredients: [{ name: 'water' }],
      instructions: ['boil'],
      prepTime: 1,
      cookTime: 1,
      servings: 1,
      createdBy: userId,
    };
    const withNutrition = await Recipe.create({
      ...base,
      title: 'Counted Soup',
      nutrition: { calories: 700, protein: 70, carbs: 70, fat: 7 },
    });
    const without = await Recipe.create({ ...base, title: 'Uncounted Soup' });
    const plan = await MealPlan.create({
      user: userId,
      weekStartDate: new Date('2026-01-05'),
      days: [
        { day: 'Monday', lunch: [withNutrition._id] },
        { day: 'Tuesday', lunch: [without._id] },
      ],
    });
    const res = await request(app)
      .get(`/api/nutrition/mealplan/${plan._id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.plannedDays).toBe(2);
    expect(res.body.mealsPlanned).toBe(2);
    expect(res.body.mealsMissingNutrition).toBe(1);
    expect(res.body.complete).toBe(false);
    // The incomplete total names the recipe and what it is missing.
    expect(res.body.missingMeals).toEqual([
      {
        title: 'Uncounted Soup',
        day: 'Tuesday',
        slot: 'lunch',
        missingFields: ['calories', 'protein', 'carbs', 'fat'],
      },
    ]);
    expect(res.body.units).toMatchObject({ calories: 'kcal', protein: 'g', sodium: 'mg' });
    // 700 kcal over 2 planned days, not 7 calendar days.
    expect(res.body.average.calories).toBe(350);
    expect(res.body.total.calories).toBe(700);
  });
});

describe('cooking history cap', () => {
  it('trims oldest instead of bricking at 500', async () => {
    const { token } = await register();
    const history = Array.from({ length: 501 }, (_, i) => ({
      recipeId: `r${i}`,
      recipeTitle: `Recipe ${i}`,
      cookedAt: new Date(Date.now() + i * 1000).toISOString(),
    }));
    const res = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ cookingHistory: history });
    expect(res.status).toBe(200);
    expect(res.body.user.cookingHistory).toHaveLength(500);
    expect(res.body.user.cookingHistory[0].recipeId).toBe('r1');
    expect(res.body.user.cookingHistory[499].recipeId).toBe('r500');
  });
});
