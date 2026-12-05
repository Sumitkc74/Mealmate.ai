import { GroceryList } from '../models/GroceryList';
import { Types } from 'mongoose';
import { MealPlan } from '../models/MealPlan';
import { User } from '../models/User';
import { AppError } from '../utils/AppError';
import { asyncHandler } from '../utils/asyncHandler';
import { broadcastGrocery } from '../services/realtime';
import {
  aggregateGroceryItems,
  canonicalIngredientName,
  categorize,
  collectRecipesFromPlan,
} from '../utils/groceryAggregator';
import type { IGroceryItem } from '../models/GroceryList';
import type {
  AddGroceryItemInput,
  GenerateFromPlanInput,
  SetAllGroceryItemsCheckedInput,
  UpdateGroceryItemInput,
} from '../validators/grocerySchemas';

export const listGroceryLists = asyncHandler(async (req, res) => {
  if (!req.user) throw AppError.unauthorized();
  const query = req.query as Record<string, string | undefined>;
  const page = Math.max(1, parseInt(String(query.page || '1'), 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(String(query.limit || '20'), 10) || 20));
  const skip = (page - 1) * limit;

  const [lists, total] = await Promise.all([
    GroceryList.find({ user: req.user.sub }).sort({ createdAt: -1 }).skip(skip).limit(limit),
    GroceryList.countDocuments({ user: req.user.sub }),
  ]);

  res.json({
    success: true,
    items: lists,
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit),
  });
});

export const getGroceryList = asyncHandler<{ id: string }>(async (req, res) => {
  if (!req.user) throw AppError.unauthorized();
  const list = await GroceryList.findOne({ _id: req.params.id, user: req.user.sub });
  if (!list) throw AppError.notFound('Grocery list not found');
  res.json({ success: true, list });
});

export const generateFromPlan = asyncHandler<unknown, unknown, GenerateFromPlanInput>(
  async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const { mealPlanId, name, usePantry, excludePantry } = req.body;

    const plan = await MealPlan.findOne({ _id: mealPlanId, user: req.user.sub }).populate(
      'days.breakfast days.lunch days.dinner days.snacks',
      'ingredients servings title'
    );
    if (!plan) throw AppError.notFound('Meal plan not found');

    const user = usePantry || excludePantry ? await User.findById(req.user.sub) : null;
    const pantry = user?.pantry?.map((p) => ({ ingredient: p.ingredient })) ?? [];

    const recipes = collectRecipesFromPlan(
      plan.days as unknown as Parameters<typeof collectRecipesFromPlan>[0]
    );
    const freshItems = aggregateGroceryItems(recipes, { pantry });

    // One generated list per meal plan: regenerating updates the existing
    // list instead of creating a duplicate. Checked state carries over
    // for items that still exist (matched by ingredient + recipe), manual
    // items (no recipe sources) are preserved, and any older duplicate
    // lists for this plan are folded in and removed.
    // Oldest first: the original list is the one reused (its id/link
    // stays valid); newer duplicates are folded into it and removed.
    const existingLists = await GroceryList.find({
      user: req.user.sub,
      mealPlan: plan._id,
    }).sort({ createdAt: 1 });

    if (existingLists.length === 0) {
      const list = await GroceryList.create({
        user: req.user.sub,
        mealPlan: plan._id,
        name: name ?? `Groceries for week of ${plan.weekStartDate.toISOString().slice(0, 10)}`,
        items: freshItems,
      });
      res.status(201).json({ success: true, list });
      return;
    }

    const previousItems = existingLists.flatMap((l) =>
      l.items.map((i) => (i as unknown as { toObject(): IGroceryItem }).toObject())
    );
    // Checked state matches by ingredient + recipe: chicken (Thukpa)
    // checked must not check chicken (Momo).
    const itemKey = (i: IGroceryItem) =>
      `${canonicalIngredientName(i.ingredient)}::${(i.sources?.[0]?.title ?? '').toLowerCase()}`;
    const checkedKeys = new Set(previousItems.filter((i) => i.checked).map(itemKey));
    const prevByKey = new Map(previousItems.map((i) => [itemKey(i), i]));
    const items: IGroceryItem[] = freshItems.map((item) => {
      const next: IGroceryItem = { ...item, checked: checkedKeys.has(itemKey(item)) };
      // Keep extra portions the user added beyond the planned count.
      const prevPortions = prevByKey.get(itemKey(item))?.portions ?? 1;
      if (prevPortions > (next.portions ?? 1)) {
        const primary = [...(next.portionAmounts ?? [])].sort(
          (a, b) => b.quantity - a.quantity
        )[0];
        next.portions = prevPortions;
        if (primary) {
          next.quantity = primary.quantity * prevPortions;
          next.unit = primary.unit;
        }
      }
      return next;
    });
    const seenManual = new Set<string>();
    for (const prev of previousItems) {
      if (prev.sources && prev.sources.length > 0) continue; // generated, regenerated above
      const key = itemKey(prev);
      if (seenManual.has(key)) continue;
      seenManual.add(key);
      items.push(prev);
    }

    const [list, ...duplicates] = existingLists as [typeof existingLists[number], ...typeof existingLists];
    list.items = items as unknown as typeof list.items;
    if (name) list.name = name;
    list.generatedAt = new Date();
    await list.save();
    if (duplicates.length > 0) {
      await GroceryList.deleteMany({ _id: { $in: duplicates.map((d) => d._id) } });
    }

    broadcastGrocery({
      type: 'grocery:updated',
      listId: list._id.toString(),
      payload: list,
      actorId: req.user.sub,
    });
    res.status(200).json({ success: true, list });
  }
);

export const addGroceryItem = asyncHandler<{ id: string }, unknown, AddGroceryItemInput>(
  async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const list = await GroceryList.findOne({ _id: req.params.id, user: req.user.sub });
    if (!list) throw AppError.notFound('Grocery list not found');
    const ingredient = canonicalIngredientName(req.body.ingredient);
    if (!ingredient) throw AppError.badRequest('Ingredient is required');
    // A manual duplicate is not silently merged: the client prompts
    // "already there, add another portion?" before calling this, and a
    // direct duplicate call gets the existing line back with a 409.
    const existing = list.items.find(
      (i) =>
        canonicalIngredientName(i.ingredient) === ingredient &&
        (!i.sources || i.sources.length === 0)
    );
    if (existing) {
      res.status(409).json({
        success: false,
        message: 'This is already in your grocery list.',
        existingItem: existing,
      });
      return;
    }
    const quantity = req.body.quantity;
    const unit = req.body.unit?.toLowerCase() || undefined;
    list.items.push({
      ingredient,
      quantity,
      unit,
      portions: 1,
      portionAmounts:
        quantity !== undefined ? [{ quantity, unit }] : undefined,
      category: req.body.category ?? categorize(ingredient),
      checked: false,
    } as (typeof list.items)[number]);
    await list.save();
    broadcastGrocery({
      type: 'grocery:updated',
      listId: list._id.toString(),
      payload: list,
      actorId: req.user.sub,
    });
    res.status(201).json({ success: true, list });
  }
);

export const updateGroceryItem = asyncHandler<{ id: string }, unknown, UpdateGroceryItemInput>(
  async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const { itemId, ...patch } = req.body;

    // Portions change scales quantity from the per-portion amounts
    // (server-side, so "add another portion" / "keep one portion" math
    // is exact even for multi-unit lines).
    if (patch.portions !== undefined) {
      const doc = await GroceryList.findOne({ _id: req.params.id, user: req.user.sub });
      const item = doc?.items.find(
        (i) => (i as unknown as { _id?: Types.ObjectId })._id?.toString() === itemId
      );
      if (!doc || !item) throw AppError.notFound('Grocery list or item not found');
      const oldPortions = item.portions ?? 1;
      if (!item.portionAmounts || item.portionAmounts.length === 0) {
        item.portionAmounts =
          item.quantity !== undefined
            ? [{ quantity: item.quantity / oldPortions, unit: item.unit }]
            : undefined;
      }
      item.portions = patch.portions;
      const primary = [...(item.portionAmounts ?? [])].sort(
        (a, b) => b.quantity - a.quantity
      )[0];
      if (primary) {
        item.quantity = primary.quantity * patch.portions;
        item.unit = primary.unit;
      }
      if (patch.checked !== undefined) item.checked = patch.checked;
      if (patch.category !== undefined) item.category = patch.category;
      await doc.save();
      broadcastGrocery({
        type: 'grocery:updated',
        listId: doc._id.toString(),
        payload: doc,
        actorId: req.user.sub,
      });
      res.json({ success: true, list: doc });
      return;
    }

    const setFields: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(patch)) {
      if (val !== undefined) {
        setFields[`items.$.${key}`] = val;
      }
    }

    const list = await GroceryList.findOneAndUpdate(
      {
        _id: req.params.id,
        user: req.user.sub,
        'items._id': new Types.ObjectId(itemId),
      },
      { $set: setFields },
      { new: true }
    );
    if (!list) throw AppError.notFound('Grocery list or item not found');

    broadcastGrocery({
      type: 'grocery:updated',
      listId: list._id.toString(),
      payload: list,
      actorId: req.user.sub,
    });

    res.json({ success: true, list });
  }
);

export const setAllGroceryItemsChecked = asyncHandler<
  { id: string },
  unknown,
  SetAllGroceryItemsCheckedInput
>(async (req, res) => {
  if (!req.user) throw AppError.unauthorized();
  const list = await GroceryList.findOneAndUpdate(
    { _id: req.params.id, user: req.user.sub },
    { $set: { 'items.$[].checked': req.body.checked } },
    { new: true }
  );
  if (!list) throw AppError.notFound('Grocery list not found');

  broadcastGrocery({
    type: 'grocery:updated',
    listId: list._id.toString(),
    payload: list,
    actorId: req.user.sub,
  });

  res.json({ success: true, list });
});

export const deleteGroceryList = asyncHandler<{ id: string }>(async (req, res) => {
  if (!req.user) throw AppError.unauthorized();
  const result = await GroceryList.deleteOne({ _id: req.params.id, user: req.user.sub });
  if (result.deletedCount === 0) throw AppError.notFound('Grocery list not found');

  broadcastGrocery({
    type: 'grocery:deleted',
    listId: req.params.id,
    actorId: req.user.sub,
  });

  res.json({ success: true, message: 'Grocery list deleted' });
});

export const transferCheckedToPantry = asyncHandler<{ id: string }>(async (req, res) => {
  if (!req.user) throw AppError.unauthorized();
  const list = await GroceryList.findOne({ _id: req.params.id, user: req.user.sub });
  if (!list) throw AppError.notFound('Grocery list not found');

  const checkedItems = list.items.filter((it) => it.checked);
  if (checkedItems.length === 0) {
    res.json({ success: true, message: 'No checked items to transfer', count: 0, pantry: [] });
    return;
  }

  // Shelf-life estimates by category in days
  const SHELF_LIFE_DAYS: Record<string, number> = {
    produce: 5,
    dairy: 7,
    meat: 3,
    seafood: 2,
    bakery: 5,
    frozen: 180,
    pantry: 90,
    beverages: 30,
    snacks: 60,
    spices: 365,
    other: 14,
  };

  const user = await User.findById(req.user.sub);
  if (!user) throw AppError.notFound('User not found');

  const existingPantry = user.pantry || [];
  const now = new Date();

  for (const item of checkedItems) {
    const days = SHELF_LIFE_DAYS[item.category] ?? 14;
    const expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    existingPantry.push({
      ingredient: item.ingredient,
      quantity: item.quantity ? String(item.quantity) : undefined,
      unit: item.unit,
      addedAt: now,
      expiresAt,
      category: item.category,
    });
  }

  user.pantry = existingPantry;
  await user.save();

  // Remove the checked items from grocery list
  list.items = list.items.filter((it) => !it.checked) as unknown as typeof list.items;
  await list.save();

  broadcastGrocery({
    type: 'grocery:updated',
    listId: list._id.toString(),
    payload: list,
    actorId: req.user.sub,
  });

  res.json({
    success: true,
    message: `Transferred ${checkedItems.length} items to pantry with shelf-life tracking`,
    count: checkedItems.length,
    pantry: user.pantry,
    list,
  });
});

