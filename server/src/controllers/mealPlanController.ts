import {
  MealPlan,
  DAYS_OF_WEEK,
  MEAL_PLAN_SLOTS,
  MEAL_PLAN_POPULATE_PATHS,
  assignMealPlanSlot,
  emptyDayPlan,
  normalizeMealPlanDays,
  normalizeSlotIds,
  type IDayPlan,
} from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { AppError } from '../utils/AppError';
import { asyncHandler } from '../utils/asyncHandler';
import { broadcastMealPlan } from '../services/realtime';
import { parsePagination } from '../utils/pagination';
import { normalizeWeekStartDate } from '../utils/week';
import type {
  CreateMealPlanInput,
  UpdateMealPlanInput,
  AssignSlotInput,
} from '../validators/mealPlanSchemas';

export const listMealPlans = asyncHandler(async (req, res) => {
  if (!req.user) throw AppError.unauthorized();
  const query = req.query as Record<string, string | undefined>;
  const { limit, offset: skip, page } = parsePagination(query, 20, 50);

  const [plans, total] = await Promise.all([
    MealPlan.find({ user: req.user.sub })
      .sort({ weekStartDate: -1 })
      .skip(skip)
      .limit(limit)
      .populate(MEAL_PLAN_POPULATE_PATHS, 'title slug imageUrl prepTime cookTime nutrition ingredients servings'),
    MealPlan.countDocuments({ user: req.user.sub }),
  ]);

  res.json({
    success: true,
    items: plans,
    page,
    limit,
    offset: skip,
    total,
    totalPages: Math.ceil(total / limit),
  });
});

export const getMealPlan = asyncHandler<{ id: string }>(async (req, res) => {
  if (!req.user) throw AppError.unauthorized();
  const plan = await MealPlan.findOne({ _id: req.params.id, user: req.user.sub }).populate(
    MEAL_PLAN_POPULATE_PATHS,
    'title slug imageUrl prepTime cookTime nutrition ingredients servings'
  );
  if (!plan) throw AppError.notFound('Meal plan not found');
  res.json({ success: true, plan });
});

export const createMealPlan = asyncHandler<unknown, unknown, CreateMealPlanInput>(
  async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const { weekStartDate, name, notes, days } = req.body;

    // Validators normalize every slot (array / legacy single / null)
    // to an id array; normalizeMealPlanDays union-merges duplicate
    // day entries and enforces the per-box cap on the union.
    const seededDays: IDayPlan[] = normalizeMealPlanDays(
      days?.map((d) => ({
        day: d.day,
        portions: d.portions,
        ...Object.fromEntries(MEAL_PLAN_SLOTS.map((slot) => [slot, normalizeSlotIds(d[slot])])),
      })) ?? DAYS_OF_WEEK.map((d) => emptyDayPlan(d))
    );

    try {
      const plan = await MealPlan.create({
        user: req.user.sub,
        name,
        notes,
        // Week identity is the Monday (00:00 UTC); a Wednesday or a
        // timestamped Monday is the same week, not a second plan.
        weekStartDate: normalizeWeekStartDate(weekStartDate),
        days: seededDays,
      });
      broadcastMealPlan({
        type: 'mealplan:updated',
        mealPlanId: String(plan._id),
        payload: plan,
        actorId: req.user.sub,
      });
      res.status(201).json({ success: true, plan });
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes('E11000')) {
        throw AppError.conflict('A meal plan already exists for this week');
      }
      throw err;
    }
  }
);

export const updateMealPlan = asyncHandler<{ id: string }, unknown, UpdateMealPlanInput>(
  async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    // Version-checked when the caller sends If-Match: <version> (plan
    // JSON carries `version`): a stale PATCH 409s instead of overwriting
    // a newer edit. Every PATCH bumps __v either way.
    const ifMatch = req.headers['if-match'];
    const expected =
      typeof ifMatch === 'string' && /^"?\d+"?$/.test(ifMatch.trim())
        ? Number(ifMatch.trim().replace(/"/g, ''))
        : undefined;
    const set: Record<string, unknown> = {};
    if (req.body.name !== undefined) set.name = req.body.name;
    if (req.body.notes !== undefined) set.notes = req.body.notes;
    if (req.body.weekStartDate !== undefined)
      set.weekStartDate = normalizeWeekStartDate(req.body.weekStartDate);
    if (req.body.days !== undefined) {
      set.days = normalizeMealPlanDays(
        req.body.days.map((d) => ({
          day: d.day,
          portions: d.portions,
          ...Object.fromEntries(MEAL_PLAN_SLOTS.map((slot) => [slot, normalizeSlotIds(d[slot])])),
        }))
      );
    }
    let plan;
    try {
      plan = await MealPlan.findOneAndUpdate(
        {
          _id: req.params.id,
          user: req.user.sub,
          ...(expected !== undefined ? { __v: expected } : {}),
        },
        { $set: set, $inc: { __v: 1 } },
        { new: true, runValidators: true }
      );
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes('E11000')) {
        throw AppError.conflict('A meal plan already exists for this week');
      }
      throw err;
    }
    if (!plan) {
      if (await MealPlan.exists({ _id: req.params.id, user: req.user.sub })) {
        throw AppError.conflict('Meal plan changed since it was loaded. Reload and try again.');
      }
      throw AppError.notFound('Meal plan not found');
    }
    broadcastMealPlan({
      type: 'mealplan:updated',
      mealPlanId: String(plan._id),
      payload: plan,
      actorId: req.user.sub,
    });
    res.json({ success: true, plan });
  }
);

export const assignSlot = asyncHandler<{ id: string }, unknown, AssignSlotInput>(
  async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const { day, slot, recipeId, recipeIds, action } = req.body;
    // Atomic positional/conditional-push assign (bumps __v): concurrent
    // assigns to a missing day cannot duplicate the day.
    const plan = await assignMealPlanSlot({
      planId: req.params.id,
      userId: req.user.sub,
      day,
      slot,
      recipeId,
      recipeIds,
      action,
    });
    if (!plan) throw AppError.notFound('Meal plan not found');

    const populatedPlan = await MealPlan.findById(plan._id).populate(
      MEAL_PLAN_POPULATE_PATHS,
      'title slug imageUrl prepTime cookTime nutrition ingredients servings'
    );

    broadcastMealPlan({
      type: 'mealplan:updated',
      mealPlanId: String(plan._id),
      payload: populatedPlan ?? plan,
      actorId: req.user.sub,
    });
    res.json({ success: true, plan: populatedPlan ?? plan });
  }
);

export const deleteMealPlan = asyncHandler<{ id: string }>(async (req, res) => {
  if (!req.user) throw AppError.unauthorized();
  const exists = await MealPlan.exists({ _id: req.params.id, user: req.user.sub });
  if (!exists) throw AppError.notFound('Meal plan not found');
  // No dangling mealPlan refs: generated lists survive as manual lists.
  await GroceryList.updateMany(
    { mealPlan: req.params.id, user: req.user.sub },
    { $unset: { mealPlan: '', sourceMealPlanVersion: '' }, $inc: { __v: 1 } }
  );
  const result = await MealPlan.deleteOne({ _id: req.params.id, user: req.user.sub });
  if (result.deletedCount === 0) throw AppError.notFound('Meal plan not found');
  broadcastMealPlan({
    type: 'mealplan:deleted',
    mealPlanId: req.params.id,
    actorId: req.user.sub,
  });
  res.json({ success: true, message: 'Meal plan deleted' });
});
