/**
 * Automated end-to-end workflow (task 14): pantry -> recipe
 * suggestion -> meal planner -> grocery list, through the real HTTP
 * API against in-memory MongoDB (the existing test harness). No AI
 * service or LLM is involved: suggestions use the database/pantry
 * scope, exactly as a guest or signed-in user gets them locally.
 *
 * Authenticated coverage (item 9): the browser suite
 * (client/e2e) is guest-only with a mocked API, so the signed-in
 * half of "full-stack" lives here instead — cookie session
 * register/login/logout-revocation, unauthenticated rejection, and
 * per-user ownership of plans and grocery lists (a second user can
 * neither read, mutate, delete, nor list the first user's data).
 * What this still does NOT cover: a real browser driving the real
 * client against this server (cookie/CORS/proxy wiring in the
 * browser). See client/e2e/README.md, "Authenticated gap".
 */
import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { Recipe } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';

const app = createApp();

beforeAll(async () => {
  await connectInMemoryDB();
  await Recipe.syncIndexes();
  await MealPlan.syncIndexes();
});
afterEach(async () => {
  await clearDB();
});
afterAll(async () => {
  await disconnectInMemoryDB();
});

const seedRecipe = (
  title: string,
  slug: string,
  ingredients: Array<{ name: string; quantity: number; unit: string }>,
  tags: string[] = ['dinner', 'vegetarian']
) =>
  Recipe.create({
    title,
    slug,
    ingredients,
    instructions: ['cook'],
    prepTime: 10,
    cookTime: 15,
    servings: 2,
    difficulty: 'easy',
    cuisine: 'test',
    tags,
    imageUrl: 'https://example.com/images/recipe.jpg',
  });

describe('pantry -> recipe -> planner -> grocery workflow', () => {
  it('carries one user from pantry stock to a checked grocery item', async () => {
    // Library the workflow chooses from. The peanut and beef recipes
    // must never be suggested to this user (allergy + vegetarian).
    const riceBowl = await seedRecipe('Garlic Tomato Rice', 'garlic-tomato-rice', [
      { name: 'rice', quantity: 200, unit: 'g' },
      { name: 'tomato', quantity: 2, unit: 'pcs' },
      { name: 'garlic', quantity: 3, unit: 'pcs' },
      { name: 'olive oil', quantity: 1, unit: 'tbsp' },
    ]);
    const soup = await seedRecipe('Tomato Lentil Soup', 'tomato-lentil-soup', [
      { name: 'lentils', quantity: 200, unit: 'g' },
      { name: 'tomato', quantity: 2, unit: 'pcs' },
      { name: 'onion', quantity: 1, unit: 'pcs' },
      { name: 'garlic', quantity: 2, unit: 'pcs' },
    ]);
    await seedRecipe(
      'Peanut Rice Bowl',
      'peanut-rice-bowl',
      [
        { name: 'rice', quantity: 200, unit: 'g' },
        { name: 'peanut butter', quantity: 2, unit: 'tbsp' },
      ],
      ['dinner']
    );
    await seedRecipe(
      'Beef Rice Skillet',
      'beef-rice-skillet',
      [
        { name: 'rice', quantity: 200, unit: 'g' },
        { name: 'beef', quantity: 300, unit: 'g' },
      ],
      ['dinner']
    );

    // 1. Register and save a pantry + safety profile.
    const register = await request(app).post('/api/auth/register').send({
      name: 'Workflow Tester',
      email: 'workflow@example.com',
      password: 'WorkflowPass123',
      termsAccepted: true,
      dietaryConsent: true,
    });
    expect(register.status).toBe(201);
    const token = tokenFromCookie(register);
    const auth = { Authorization: `Bearer ${token}` };

    const profile = await request(app)
      .patch('/api/auth/me')
      .set(auth)
      .send({
        pantry: [
          { ingredient: 'rice', quantity: '500', unit: 'g' },
          { ingredient: 'tomato', quantity: '4', unit: 'pcs' },
          { ingredient: 'garlic' },
        ],
        allergies: ['peanut'],
        dietaryPreferences: ['vegetarian'],
      });
    expect(profile.status).toBe(200);
    expect(profile.body.user.pantry.map((item: { ingredient: string }) => item.ingredient)).toEqual(
      expect.arrayContaining(['rice', 'tomato', 'garlic'])
    );

    // 2. Pantry-based suggestions: best coverage first, allergy and
    // hard-diet conflicts screened out before ranking.
    const suggest = await request(app)
      .post('/api/ai/recipes/recommend')
      .set(auth)
      .send({ scope: 'database', top_k: 10 });
    expect(suggest.status).toBe(200);
    const titles = suggest.body.results.map((result: { title: string }) => result.title);
    expect(titles).toEqual(['Garlic Tomato Rice', 'Tomato Lentil Soup']);
    expect(suggest.body.results[0]._id).toBe(String(riceBowl._id));
    expect(suggest.body.results[0].matched_ingredients).toEqual(
      expect.arrayContaining(['rice', 'tomato', 'garlic'])
    );
    expect(suggest.body.results[0].missing_ingredients).toContain('olive oil');

    // 3. Plan the two suggested recipes across the week.
    const createPlan = await request(app)
      .post('/api/mealplans')
      .set(auth)
      .send({ weekStartDate: '2026-01-05', name: 'Workflow week' });
    expect(createPlan.status).toBe(201);
    const planId = createPlan.body.plan.id ?? createPlan.body.plan._id;

    for (const [day, recipe] of [
      ['Monday', riceBowl],
      ['Tuesday', soup],
    ] as const) {
      const assign = await request(app)
        .post(`/api/mealplans/${planId}/assign`)
        .set(auth)
        .send({ day, slot: 'dinner', recipeId: String(recipe._id) });
      expect(assign.status).toBe(200);
      const plannedDay = assign.body.plan.days.find((entry: { day: string }) => entry.day === day);
      expect(plannedDay.dinner[0].title).toBe(recipe.title);
    }

    // 4. Generate the grocery list from the plan. Shared ingredients
    // aggregate into one line; pantry-covered lines stay on the list
    // marked inPantry instead of vanishing.
    const generate = await request(app)
      .post('/api/grocery/generate')
      .set(auth)
      .send({ mealPlanId: planId, usePantry: true });
    expect(generate.status).toBe(201);
    const listId = generate.body.list.id ?? generate.body.list._id;
    type GroceryItem = {
      _id?: string;
      id?: string;
      ingredient: string;
      inPantry?: boolean;
      checked?: boolean;
      sources?: Array<{ title: string }>;
    };
    const items = generate.body.list.items as GroceryItem[];
    const byIngredient = new Map(items.map((item) => [item.ingredient, item]));
    // Grocery lines use canonical names (lentils -> lentil).
    expect([...byIngredient.keys()].sort()).toEqual(
      ['garlic', 'lentil', 'olive oil', 'onion', 'rice', 'tomato'].sort()
    );
    expect(byIngredient.get('rice')?.inPantry).toBe(true);
    expect(byIngredient.get('lentil')?.inPantry).toBe(false);
    expect(byIngredient.get('onion')?.inPantry).toBe(false);
    expect(byIngredient.get('olive oil')?.inPantry).toBe(false);
    // Tomato and garlic are needed by both planned recipes: still
    // one aggregated line each (asserted in the key list above),
    // with plan sources attached.
    for (const ingredient of ['tomato', 'garlic']) {
      const sources = (byIngredient.get(ingredient)?.sources ?? []).map((source) => source.title);
      expect(sources.length).toBeGreaterThan(0);
      expect(sources).toContain('Tomato Lentil Soup');
    }
    expect(items.every((item) => item.checked === false)).toBe(true);

    // 5. Check off a missing item and confirm the whole workflow
    // persisted: profile, plan, and list all read back consistently.
    const lentils = byIngredient.get('lentil')!;
    const check = await request(app)
      .patch(`/api/grocery/${listId}/items`)
      .set(auth)
      .send({ itemId: lentils._id ?? lentils.id, checked: true });
    expect(check.status).toBe(200);

    const [me, plan, list] = await Promise.all([
      request(app).get('/api/auth/me').set(auth),
      request(app).get(`/api/mealplans/${planId}`).set(auth),
      request(app).get(`/api/grocery/${listId}`).set(auth),
    ]);
    expect(me.status).toBe(200);
    expect(me.body.user.allergies).toContain('peanut');
    expect(plan.status).toBe(200);
    const plannedTitles = plan.body.plan.days.flatMap((day: { dinner: Array<{ title: string }> }) =>
      day.dinner.map((meal) => meal.title)
    );
    expect(plannedTitles).toEqual(
      expect.arrayContaining(['Garlic Tomato Rice', 'Tomato Lentil Soup'])
    );
    expect(list.status).toBe(200);
    const savedLentils = (list.body.list.items as GroceryItem[]).find(
      (item) => item.ingredient === 'lentil'
    );
    expect(savedLentils?.checked).toBe(true);
  });

  it('cookie session: register, use, logout revokes, re-login works', async () => {
    const recipe = await seedRecipe('Session Rice', 'session-rice', [
      { name: 'rice', quantity: 200, unit: 'g' },
    ]);

    // Unauthenticated callers get nothing from protected workflow routes.
    for (const attempt of [
      request(app).get('/api/mealplans'),
      request(app).get('/api/grocery'),
      request(app).patch('/api/auth/me').send({ allergies: [] }),
    ]) {
      expect((await attempt).status).toBe(401);
    }

    const register = await request(app).post('/api/auth/register').send({
      name: 'Session Tester',
      email: 'session@example.com',
      password: 'WorkflowPass123',
      termsAccepted: true,
      dietaryConsent: true,
    });
    expect(register.status).toBe(201);
    // The session is the httpOnly cookie the browser actually sends —
    // not a token in the body — so drive the workflow with Cookie only.
    const setCookie = (register.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('mealmate_token=')
    );
    expect(setCookie).toBeDefined();
    expect(setCookie!.toLowerCase()).toContain('httponly');
    expect(register.body.token).toBeUndefined();
    const cookie = { Cookie: setCookie!.split(';')[0] };

    const me = await request(app).get('/api/auth/me').set(cookie);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('session@example.com');

    const createPlan = await request(app)
      .post('/api/mealplans')
      .set(cookie)
      .send({ weekStartDate: '2026-01-05', name: 'Session week' });
    expect(createPlan.status).toBe(201);
    const planId = createPlan.body.plan.id ?? createPlan.body.plan._id;
    const assign = await request(app)
      .post(`/api/mealplans/${planId}/assign`)
      .set(cookie)
      .send({ day: 'Monday', slot: 'dinner', recipeId: String(recipe._id) });
    expect(assign.status).toBe(200);
    const generate = await request(app)
      .post('/api/grocery/generate')
      .set(cookie)
      .send({ mealPlanId: planId });
    expect(generate.status).toBe(201);

    // Wrong password is rejected and sets no session.
    const badLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'session@example.com', password: 'WrongPass123' });
    expect(badLogin.status).toBe(401);

    // Logout revokes the presented session server-side: replaying the
    // same cookie afterwards must fail, not just clear it locally.
    const logout = await request(app).post('/api/auth/logout').set(cookie);
    expect(logout.status).toBe(200);
    const replay = await request(app).get('/api/mealplans').set(cookie);
    expect(replay.status).toBe(401);
    const replayProfile = await request(app)
      .patch('/api/auth/me')
      .set(cookie)
      .send({ allergies: ['peanut'] });
    expect(replayProfile.status).toBe(401);

    // A fresh login mints a working session and the data survived.
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'session@example.com', password: 'WorkflowPass123' });
    expect(login.status).toBe(200);
    const fresh = { Authorization: `Bearer ${tokenFromCookie(login)}` };
    const plan = await request(app).get(`/api/mealplans/${planId}`).set(fresh);
    expect(plan.status).toBe(200);
    expect(plan.body.plan.name).toBe('Session week');
  });

  it("a second user cannot read, mutate, delete, or list the first user's plan or grocery list", async () => {
    const recipe = await seedRecipe('Owner Rice', 'owner-rice', [
      { name: 'rice', quantity: 200, unit: 'g' },
      { name: 'onion', quantity: 1, unit: 'pcs' },
    ]);
    const register = async (email: string) => {
      const res = await request(app).post('/api/auth/register').send({
        name: 'Isolation Tester',
        email,
        password: 'WorkflowPass123',
        termsAccepted: true,
        dietaryConsent: true,
      });
      expect(res.status).toBe(201);
      return { Authorization: `Bearer ${tokenFromCookie(res)}` };
    };
    const owner = await register('owner@example.com');
    const stranger = await register('stranger@example.com');

    const createPlan = await request(app)
      .post('/api/mealplans')
      .set(owner)
      .send({ weekStartDate: '2026-01-05', name: 'Owner week' });
    expect(createPlan.status).toBe(201);
    const planId = createPlan.body.plan.id ?? createPlan.body.plan._id;
    const assign = await request(app)
      .post(`/api/mealplans/${planId}/assign`)
      .set(owner)
      .send({ day: 'Monday', slot: 'dinner', recipeId: String(recipe._id) });
    expect(assign.status).toBe(200);
    const generate = await request(app)
      .post('/api/grocery/generate')
      .set(owner)
      .send({ mealPlanId: planId });
    expect(generate.status).toBe(201);
    const listId = generate.body.list.id ?? generate.body.list._id;
    const item = generate.body.list.items[0];

    // Every stranger attempt 404s (existence is not leaked as 403).
    const attempts = [
      request(app).get(`/api/mealplans/${planId}`).set(stranger),
      request(app).patch(`/api/mealplans/${planId}`).set(stranger).send({ name: 'Hijacked' }),
      request(app)
        .post(`/api/mealplans/${planId}/assign`)
        .set(stranger)
        .send({ day: 'Tuesday', slot: 'dinner', recipeId: String(recipe._id) }),
      request(app).delete(`/api/mealplans/${planId}`).set(stranger),
      request(app)
        .post('/api/grocery/generate')
        .set(stranger)
        .send({ mealPlanId: planId }),
      request(app).get(`/api/grocery/${listId}`).set(stranger),
      request(app)
        .patch(`/api/grocery/${listId}/items`)
        .set(stranger)
        .send({ itemId: item._id ?? item.id, checked: true }),
      request(app).post(`/api/grocery/${listId}/items`).set(stranger).send({ ingredient: 'rice' }),
      request(app).delete(`/api/grocery/${listId}`).set(stranger),
    ];
    for (const attempt of attempts) {
      expect((await attempt).status).toBe(404);
    }

    // List endpoints are scoped to the caller: neither owner's
    // resource appears in the stranger's lists.
    const strangerPlans = await request(app).get('/api/mealplans').set(stranger);
    expect(strangerPlans.status).toBe(200);
    expect(JSON.stringify(strangerPlans.body)).not.toContain(String(planId));
    const strangerLists = await request(app).get('/api/grocery').set(stranger);
    expect(strangerLists.status).toBe(200);
    expect(JSON.stringify(strangerLists.body)).not.toContain(String(listId));

    // The owner's data is untouched by the stranger's attempts.
    const ownerPlan = await request(app).get(`/api/mealplans/${planId}`).set(owner);
    expect(ownerPlan.status).toBe(200);
    expect(ownerPlan.body.plan.name).toBe('Owner week');
    const ownerList = await request(app).get(`/api/grocery/${listId}`).set(owner);
    expect(ownerList.status).toBe(200);
    expect(ownerList.body.list.items[0].checked).toBe(false);
  });
});
