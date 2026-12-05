import { GroceryList } from '../models/GroceryList';
import mongoose, { Types } from 'mongoose';
import { MealPlan } from '../models/MealPlan';
import { User } from '../models/User';
import { AppError } from '../utils/AppError';
import { asyncHandler } from '../utils/asyncHandler';
import { broadcastGrocery } from '../services/realtime';
import {
  aggregateGroceryItems,
  assessItemsPantry,
  canonicalIngredientName,
  categorize,
  collectRecipesFromPlan,
  createPantryAssessor,
  manualItemSignature,
  mergeRegeneratedItems,
  normalizeUnit,
  pickPrimaryAmount,
  planPantryTransfer,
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
    // Full pantry entries: badge matching is quantity/expiry-aware.
    const pantry = user?.pantry ?? [];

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

    // Previous state: the reused (oldest) list in full, plus generated
    // lines from duplicate lists being folded in. Manual lines from a
    // duplicate list that exactly clone one in the reused list are the
    // same line twice, not an intentional separate line, so they fold.
    const [reusedList, ...duplicateLists] = existingLists;
    const reusedItems = (reusedList?.items ?? []).map((i) =>
      (i as unknown as { toObject(): IGroceryItem }).toObject()
    );
    const reusedManualSignatures = new Set(
      reusedItems
        .filter((i) => !i.sources || i.sources.length === 0)
        .map(manualItemSignature)
    );
    const previousItems: IGroceryItem[] = [
      ...reusedItems,
      ...duplicateLists.flatMap((l) =>
        l.items
          .map((i) => (i as unknown as { toObject(): IGroceryItem }).toObject())
          .filter(
            (i) =>
              (i.sources && i.sources.length > 0) ||
              !reusedManualSignatures.has(manualItemSignature(i))
          )
      ),
    ];
    // Planned portions win on regeneration; tracked manual extras and
    // unchanged checked state carry over (see mergeRegeneratedItems).
    const items = mergeRegeneratedItems(freshItems, previousItems, pantry);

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
    // A duplicate manual add is its own line with the entered quantity
    // honoured exactly. The client prompts first ("add another portion /
    // add as its own item / keep planned portions"), so reaching here is
    // an explicit choice — never silently merge or discard the quantity.
    const normalized =
      req.body.quantity !== undefined
        ? normalizeUnit(req.body.quantity, req.body.unit)
        : null;
    const quantity = normalized?.quantity ?? req.body.quantity;
    const unit = normalized?.unit || undefined;
    // Manual lines get the same pantry badge check as generated ones.
    const user = await User.findById(req.user.sub);
    const assessment = createPantryAssessor(user?.pantry ?? [])(
      ingredient,
      quantity !== undefined ? [{ quantity, unit }] : []
    );
    list.items.push({
      ingredient,
      quantity,
      unit,
      portions: 1,
      plannedPortions: 0,
      manualExtraPortions: 1,
      portionAmounts:
        quantity !== undefined ? [{ quantity, unit }] : undefined,
      category: req.body.category ?? categorize(ingredient),
      checked: false,
      inPantry: assessment.inPantry,
      pantryStatus: assessment.pantryStatus,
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
    // (server-side, so "add another portion" math is exact even for
    // multi-unit lines).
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
      // Planned portions are a floor: a portions patch can add manual
      // extras but never reset a line below what the plan calls for.
      // Legacy generated lines have no plannedPortions yet — treat the
      // current total as the planned baseline for this patch.
      const planned =
        item.plannedPortions ??
        (item.sources && item.sources.length > 0 ? oldPortions : 0);
      const portions = Math.max(patch.portions, planned, 1);
      item.plannedPortions = planned;
      item.manualExtraPortions = Math.max(0, portions - planned);
      item.portions = portions;
      const primary = pickPrimaryAmount(item.portionAmounts);
      if (primary) {
        item.quantity = primary.quantity * portions;
        item.unit = primary.unit;
      }
      // The amount to buy changed, so a checked tick no longer applies
      // unless the caller explicitly sets checked in the same patch.
      if (patch.checked !== undefined) item.checked = patch.checked;
      else if (portions !== oldPortions) item.checked = false;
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
  const list = await GroceryList.findOne({ _id: req.params.id, user: req.user.sub });
  if (!list) throw AppError.notFound('Grocery list not found');
  // Select-all checks only what still needs buying: lines the pantry
  // already covers (assessed against current stock, not the stored
  // badge) stay unchecked so they cannot be re-transferred as duplicates.
  // Deselect-all unchecks everything.
  const user = await User.findById(req.user.sub);
  const plainItems = list.items.map((i) =>
    (i as unknown as { toObject(): IGroceryItem }).toObject()
  );
  const assessed = assessItemsPantry(plainItems, user?.pantry ?? []);
  list.items = assessed.map((item) => ({
    ...item,
    checked: req.body.checked ? !item.inPantry : false,
  })) as unknown as typeof list.items;
  await list.save();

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

  // Pantry and grocery list commit together or not at all: saving
  // the pantry first and failing on the list would report failure
  // with inventory already changed and the lines still on the list.
  // Reads happen inside the transaction so the plan is computed
  // from the state that actually commits.
  const session = await mongoose.startSession();
  let list: InstanceType<typeof GroceryList> | undefined;
  let user: InstanceType<typeof User> | undefined;
  let plan: ReturnType<typeof planPantryTransfer> | undefined;
  try {
    await session.withTransaction(async () => {
      list = (await GroceryList.findOne({
        _id: req.params.id,
        user: req.user!.sub,
      }).session(session)) ?? undefined;
      if (!list) throw AppError.notFound('Grocery list not found');
      user = (await User.findById(req.user!.sub).session(session)) ?? undefined;
      if (!user) throw AppError.notFound('User not found');

      // All portionAmounts transfer, amounts merge into existing
      // pantry entries by canonical name + unit, and lines the pantry
      // already covers are skipped (no re-transfer duplicates).
      // See planPantryTransfer.
      const plainItems = list.items.map((i) =>
        (i as unknown as { toObject(): IGroceryItem }).toObject()
      );
      plan = planPantryTransfer(plainItems, user.pantry ?? [], SHELF_LIFE_DAYS);
      if (plan.count === 0) return;

      user.pantry = plan.pantry;
      await user.save({ session });

      list.items = plan.remaining as unknown as typeof list.items;
      await list.save({ session });
    });
  } finally {
    await session.endSession();
  }
  if (!list || !user || !plan) throw AppError.notFound('Grocery list not found');
  if (plan.count === 0) {
    res.json({
      success: true,
      message: 'No checked items to transfer',
      count: 0,
      pantry: user.pantry ?? [],
    });
    return;
  }

  broadcastGrocery({
    type: 'grocery:updated',
    listId: list._id.toString(),
    payload: list,
    actorId: req.user.sub,
  });

  res.json({
    success: true,
    message: `Transferred ${plan.count} items to pantry with shelf-life tracking`,
    count: plan.count,
    pantry: user.pantry,
    list,
  });
});

