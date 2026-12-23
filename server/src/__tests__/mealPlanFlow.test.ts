import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { Recipe } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { User } from '../models/User';

const app = createApp();

let token: string;
let recipeId: string;
let recipeId2: string;

const recipeA = {
  title: 'Chicken Stir Fry',
  ingredients: [
    { name: 'chicken', quantity: 300, unit: 'g' },
    { name: 'soy sauce', quantity: 30, unit: 'ml' },
    { name: 'broccoli', quantity: 200, unit: 'g' },
  ],
  instructions: ['cook'],
  prepTime: 10,
  cookTime: 15,
  servings: 2,
  nutrition: { calories: 450, protein: 35, carbs: 20, fat: 18 },
  imageUrl: 'https://example.com/images/chicken.jpg',
};

const recipeB = {
  title: 'Tomato Pasta',
  ingredients: [
    { name: 'spaghetti', quantity: 200, unit: 'g' },
    { name: 'tomato', quantity: 4 },
    { name: 'garlic', quantity: 3 },
  ],
  instructions: ['boil', 'sauce'],
  prepTime: 5,
  cookTime: 20,
  servings: 2,
  nutrition: { calories: 520, protein: 16, carbs: 90, fat: 8 },
  imageUrl: 'https://example.com/images/tomato-pasta.jpg',
};

beforeAll(async () => {
  await connectInMemoryDB();
  await Recipe.syncIndexes();
  await MealPlan.syncIndexes();
});
beforeEach(async () => {
  const reg = await request(app).post('/api/auth/register').send({
    name: 'Test',
    email: 'test@x.com',
    password: 'longpass123',
    termsAccepted: true,
    dietaryConsent: true,
  });
  token = tokenFromCookie(reg);
  const r1 = await request(app)
    .post('/api/recipes')
    .set('Authorization', `Bearer ${token}`)
    .send(recipeA);
  recipeId = r1.body.recipe.id ?? r1.body.recipe._id;
  const r2 = await request(app)
    .post('/api/recipes')
    .set('Authorization', `Bearer ${token}`)
    .send(recipeB);
  recipeId2 = r2.body.recipe.id ?? r2.body.recipe._id;
});
afterEach(async () => {
  await clearDB();
});
afterAll(async () => {
  await disconnectInMemoryDB();
});

describe('Meal plan + grocery + nutrition flow', () => {
  it('creates a meal plan with 7 default days', async () => {
    const res = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({ weekStartDate: '2026-01-05', name: 'Week 1' });
    expect(res.status).toBe(201);
    expect(res.body.plan.days).toHaveLength(7);
  });

  it('assigns recipes to slots', async () => {
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({ weekStartDate: '2026-01-12' });
    const planId = create.body.plan.id ?? create.body.plan._id;

    const assign = await request(app)
      .post(`/api/mealplans/${planId}/assign`)
      .set('Authorization', `Bearer ${token}`)
      .send({ day: 'Monday', slot: 'dinner', recipeId });
    expect(assign.status).toBe(200);
    const monday = assign.body.plan.days.find((d: { day: string }) => d.day === 'Monday');
    expect(monday.dinner).toHaveLength(1);
    expect(monday.dinner[0].id).toBe(recipeId);
    expect(monday.dinner[0].title).toBe('Chicken Stir Fry');
    expect(monday.drinks).toEqual([]);
  });

  it('generates a grocery list from a meal plan', async () => {
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({ weekStartDate: '2026-01-19' });
    const planId = create.body.plan.id ?? create.body.plan._id;

    await request(app)
      .post(`/api/mealplans/${planId}/assign`)
      .set('Authorization', `Bearer ${token}`)
      .send({ day: 'Monday', slot: 'dinner', recipeId });
    await request(app)
      .post(`/api/mealplans/${planId}/assign`)
      .set('Authorization', `Bearer ${token}`)
      .send({ day: 'Tuesday', slot: 'dinner', recipeId: recipeId2 });

    const gen = await request(app)
      .post('/api/grocery/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ mealPlanId: planId });

    expect(gen.status).toBe(201);
    const ingredients = gen.body.list.items.map((i: { ingredient: string }) => i.ingredient);
    expect(ingredients).toEqual(
      expect.arrayContaining(['chicken', 'tomato', 'garlic', 'broccoli', 'spaghetti'])
    );
    // Each item should have a category
    expect(gen.body.list.items.every((i: { category: string }) => i.category)).toBe(true);
  });

  it('generates from displayed dates across two stored weeks, keyed to the first plan', async () => {
    const mk = async (weekStartDate: string) => {
      const create = await request(app)
        .post('/api/mealplans')
        .set('Authorization', `Bearer ${token}`)
        .send({ weekStartDate });
      return create.body.plan.id ?? create.body.plan._id;
    };
    const plan1 = await mk('2026-12-21');
    const plan2 = await mk('2026-12-28');
    // Monday Dec 21 is before the displayed Tue..Mon range: excluded.
    await request(app)
      .post(`/api/mealplans/${plan1}/assign`)
      .set('Authorization', `Bearer ${token}`)
      .send({ day: 'Monday', slot: 'dinner', recipeId });
    // Next Monday (second stored week) is displayed: included.
    await request(app)
      .post(`/api/mealplans/${plan2}/assign`)
      .set('Authorization', `Bearer ${token}`)
      .send({ day: 'Monday', slot: 'dinner', recipeId: recipeId2 });

    const gen = await request(app)
      .post('/api/grocery/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({
        mealPlanIds: [plan1, plan2],
        dates: [
          '2026-12-22',
          '2026-12-23',
          '2026-12-24',
          '2026-12-25',
          '2026-12-26',
          '2026-12-27',
          '2026-12-28',
        ],
      });
    expect(gen.status).toBe(201);
    const ingredients = gen.body.list.items.map((i: { ingredient: string }) => i.ingredient);
    expect(ingredients).toEqual(expect.arrayContaining(['spaghetti', 'tomato', 'garlic']));
    expect(ingredients).not.toContain('chicken');
    expect(String(gen.body.list.mealPlan)).toBe(String(plan1));
  });

  it('pantry items stay on the list marked inPantry (recipe never vanishes)', async () => {
    // Regression: 2x Thukpa + 1 Dal Bhat showed only Dal Bhat when the
    // pantry already held Thukpa's ingredients — they were dropped.
    const me = await User.findOne({ email: 'test@x.com' });
    me!.pantry = recipeA.ingredients.map((i) => ({ ingredient: i.name })) as NonNullable<
      typeof me
    >['pantry'];
    await me!.save();
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({ weekStartDate: '2026-01-19' });
    const planId = create.body.plan.id ?? create.body.plan._id;
    for (const [day, id] of [
      ['Monday', recipeId],
      ['Tuesday', recipeId],
      ['Wednesday', recipeId2],
    ] as const) {
      await request(app)
        .post(`/api/mealplans/${planId}/assign`)
        .set('Authorization', `Bearer ${token}`)
        .send({ day, slot: 'dinner', recipeId: id });
    }
    const gen = await request(app)
      .post('/api/grocery/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ mealPlanId: planId, usePantry: true });
    expect(gen.status).toBe(201);
    const items = gen.body.list.items as Array<{
      ingredient: string;
      inPantry?: boolean;
      portions?: number;
      sources?: Array<{ title: string }>;
    }>;
    const titles = new Set(items.flatMap((i) => (i.sources ?? []).map((s) => s.title)));
    expect(titles).toEqual(new Set(['Chicken Stir Fry', 'Tomato Pasta']));
    const chicken = items.find((i) => i.ingredient === 'chicken');
    expect(chicken?.inPantry).toBe(true);
    expect(chicken?.portions).toBe(2);
    expect(items.find((i) => i.ingredient === 'spaghetti')?.inPantry).toBe(false);
  });

  it('regenerating for the same plan reuses the list, keeping checked and manual items', async () => {
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({ weekStartDate: '2026-01-19' });
    const planId = create.body.plan.id ?? create.body.plan._id;
    await request(app)
      .post(`/api/mealplans/${planId}/assign`)
      .set('Authorization', `Bearer ${token}`)
      .send({ day: 'Monday', slot: 'dinner', recipeId });

    const gen1 = await request(app)
      .post('/api/grocery/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ mealPlanId: planId });
    expect(gen1.status).toBe(201);
    const listId = gen1.body.list.id ?? gen1.body.list._id;
    const chicken = gen1.body.list.items.find(
      (i: { ingredient: string }) => i.ingredient === 'chicken'
    );
    await request(app)
      .patch(`/api/grocery/${listId}/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ itemId: chicken._id ?? chicken.id, checked: true });
    // A manual item (no recipe sources) added directly.
    await GroceryList.updateOne(
      { _id: listId },
      { $push: { items: { ingredient: 'coffee', category: 'beverages', checked: false } } }
    );
    // A pre-existing duplicate list for the same plan (the reported bug).
    const listDoc = await GroceryList.findById(listId);
    await GroceryList.create({
      user: listDoc!.user,
      mealPlan: planId,
      name: 'duplicate',
      items: [{ ingredient: 'chicken', category: 'meat', checked: false }],
    });

    const gen2 = await request(app)
      .post('/api/grocery/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ mealPlanId: planId });
    expect(gen2.status).toBe(200);
    // The original list is reused; no new list is created.
    expect(gen2.body.list.id ?? gen2.body.list._id).toBe(listId);
    const lists = await request(app).get('/api/grocery').set('Authorization', `Bearer ${token}`);
    expect(lists.body.items).toHaveLength(1);
    const items = gen2.body.list.items as Array<{
      ingredient: string;
      checked: boolean;
    }>;
    expect(items.find((i) => i.ingredient === 'chicken')?.checked).toBe(true);
    expect(items.some((i) => i.ingredient === 'coffee')).toBe(true);
  });

  it('manual add, duplicate separate line, and portions scaling', async () => {
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({ weekStartDate: '2026-02-09' });
    const planId = create.body.plan.id ?? create.body.plan._id;
    await request(app)
      .post(`/api/mealplans/${planId}/assign`)
      .set('Authorization', `Bearer ${token}`)
      .send({ day: 'Monday', slot: 'dinner', recipeId });
    const gen = await request(app)
      .post('/api/grocery/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ mealPlanId: planId });
    const listId = gen.body.list.id ?? gen.body.list._id;

    const add = await request(app)
      .post(`/api/grocery/${listId}/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ ingredient: 'Coffee', quantity: 200, unit: 'g' });
    expect(add.status).toBe(201);
    const coffee = add.body.list.items.find(
      (i: { ingredient: string }) => i.ingredient === 'coffee'
    );
    expect(coffee.portions).toBe(1);
    expect(coffee.portionAmounts).toEqual([{ quantity: 200, unit: 'g' }]);

    // Duplicate manual add is its own line with the entered quantity
    // honoured (the client prompts before calling this).
    const dup = await request(app)
      .post(`/api/grocery/${listId}/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ ingredient: 'coffee', quantity: 350, unit: 'g' });
    expect(dup.status).toBe(201);
    const coffees = dup.body.list.items.filter(
      (i: { ingredient: string }) => i.ingredient === 'coffee'
    );
    expect(coffees.map((i: { quantity: number }) => i.quantity)).toEqual([200, 350]);

    const coffeeId = coffee._id ?? coffee.id;
    const two = await request(app)
      .patch(`/api/grocery/${listId}/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ itemId: coffeeId, portions: 2 });
    const coffee2 = two.body.list.items.find(
      (i: { ingredient: string }) => i.ingredient === 'coffee'
    );
    expect(coffee2.portions).toBe(2);
    expect(coffee2.quantity).toBe(400);

    const one = await request(app)
      .patch(`/api/grocery/${listId}/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ itemId: coffeeId, portions: 1 });
    const coffee1 = one.body.list.items.find(
      (i: { ingredient: string }) => i.ingredient === 'coffee'
    );
    expect(coffee1.portions).toBe(1);
    expect(coffee1.quantity).toBe(200);
  });

  it('toggles a grocery item checked state', async () => {
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({ weekStartDate: '2026-01-26' });
    const planId = create.body.plan.id ?? create.body.plan._id;
    await request(app)
      .post(`/api/mealplans/${planId}/assign`)
      .set('Authorization', `Bearer ${token}`)
      .send({ day: 'Wednesday', slot: 'dinner', recipeId });

    const gen = await request(app)
      .post('/api/grocery/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ mealPlanId: planId });
    const listId = gen.body.list.id ?? gen.body.list._id;
    const itemId = gen.body.list.items[0]._id ?? gen.body.list.items[0].id;

    const upd = await request(app)
      .patch(`/api/grocery/${listId}/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ itemId, checked: true });
    expect(upd.status).toBe(200);
    const item = upd.body.list.items.find((i: { _id: string }) => String(i._id) === String(itemId));
    expect(item.checked).toBe(true);
  });

  it('computes weekly nutrition', async () => {
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({ weekStartDate: '2026-02-02' });
    const planId = create.body.plan.id ?? create.body.plan._id;

    await request(app)
      .post(`/api/mealplans/${planId}/assign`)
      .set('Authorization', `Bearer ${token}`)
      .send({ day: 'Monday', slot: 'dinner', recipeId });
    await request(app)
      .post(`/api/mealplans/${planId}/assign`)
      .set('Authorization', `Bearer ${token}`)
      .send({ day: 'Tuesday', slot: 'lunch', recipeId: recipeId2 });

    const res = await request(app)
      .get(`/api/nutrition/mealplan/${planId}`)
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    // Per-serving calories x portions cooked (default = recipe
    // servings, 2 here): (450 + 520) x 2, household total.
    expect(res.body.total.calories).toBe(1940);
    expect(res.body.servingsPlanned).toBe(4);
    expect(res.body.days).toHaveLength(7);
    const monday = res.body.days.find((d: { day: string }) => d.day === 'Monday');
    expect(monday.nutrition.calories).toBe(900);
  });

  it("blocks access to another user's meal plan", async () => {
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({ weekStartDate: '2026-02-09' });
    const planId = create.body.plan.id ?? create.body.plan._id;

    const reg2 = await request(app).post('/api/auth/register').send({
      name: 'Eve',
      email: 'eve@x.com',
      password: 'longpass123',
      termsAccepted: true,
      dietaryConsent: true,
    });

    const res = await request(app)
      .get(`/api/mealplans/${planId}`)
      .set('Authorization', `Bearer ${tokenFromCookie(reg2)}`);
    expect(res.status).toBe(404);
  });
});

describe('meal plan concurrency', () => {
  it('concurrent assigns to a missing day do not duplicate the day', async () => {
    const user = await User.findOne({ email: 'test@x.com' });
    const plan = await MealPlan.create({
      user: user!._id,
      weekStartDate: new Date('2026-03-02'),
      days: [{ day: 'Monday', snacks: [] }],
    });
    const [a, b] = await Promise.all([
      request(app)
        .post(`/api/mealplans/${plan._id}/assign`)
        .set('Authorization', `Bearer ${token}`)
        .send({ day: 'Tuesday', slot: 'breakfast', recipeId }),
      request(app)
        .post(`/api/mealplans/${plan._id}/assign`)
        .set('Authorization', `Bearer ${token}`)
        .send({ day: 'Tuesday', slot: 'dinner', recipeId: recipeId2 }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const stored = await MealPlan.findById(plan._id).lean();
    const tuesdays = stored?.days.filter((d) => d.day === 'Tuesday') ?? [];
    expect(tuesdays).toHaveLength(1);
    expect((tuesdays[0]?.breakfast ?? []).map(String)).toEqual([recipeId]);
    expect((tuesdays[0]?.dinner ?? []).map(String)).toEqual([recipeId2]);
    expect(stored?.__v).toBe(2);
  });

  it('stale If-Match PATCH 409s; fresh PATCH bumps version', async () => {
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({ weekStartDate: '2026-03-09', name: 'Original' });
    const planId = create.body.plan.id;
    const version = create.body.plan.version as number;
    expect(typeof version).toBe('number');
    const fresh = await request(app)
      .patch(`/api/mealplans/${planId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match', String(version))
      .send({ name: 'Updated' });
    expect(fresh.status).toBe(200);
    expect(fresh.body.plan.version).toBe(version + 1);
    const stale = await request(app)
      .patch(`/api/mealplans/${planId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match', String(version))
      .send({ name: 'Stale overwrite' });
    expect(stale.status).toBe(409);
    const stored = await MealPlan.findById(planId).lean();
    expect(stored?.name).toBe('Updated');
  });

  it('deleting a plan detaches its generated grocery list', async () => {
    const create = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({ weekStartDate: '2026-03-16' });
    const planId = create.body.plan.id;
    await request(app)
      .post(`/api/mealplans/${planId}/assign`)
      .set('Authorization', `Bearer ${token}`)
      .send({ day: 'Monday', slot: 'dinner', recipeId });
    const gen = await request(app)
      .post('/api/grocery/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ mealPlanId: planId });
    expect(gen.status).toBe(201);
    const listId = gen.body.list.id;
    expect(gen.body.list.sourceMealPlanVersion).toBeDefined();
    const del = await request(app)
      .delete(`/api/mealplans/${planId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(del.status).toBe(200);
    const list = await GroceryList.findById(listId).lean();
    expect(list).not.toBeNull();
    expect(list?.mealPlan).toBeUndefined();
  });

  it('concurrent grocery item adds both land (no VersionError 500)', async () => {
    const user = await User.findOne({ email: 'test@x.com' });
    const list = await GroceryList.create({ user: user!._id, items: [] });
    const [a, b] = await Promise.all([
      request(app)
        .post(`/api/grocery/${list._id}/items`)
        .set('Authorization', `Bearer ${token}`)
        .send({ ingredient: 'coffee' }),
      request(app)
        .post(`/api/grocery/${list._id}/items`)
        .set('Authorization', `Bearer ${token}`)
        .send({ ingredient: 'rice' }),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const stored = await GroceryList.findById(list._id).lean();
    expect(stored?.items.map((i) => i.ingredient).sort()).toEqual(['coffee', 'rice']);
  });
});

describe('week identity normalization + list pagination', () => {
  it('normalizes a Wednesday / timestamped Monday to the Monday week', async () => {
    const wed = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({ weekStartDate: '2026-04-08' }); // a Wednesday
    expect(wed.status).toBe(201);
    expect(String(wed.body.plan.weekStartDate)).toContain('2026-04-06');
    // Same week via its Monday (with a time) is a conflict, not a 2nd plan.
    const monday = await request(app)
      .post('/api/mealplans')
      .set('Authorization', `Bearer ${token}`)
      .send({ weekStartDate: '2026-04-06T15:30:00.000Z' });
    expect(monday.status).toBe(409);
    expect(await MealPlan.countDocuments()).toBe(1);
  });

  it('list supports limit/offset with total, default unchanged', async () => {
    for (const week of ['2026-05-04', '2026-05-11', '2026-05-18']) {
      await request(app)
        .post('/api/mealplans')
        .set('Authorization', `Bearer ${token}`)
        .send({ weekStartDate: week });
    }
    const page = await request(app)
      .get('/api/mealplans?limit=2&offset=2')
      .set('Authorization', `Bearer ${token}`);
    expect(page.status).toBe(200);
    expect(page.body.total).toBe(3);
    expect(page.body.limit).toBe(2);
    expect(page.body.offset).toBe(2);
    expect(page.body.items).toHaveLength(1);
    const all = await request(app).get('/api/mealplans').set('Authorization', `Bearer ${token}`);
    expect(all.body.items).toHaveLength(3);
    expect(all.body.total).toBe(3);
  });
});
