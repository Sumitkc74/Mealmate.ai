import { Types } from 'mongoose';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { Recipe } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';
import { User } from '../models/User';
import { applyChatActions, resolveRecipe, saveGeneratedRecipe } from '../services/chatActions';
import { findAllergyConflict } from '../utils/allergens';

describe('chatActions', () => {
  beforeAll(async () => {
    await connectInMemoryDB();
    await Recipe.syncIndexes();
  });

  afterEach(async () => {
    await clearDB();
  });

  afterAll(async () => {
    await disconnectInMemoryDB();
  });

  it('returns null when no recipe title matches the requested dish closely', async () => {
    await Recipe.create({
      title: 'Turkey Burger',
      ingredients: [{ name: 'turkey', quantity: 200, unit: 'g' }],
      instructions: ['cook'],
      prepTime: 10,
      cookTime: 15,
      servings: 2,
      nutrition: { calories: 450 },
      difficulty: 'easy',
    });

    const result = await resolveRecipe('hamburger');
    expect(result).toBeNull();
  });

  it('matches an exact recipe title when it exists', async () => {
    await Recipe.create({
      title: 'Hamburger',
      ingredients: [{ name: 'beef', quantity: 200, unit: 'g' }],
      instructions: ['cook'],
      prepTime: 10,
      cookTime: 15,
      servings: 2,
      nutrition: { calories: 500 },
      difficulty: 'easy',
    });

    const result = await resolveRecipe('hamburger');
    expect(result).not.toBeNull();
    expect(result?.title).toBe('Hamburger');
  });

  it('preserves the requested dish name when saving a generated recipe', async () => {
    const saved = await saveGeneratedRecipe(
      '507f191e810c19729de860ea',
      {
        title: 'Lean Turkey Burger',
        description: 'A healthier turkey burger.',
        cuisine: 'american',
        tags: ['dinner'],
        ingredients: [{ name: 'turkey', quantity: 200, unit: 'g' }],
        instructions: ['mix', 'cook'],
        prep_time: 10,
        cook_time: 15,
        servings: 2,
        nutrition: {
          calories: 420,
          protein: 28,
          carbs: 30,
          fat: 18,
          fiber: 2,
          sugar: 3,
          sodium: 520,
        },
        difficulty: 'easy',
        source: 'ai-generated',
        image_url: 'https://example.com/images/turkey-burger.jpg',
      },
      'hamburger'
    );

    expect(saved).not.toBeNull();
    expect(saved?.title).toBe('Hamburger');
    // The stored imageUrl is the remote URL, not a local cache path: the
    // server disk is only a cache, never persistent storage.
    expect(saved?.imageUrl).toBe('https://example.com/images/turkey-burger.jpg');
  });

  it('stores the gatekeeper verification record on a generated save', async () => {
    const saved = await saveGeneratedRecipe('507f191e810c19729de860ea', {
      title: 'Grilled Chicken Salad',
      description: 'A fresh salad.',
      cuisine: 'american',
      tags: ['dinner'],
      ingredients: [
        { name: 'chicken', quantity: 200, unit: 'g' },
        { name: 'lettuce', quantity: 100, unit: 'g' },
        { name: 'tomato', quantity: 1, unit: 'piece' },
      ],
      instructions: ['grill the chicken', 'toss with lettuce and tomato'],
      prep_time: 10,
      cook_time: 15,
      servings: 2,
      nutrition: {
        calories: 350,
        protein: 30,
        carbs: 10,
        fat: 12,
        fiber: 3,
        sugar: 4,
        sodium: 400,
      },
      difficulty: 'easy',
      source: 'ai-generated',
      image_url: 'https://example.com/images/chicken-salad.jpg',
    });

    expect(saved).not.toBeNull();
    expect(saved?.verification).toBeDefined();
    expect(typeof saved?.verification?.score).toBe('number');
    expect(['verified', 'needs_review']).toContain(saved?.verification?.verdict);
    expect(saved?.verification?.checkedAt).toBeInstanceOf(Date);
    // needs_review publishes tagged, same as the create path.
    if (saved?.verification?.verdict === 'needs_review') {
      expect(saved?.tags).toContain('needs-review');
    }
    const stored = await Recipe.findById(saved?._id).lean();
    expect(stored?.verification?.verdict).toBe(saved?.verification?.verdict);
  });

  it('does not persist a generated recipe the gatekeeper rejects', async () => {
    const saved = await saveGeneratedRecipe('507f191e810c19729de860ea', {
      title: 'Bleach Soup',
      description: 'Not food.',
      cuisine: 'american',
      tags: ['dinner'],
      ingredients: [{ name: 'bleach', quantity: 100, unit: 'ml' }],
      instructions: ['boil the bleach'],
      prep_time: 5,
      cook_time: 10,
      servings: 1,
      nutrition: { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, sugar: 0, sodium: 0 },
      difficulty: 'easy',
      source: 'ai-generated',
      image_url: 'https://example.com/images/bleach-soup.jpg',
    });

    // Same outcome as a rejected create: nothing is saved.
    expect(saved).toBeNull();
    expect(await Recipe.countDocuments({ title: 'Bleach Soup' })).toBe(0);
  });

  it('does not reuse an imageless allergen slug match on AI save', async () => {
    const existing = await Recipe.create({
      title: 'Creamy Rice',
      slug: 'creamy-rice',
      ingredients: [{ name: 'rice' }, { name: 'cheddar cheese' }],
      instructions: ['cook'],
      prepTime: 5,
      cookTime: 5,
      servings: 1,
      difficulty: 'easy',
    });
    const saved = await saveGeneratedRecipe(
      '507f191e810c19729de860ea',
      {
        title: 'Creamy Rice',
        description: 'Coconut version.',
        cuisine: 'thai',
        tags: ['dinner'],
        ingredients: [{ name: 'rice' }, { name: 'coconut milk' }],
        instructions: ['cook the rice in coconut milk'],
        prep_time: 5,
        cook_time: 10,
        servings: 2,
        nutrition: { calories: 300 },
        difficulty: 'easy',
        source: 'ai-generated',
        image_url: 'https://example.com/images/creamy-rice.jpg',
      },
      undefined,
      ['dairy']
    );
    expect(saved).not.toBeNull();
    expect(String(saved?._id)).not.toBe(String(existing._id));
    expect(saved?.slug).toBe('creamy-rice-2');
    expect(saved?.imageUrl).toBe('https://example.com/images/creamy-rice.jpg');
  });

  it('does not persist a generated recipe conflicting with caller allergies', async () => {
    const saved = await saveGeneratedRecipe(
      '507f191e810c19729de860ea',
      {
        title: 'Cheese Rice',
        description: 'Cheesy.',
        tags: ['dinner'],
        nutrition: { calories: 400 },
        ingredients: [{ name: 'rice' }, { name: 'mozzarella' }],
        instructions: ['cook'],
        prep_time: 5,
        cook_time: 10,
        servings: 2,
        difficulty: 'easy',
        source: 'ai-generated',
        image_url: 'https://example.com/images/cheese-rice.jpg',
      },
      undefined,
      ['dairy']
    );
    expect(saved).toBeNull();
    expect(await Recipe.countDocuments({ title: 'Cheese Rice' })).toBe(0);
  });

  describe('allergy screening on add_to_plan', () => {
    const userId = '507f191e810c19729de860ea';
    const ctx = { dietaryPreferences: [], allergies: ['dairy'] };

    it('refuses a library recipe whose ingredients violate a saved dairy allergy and leaves the plan untouched', async () => {
      await Recipe.create({
        title: 'Creamy Butter Pasta',
        ingredients: [
          { name: 'pasta', quantity: 200, unit: 'g' },
          { name: 'butter', quantity: 50, unit: 'g' },
          { name: 'milk', quantity: 100, unit: 'ml' },
        ],
        instructions: ['cook'],
        prepTime: 10,
        cookTime: 15,
        servings: 2,
        nutrition: { calories: 600 },
        difficulty: 'easy',
      });

      const results = await applyChatActions(userId, ctx, [
        { type: 'add_to_plan', recipe_query: 'Creamy Butter Pasta', day: 'Monday', slot: 'lunch' },
      ]);
      expect(results).toHaveLength(1);
      const result = results[0]!;

      expect(result.status).toBe('allergy_conflict');
      expect(result.message).toContain('butter');
      expect(result.message).toContain('dairy');
      expect(await MealPlan.countDocuments({ user: new Types.ObjectId(userId) })).toBe(0);
    });

    it('still adds a safe library recipe for a user with allergies', async () => {
      const recipe = await Recipe.create({
        title: 'Grilled Chicken Salad',
        ingredients: [
          { name: 'chicken', quantity: 200, unit: 'g' },
          { name: 'lettuce', quantity: 100, unit: 'g' },
        ],
        instructions: ['grill', 'toss'],
        prepTime: 10,
        cookTime: 15,
        servings: 2,
        nutrition: { calories: 350 },
        difficulty: 'easy',
      });

      const results = await applyChatActions(userId, ctx, [
        {
          type: 'add_to_plan',
          recipe_query: 'Grilled Chicken Salad',
          day: 'Monday',
          slot: 'lunch',
        },
      ]);
      expect(results).toHaveLength(1);
      const result = results[0]!;

      expect(result.status).toBe('applied');
      const plan = await MealPlan.findOne({ user: new Types.ObjectId(userId) });
      expect(plan).not.toBeNull();
      expect((plan?.days.find((d) => d.day === 'Monday')?.lunch ?? []).map(String)).toEqual([
        String(recipe._id),
      ]);
    });

    it('does not treat eggplant as an egg allergy conflict (whole-word matching)', () => {
      expect(findAllergyConflict(['eggplant', 'olive oil'], ['eggs'])).toBeNull();
      expect(findAllergyConflict(['parmesan cheese'], ['dairy'])?.ingredient).toBe(
        'parmesan cheese'
      );
    });
  });
});

describe('chat concurrency and stale allergy snapshot', () => {
  beforeAll(async () => {
    await connectInMemoryDB();
    await Recipe.syncIndexes();
  });
  afterEach(async () => {
    await clearDB();
  });
  afterAll(async () => {
    await disconnectInMemoryDB();
  });
  const gen = {
    title: 'Race Soup',
    description: 'Soup.',
    tags: ['dinner'],
    ingredients: [{ name: 'tomato', quantity: 2, unit: 'cups' }],
    instructions: ['boil'],
    prep_time: 5,
    cook_time: 10,
    servings: 2,
    nutrition: { calories: 200 },
    difficulty: 'easy' as const,
    source: 'ai-generated',
    image_url: 'https://example.com/images/race-soup.jpg',
  };

  it('concurrent generated saves return the same existing recipe', async () => {
    const [a, b] = await Promise.all([
      saveGeneratedRecipe('507f191e810c19729de860ea', { ...gen }),
      saveGeneratedRecipe('507f191e810c19729de860ea', { ...gen }),
    ]);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(String(a?._id)).toBe(String(b?._id));
    expect(await Recipe.countDocuments({ normalizedTitle: 'race-soup' })).toBe(1);
  });

  it('re-reads allergies instead of trusting a stale ctx snapshot', async () => {
    const user = await User.create({
      name: 'Allergic',
      email: 'allergic@example.com',
      password: 'longpass123',
      allergies: ['dairy'],
    });
    await Recipe.create({
      title: 'Cheesy Pasta',
      ingredients: [{ name: 'pasta' }, { name: 'cheddar cheese' }],
      instructions: ['cook'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      difficulty: 'easy',
    });
    const results = await applyChatActions(
      String(user._id),
      { dietaryPreferences: [], allergies: [] },
      [{ type: 'add_to_plan', recipe_query: 'Cheesy Pasta', day: 'Monday', slot: 'dinner' }]
    );
    expect(results[0]?.status).toBe('allergy_conflict');
    expect(await MealPlan.countDocuments({ user: user._id })).toBe(0);
  });

  it('concurrent chat assigns both land without VersionError', async () => {
    const user = await User.create({
      name: 'Planner',
      email: 'planner@example.com',
      password: 'longpass123',
    });
    await Recipe.create({
      title: 'Chat Soup',
      ingredients: [{ name: 'tomato' }],
      instructions: ['boil'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      difficulty: 'easy',
    });
    await Recipe.create({
      title: 'Chat Salad',
      ingredients: [{ name: 'lettuce' }],
      instructions: ['toss'],
      prepTime: 5,
      cookTime: 0,
      servings: 2,
      difficulty: 'easy',
    });
    const ctx = { dietaryPreferences: [], allergies: [] };
    const [a, b] = await Promise.all([
      applyChatActions(String(user._id), ctx, [
        { type: 'add_to_plan', recipe_query: 'Chat Soup', day: 'Monday', slot: 'lunch' },
      ]),
      applyChatActions(String(user._id), ctx, [
        { type: 'add_to_plan', recipe_query: 'Chat Salad', day: 'Monday', slot: 'dinner' },
      ]),
    ]);
    expect(a[0]?.status).toBe('applied');
    expect(b[0]?.status).toBe('applied');
    const plans = await MealPlan.find({ user: user._id }).lean();
    expect(plans).toHaveLength(1);
    const monday = plans[0]?.days.filter((d) => d.day === 'Monday') ?? [];
    expect(monday).toHaveLength(1);
    expect(monday[0]?.lunch).toHaveLength(1);
    expect(monday[0]?.dinner).toHaveLength(1);
  });

  it('uses the client weekStart (normalized to Monday) for week identity', async () => {
    const user = await User.create({
      name: 'Week Planner',
      email: 'weekplanner@example.com',
      password: 'longpass123',
    });
    await Recipe.create({
      title: 'Week Soup',
      ingredients: [{ name: 'tomato' }],
      instructions: ['boil'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      difficulty: 'easy',
    });
    const results = await applyChatActions(
      String(user._id),
      {
        dietaryPreferences: [],
        allergies: [],
        timezone: 'America/Los_Angeles',
        // A Wednesday: normalized to that week's Monday.
        weekStartDate: '2026-04-08',
      },
      [{ type: 'add_to_plan', recipe_query: 'Week Soup', day: 'Monday', slot: 'lunch' }]
    );
    expect(results[0]?.status).toBe('applied');
    expect(results[0]?.weekStartDate).toBe('2026-04-06T00:00:00.000Z');
    const plans = await MealPlan.find({ user: user._id }).lean();
    expect(plans).toHaveLength(1);
    expect(plans[0]?.weekStartDate.toISOString()).toBe('2026-04-06T00:00:00.000Z');
  });
});
