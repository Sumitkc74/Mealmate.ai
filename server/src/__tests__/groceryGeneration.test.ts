import mongoose, { Types } from 'mongoose';
import { connectReplicaSetDB, clearDB, disconnectReplicaSetDB } from '../test/db';
import { GroceryList, type IGroceryItem } from '../models/GroceryList';
import {
  consolidateDuplicateGroceryLists,
  ensureGroceryListIndexes,
  upsertGeneratedGroceryList,
} from '../services/groceryGeneration';

const userId = new Types.ObjectId();
const mealPlanId = new Types.ObjectId();
const recipeId = new Types.ObjectId();

function freshItems(): IGroceryItem[] {
  return [
    {
      ingredient: 'tomato',
      quantity: 2,
      category: 'produce',
      checked: false,
      portions: 1,
      plannedPortions: 1,
      manualExtraPortions: 0,
      portionAmounts: [{ quantity: 2 }],
      sources: [{ recipe: recipeId, title: 'Soup', quantity: 2 }],
    },
  ];
}

function generate() {
  return upsertGeneratedGroceryList({
    userId: String(userId),
    mealPlanId,
    name: 'Groceries',
    freshItems: freshItems(),
    pantry: [],
  });
}

beforeAll(async () => {
  await connectReplicaSetDB();
  await GroceryList.syncIndexes();
});
afterEach(async () => {
  await clearDB();
});
afterAll(async () => {
  await disconnectReplicaSetDB();
});

describe('generated grocery list uniqueness', () => {
  it('concurrent generates create exactly one list', async () => {
    const results = await Promise.all([generate(), generate(), generate()]);
    expect(await GroceryList.countDocuments({ user: userId, mealPlan: mealPlanId })).toBe(1);
    expect(new Set(results.map((r) => String(r.list._id))).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
  });

  it('unique index rejects a second generated list but allows manual lists', async () => {
    await generate();
    await expect(
      GroceryList.create({ user: userId, mealPlan: mealPlanId, items: [] })
    ).rejects.toThrow(/E11000/);
    await GroceryList.create({ user: userId, items: [] });
    await GroceryList.create({ user: userId, items: [] });
    expect(await GroceryList.countDocuments({ user: userId })).toBe(3);
  });

  it('consolidates pre-index duplicates into the oldest list', async () => {
    // Simulate pre-index data: drop the unique index, insert dupes.
    await GroceryList.collection.dropIndex('unique_generated_list_per_plan');
    try {
      const oldest = await GroceryList.create({
        user: userId,
        mealPlan: mealPlanId,
        items: [
          {
            ingredient: 'tomato',
            category: 'produce',
            checked: false,
            sources: [{ recipe: recipeId, title: 'Soup' }],
          },
          { ingredient: 'soap', category: 'other', checked: false },
        ],
      });
      await GroceryList.create({
        user: userId,
        mealPlan: mealPlanId,
        items: [
          {
            ingredient: 'tomato',
            category: 'produce',
            checked: true,
            sources: [{ recipe: recipeId, title: 'Soup' }],
          },
          { ingredient: 'soap', category: 'other', checked: false },
          { ingredient: 'rice', category: 'pantry', checked: false },
        ],
      });
      expect(await consolidateDuplicateGroceryLists()).toBe(1);
      const lists = await GroceryList.find({ user: userId, mealPlan: mealPlanId });
      expect(lists).toHaveLength(1);
      expect(String(lists[0]!._id)).toBe(String(oldest._id));
      const byName = new Map(lists[0]!.items.map((i) => [i.ingredient, i]));
      expect([...byName.keys()].sort()).toEqual(['rice', 'soap', 'tomato']);
      // Checked state from the duplicate copy survives the fold.
      expect(byName.get('tomato')!.checked).toBe(true);
    } finally {
      await ensureGroceryListIndexes();
    }
    // Index rebuilt: a fresh duplicate is rejected again.
    await expect(
      GroceryList.create({ user: userId, mealPlan: mealPlanId, items: [] })
    ).rejects.toThrow(/E11000/);
  });

  it('regeneration folds duplicates and preserves manual items', async () => {
    await GroceryList.collection.dropIndex('unique_generated_list_per_plan');
    try {
      const oldest = await GroceryList.create({
        user: userId,
        mealPlan: mealPlanId,
        items: [{ ingredient: 'soap', category: 'other', checked: true }],
      });
      await GroceryList.create({
        user: userId,
        mealPlan: mealPlanId,
        items: [{ ingredient: 'rice', category: 'pantry', checked: false }],
      });
      const { list, created } = await generate();
      expect(created).toBe(false);
      expect(String(list._id)).toBe(String(oldest._id));
      expect(await GroceryList.countDocuments({ user: userId, mealPlan: mealPlanId })).toBe(1);
      expect(list.items.map((i) => i.ingredient).sort()).toEqual(['rice', 'soap', 'tomato']);
    } finally {
      await ensureGroceryListIndexes();
    }
  });
});

describe('regeneration version check', () => {
  it('an edit landing mid-regeneration is re-merged, not overwritten', async () => {
    const { list } = await generate();
    const original = GroceryList.findOneAndUpdate.bind(GroceryList);
    // Inject a concurrent edit (another tab: manual item added,
    // generated line checked, __v bumped by those writers) between
    // regeneration's read/merge and its replace.
    const spy = jest.spyOn(GroceryList, 'findOneAndUpdate').mockImplementationOnce((async (
      ...args: unknown[]
    ) => {
      await GroceryList.updateOne(
        { _id: list._id },
        {
          $push: {
            items: { ingredient: 'soap', category: 'other', checked: true },
          },
          $inc: { __v: 1 },
        }
      );
      await GroceryList.updateOne(
        { _id: list._id, 'items.ingredient': 'tomato' },
        { $set: { 'items.$.checked': true }, $inc: { __v: 1 } }
      );
      return (original as (...a: unknown[]) => unknown)(...args);
    }) as never);
    try {
      const { list: regenerated, created } = await generate();
      expect(created).toBe(false);
      const byName = new Map(regenerated.items.map((i) => [i.ingredient, i]));
      // Both concurrent edits survive the regeneration.
      expect(byName.get('soap')?.checked).toBe(true);
      expect(byName.get('tomato')?.checked).toBe(true);
      expect(await GroceryList.countDocuments({ user: userId, mealPlan: mealPlanId })).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('mongoose connection', () => {
  it('is connected', () => {
    expect(mongoose.connection.readyState).toBe(1);
  });
});

describe('stale plan snapshot guard', () => {
  it('refuses a regen from an older plan version than stored', async () => {
    const first = await upsertGeneratedGroceryList({
      userId: String(userId),
      mealPlanId,
      name: 'Groceries',
      freshItems: freshItems(),
      pantry: [],
      sourceMealPlanVersion: 5,
    });
    expect(first.list.sourceMealPlanVersion).toBe(5);
    await expect(
      upsertGeneratedGroceryList({
        userId: String(userId),
        mealPlanId,
        name: 'Groceries',
        freshItems: freshItems(),
        pantry: [],
        sourceMealPlanVersion: 3,
      })
    ).rejects.toMatchObject({ statusCode: 409 });
    const stored = await GroceryList.findById(first.list._id).lean();
    expect(stored?.sourceMealPlanVersion).toBe(5);
  });
});
