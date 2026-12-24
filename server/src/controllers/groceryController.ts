import { GroceryList } from '../models/GroceryList';
import mongoose, { Types } from 'mongoose';
import { MealPlan, MEAL_PLAN_POPULATE_PATHS } from '../models/MealPlan';
import { User } from '../models/User';
import { AppError } from '../utils/AppError';
import { asyncHandler } from '../utils/asyncHandler';
import { broadcastGrocery } from '../services/realtime';
import { upsertGeneratedGroceryList } from '../services/groceryGeneration';
import {
  aggregateGroceryItems,
  assessItemsPantry,
  canonicalIngredientName,
  categorize,
  collectRecipesFromPlan,
  createPantryAssessor,
  normalizeUnit,
  pickPrimaryAmount,
  planPantryTransfer,
} from '../utils/groceryAggregator';
import { parsePagination } from '../utils/pagination';
import type { IGroceryItem } from '../models/GroceryList';
import type {
  AddGroceryItemInput,
  GenerateFromPlanInput,
  SetAllGroceryItemsCheckedInput,
  UpdateGroceryItemInput,
} from '../validators/grocerySchemas';

/**
 * Non-regen grocery writers load-mutate-save; a concurrent edit bumps
 * __v and save() throws VersionError. Retry from a fresh read instead
 * of surfacing a 500; exhausting retries is a 409.
 */
async function retryOnVersionConflict<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof Error && err.name === 'VersionError')) throw err;
      if (attempt >= 4) {
        throw AppError.conflict('Grocery list changed while saving. Please try again.');
      }
    }
  }
}

export const listGroceryLists = asyncHandler(async (req, res) => {
  if (!req.user) throw AppError.unauthorized();
  const query = req.query as Record<string, string | undefined>;
  const { limit, offset: skip, page } = parsePagination(query, 20, 50);

  const [lists, total] = await Promise.all([
    GroceryList.find({ user: req.user.sub }).sort({ createdAt: -1 }).skip(skip).limit(limit),
    GroceryList.countDocuments({ user: req.user.sub }),
  ]);

  res.json({
    success: true,
    items: lists,
    page,
    limit,
    offset: skip,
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
    const { mealPlanId, mealPlanIds, dates, name, usePantry, excludePantry } = req.body;
    // Rolling planner: displayed 7 days can span two stored weeks, so
    // collect only the requested dates across all given plans. The
    // list stays keyed to the first plan.
    const planIds = [...new Set(mealPlanIds ?? (mealPlanId ? [mealPlanId] : []))];
    const wantedDates = dates ? [...new Set(dates)] : null;
    const DAY_NAMES = [
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
      'Sunday',
    ] as const;

    // Snapshot guard: aggregate from plan versions, re-check them all
    // before writing, and pass the first as sourceMealPlanVersion so
    // a stale regen cannot overwrite a list built from a newer plan.
    // A plan edit mid-generate retries from the fresh plans
    // (bounded), then 409s.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const found = await MealPlan.find({
        _id: { $in: planIds },
        user: req.user.sub,
      }).populate(MEAL_PLAN_POPULATE_PATHS, 'ingredients servings title');
      const byId = new Map(found.map((p) => [String(p._id), p]));
      const plans = planIds.map((id) => byId.get(id));
      if (plans.some((p) => !p)) throw AppError.notFound('Meal plan not found');
      const loaded = plans as NonNullable<(typeof plans)[number]>[];
      const first = loaded[0]!;
      const versions = loaded.map((p) => p.__v ?? 0);

      const user = usePantry || excludePantry ? await User.findById(req.user.sub) : null;
      const pantry = user?.pantry ?? [];
      type CollectDays = Parameters<typeof collectRecipesFromPlan>[0];
      let days: CollectDays;
      if (wantedDates) {
        days = wantedDates.map((iso) => {
          const date = new Date(`${iso}T00:00:00Z`);
          if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
            throw AppError.badRequest('Please choose a valid date.');
          }
          const owner = loaded.find((p) => {
            const start = p.weekStartDate.getTime();
            return date.getTime() >= start && date.getTime() < start + 7 * 86_400_000;
          });
          if (!owner) throw AppError.badRequest('That date is not part of the meal plans you chose.');
          const dayName = DAY_NAMES[(date.getUTCDay() + 6) % 7]!;
          const day = owner.days.find((d) => d.day === dayName);
          return (day ?? {}) as unknown as CollectDays[number];
        });
      } else {
        days = loaded.flatMap((p) => p.days) as unknown as CollectDays;
      }
      const recipes = collectRecipesFromPlan(days);
      const freshItems = aggregateGroceryItems(recipes, { pantry });

      const stillCurrent = await Promise.all(
        loaded.map((p, i) =>
          MealPlan.exists({ _id: p._id, user: req.user!.sub, __v: versions[i] })
        )
      );
      if (stillCurrent.some((c) => !c)) continue;

      try {
        const { list, created } = await upsertGeneratedGroceryList({
          userId: req.user.sub,
          mealPlanId: first._id,
          name:
            name ??
            `Groceries for week of ${wantedDates?.[0] ?? first.weekStartDate.toISOString().slice(0, 10)}`,
          renameTo: name,
          freshItems,
          pantry,
          sourceMealPlanVersion: versions[0],
        });
        if (!created) {
          broadcastGrocery({
            type: 'grocery:updated',
            listId: list._id.toString(),
            payload: list,
            actorId: req.user.sub,
          });
        }
        res.status(created ? 201 : 200).json({ success: true, list });
        return;
      } catch (err) {
        const code = (err as { details?: { code?: string } })?.details?.code;
        if (code === 'STALE_PLAN_SNAPSHOT' && attempt < 2) continue;
        throw err;
      }
    }
    throw AppError.conflict('Meal plan changed while generating. Please try again.');
  }
);

export const addGroceryItem = asyncHandler<{ id: string }, unknown, AddGroceryItemInput>(
  async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const ingredient = canonicalIngredientName(req.body.ingredient);
    if (!ingredient) throw AppError.badRequest('Ingredient is required');
    // A duplicate manual add is its own line with the entered quantity
    // honoured exactly. The client prompts first ("add another portion /
    // add as its own item / keep planned portions"), so reaching here is
    // an explicit choice — never silently merge or discard the quantity.
    const normalized =
      req.body.quantity !== undefined ? normalizeUnit(req.body.quantity, req.body.unit) : null;
    const quantity = normalized?.quantity ?? req.body.quantity;
    const unit = normalized?.unit || undefined;
    // Manual lines get the same pantry badge check as generated ones.
    const user = await User.findById(req.user.sub);
    const assessment = createPantryAssessor(user?.pantry ?? [])(
      ingredient,
      quantity !== undefined ? [{ quantity, unit }] : []
    );
    const list = await retryOnVersionConflict(async () => {
      const doc = await GroceryList.findOne({ _id: req.params.id, user: req.user!.sub });
      if (!doc) throw AppError.notFound('Grocery list not found');
      doc.items.push({
        ingredient,
        quantity,
        unit,
        portions: 1,
        plannedPortions: 0,
        manualExtraPortions: 1,
        portionAmounts: quantity !== undefined ? [{ quantity, unit }] : undefined,
        category: req.body.category ?? categorize(ingredient),
        checked: false,
        inPantry: assessment.inPantry,
        pantryStatus: assessment.pantryStatus,
      } as (typeof doc.items)[number]);
      // save() bumps __v, so a concurrent regeneration detects this edit.
      await doc.save();
      return doc;
    });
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
      const portionsPatch = patch.portions;
      const doc = await retryOnVersionConflict(async () => {
        const doc = await GroceryList.findOne({ _id: req.params.id, user: req.user!.sub });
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
          item.plannedPortions ?? (item.sources && item.sources.length > 0 ? oldPortions : 0);
        const portions = Math.max(portionsPatch, planned, 1);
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
        return doc;
      });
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
      { $set: setFields, $inc: { __v: 1 } },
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
  const list = await retryOnVersionConflict(async () => {
    const list = await GroceryList.findOne({ _id: req.params.id, user: req.user!.sub });
    if (!list) throw AppError.notFound('Grocery list not found');
    // Select-all checks only what still needs buying: lines the pantry
    // already covers (assessed against current stock, not the stored
    // badge) stay unchecked so they cannot be re-transferred as duplicates.
    // Deselect-all unchecks everything.
    const user = await User.findById(req.user!.sub);
    const plainItems = list.items.map((i) =>
      (i as unknown as { toObject(): IGroceryItem }).toObject()
    );
    const assessed = assessItemsPantry(plainItems, user?.pantry ?? []);
    list.items = assessed.map((item) => ({
      ...item,
      checked: req.body.checked ? !item.inPantry : false,
    })) as unknown as typeof list.items;
    await list.save();
    return list;
  });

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
      list =
        (await GroceryList.findOne({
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
  } catch (err) {
    if (
      (err instanceof Error && err.name === 'VersionError') ||
      (err as { code?: unknown })?.code === 112
    ) {
      throw AppError.conflict('Grocery list changed while transferring. Please try again.');
    }
    throw err;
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
    message: `Moved ${plan.count} item${plan.count === 1 ? '' : 's'} to your pantry.`,
    count: plan.count,
    pantry: user.pantry,
    list,
  });
});
