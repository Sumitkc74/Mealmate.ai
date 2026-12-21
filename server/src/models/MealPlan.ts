import mongoose, { Schema, Model, HydratedDocument, Types } from 'mongoose';
import { AppError } from '../utils/AppError';

export const DAYS_OF_WEEK = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;
export type DayOfWeek = (typeof DAYS_OF_WEEK)[number];

/**
 * Every day slot is a box holding up to MAX_RECIPES_PER_SLOT recipes.
 * Stored values written before multi-item boxes (a single ObjectId for
 * breakfast/lunch/dinner, no drinks field at all) and old backups
 * carrying that shape must still read as arrays: the schema setter
 * wraps a single value, Mongoose's array cast wraps a stored single
 * ObjectId on hydration, and missing slots default to [].
 */
export const MEAL_PLAN_SLOTS = ['breakfast', 'lunch', 'dinner', 'drinks', 'snacks'] as const;
export type MealPlanSlot = (typeof MEAL_PLAN_SLOTS)[number];
export const MAX_RECIPES_PER_SLOT = 6;
/** Populate path covering every slot box. */
export const MEAL_PLAN_POPULATE_PATHS = MEAL_PLAN_SLOTS.map((s) => `days.${s}`).join(' ');

export interface IDayPlan {
  day: DayOfWeek;
  breakfast: Types.ObjectId[];
  lunch: Types.ObjectId[];
  dinner: Types.ObjectId[];
  drinks: Types.ObjectId[];
  snacks: Types.ObjectId[];
}

/** A day as older callers / backups may still present it. */
export type IDayPlanInput = {
  day: DayOfWeek;
} & Partial<
  Record<MealPlanSlot, Types.ObjectId | Types.ObjectId[] | string | string[] | null | undefined>
>;

export interface IMealPlan {
  user: Types.ObjectId;
  name?: string;
  weekStartDate: Date;
  days: IDayPlan[];
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

export type MealPlanDocument = HydratedDocument<IMealPlan>;
export type MealPlanModel = Model<IMealPlan>;

/**
 * Normalize any accepted slot value (array, legacy single id, null,
 * missing) to an array of ObjectIds. Null entries inside an array are
 * dropped; duplicates are preserved (only union-merge and add dedupe).
 */
export function normalizeSlotIds(
  value:
    | Types.ObjectId
    | string
    | Array<Types.ObjectId | string | null | undefined>
    | null
    | undefined
): Types.ObjectId[] {
  if (value === null || value === undefined) return [];
  const items = Array.isArray(value) ? value : [value];
  return items
    .filter((item) => item !== null && item !== undefined)
    .map((item) => (item instanceof Types.ObjectId ? item : new Types.ObjectId(item)));
}

export function emptyDayPlan(day: DayOfWeek): IDayPlan {
  return { day, breakfast: [], lunch: [], dinner: [], drinks: [], snacks: [] };
}

function slotField() {
  return {
    type: [{ type: Schema.Types.ObjectId, ref: 'Recipe' }],
    default: [] as Types.ObjectId[],
    // Wrap a legacy single id / null assigned in code (or cast from an
    // old backup) into the array shape every reader now expects.
    // Populated recipe documents pass through untouched.
    set: (value: unknown) => {
      const items = Array.isArray(value) ? value : value == null ? [] : [value];
      if (
        items.some(
          (item) =>
            item !== null &&
            typeof item === 'object' &&
            !(item instanceof Types.ObjectId) &&
            '_id' in (item as Record<string, unknown>)
        )
      ) {
        return items;
      }
      return normalizeSlotIds(value as Parameters<typeof normalizeSlotIds>[0]);
    },
    validate: {
      validator: (arr: Types.ObjectId[]) => arr.length <= MAX_RECIPES_PER_SLOT,
      message: `A meal slot can hold at most ${MAX_RECIPES_PER_SLOT} recipes`,
    },
  };
}

const DayPlanSchema = new Schema<IDayPlan>(
  {
    day: { type: String, enum: DAYS_OF_WEEK, required: true },
    breakfast: slotField(),
    lunch: slotField(),
    dinner: slotField(),
    drinks: slotField(),
    snacks: slotField(),
  },
  { _id: false }
);

const MealPlanSchema = new Schema<IMealPlan, MealPlanModel>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, trim: true, maxlength: 100 },
    weekStartDate: { type: Date, required: true },
    days: {
      type: [DayPlanSchema],
      default: () => DAYS_OF_WEEK.map((d) => emptyDayPlan(d)),
      validate: {
        validator: (arr: IDayPlan[]) => arr.length <= 7,
        message: 'A meal plan can have at most 7 days',
      },
    },
    notes: { type: String, trim: true, maxlength: 1000 },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: Record<string, unknown>) => {
        ret.id = ret._id;
        // Exposed for If-Match version-checked PATCHes.
        ret.version = ret.__v;
        delete ret._id;
        delete ret.__v;
        // API responses always carry slot arrays, even if a stored
        // legacy single value somehow reached serialization unwrapped.
        if (Array.isArray(ret.days)) {
          for (const day of ret.days as Array<Record<string, unknown>>) {
            for (const slot of MEAL_PLAN_SLOTS) {
              const value = day[slot];
              day[slot] =
                value === null || value === undefined ? [] : Array.isArray(value) ? value : [value];
            }
            // Drinks have no box anymore: merge the legacy drinks
            // box into dinner (deduped), overflow to lunch, then
            // breakfast, then snacks. Storage keeps the field for
            // old backups; reads always present drinks merged.
            const itemId = (item: unknown): string =>
              item && typeof item === 'object' && '_id' in (item as Record<string, unknown>)
                ? String((item as Record<string, unknown>)._id)
                : String(item);
            for (const item of day.drinks as unknown[]) {
              for (const slot of ['dinner', 'lunch', 'breakfast', 'snacks'] as const) {
                const items = day[slot] as unknown[];
                if (items.some((i) => itemId(i) === itemId(item))) break;
                if (items.length < MAX_RECIPES_PER_SLOT) {
                  items.push(item);
                  break;
                }
              }
            }
            day.drinks = [];
          }
        }
        return ret;
      },
    },
  }
);

// One meal plan per (user, week) — prevents duplicates
MealPlanSchema.index({ user: 1, weekStartDate: 1 }, { unique: true });

export const MealPlan =
  (mongoose.models.MealPlan as MealPlanModel) ||
  mongoose.model<IMealPlan, MealPlanModel>('MealPlan', MealPlanSchema);

export default MealPlan;

/**
 * Merge duplicate day entries by unioning every slot box (deduped,
 * first-seen order) so a PATCH/create carrying the same day twice
 * cannot store dup days or lose items from either entry. Legacy
 * single ids and nulls normalize to arrays. A union over the per-box
 * cap is rejected rather than silently truncated.
 */
export function normalizeMealPlanDays(days: IDayPlanInput[]): IDayPlan[] {
  const byDay = new Map<DayOfWeek, IDayPlan>();
  for (const d of days) {
    let prior = byDay.get(d.day);
    if (!prior) {
      prior = emptyDayPlan(d.day);
      byDay.set(d.day, prior);
    }
    for (const slot of MEAL_PLAN_SLOTS) {
      for (const id of normalizeSlotIds(d[slot])) {
        if (!prior[slot].some((x) => String(x) === String(id))) prior[slot].push(id);
      }
      if (prior[slot].length > MAX_RECIPES_PER_SLOT) {
        throw AppError.badRequest(`A meal slot can hold at most ${MAX_RECIPES_PER_SLOT} recipes`);
      }
    }
  }
  // Merge legacy drinks into dinner (overflow lunch/breakfast/snacks).
  for (const day of byDay.values()) {
    for (const id of day.drinks) {
      for (const slot of ['dinner', 'lunch', 'breakfast', 'snacks'] as const) {
        if (day[slot].some((x) => String(x) === String(id))) break;
        if (day[slot].length < MAX_RECIPES_PER_SLOT) {
          day[slot].push(id);
          break;
        }
      }
    }
    day.drinks = [];
  }
  return [...byDay.values()];
}

export type AssignSlotAction = 'add' | 'remove' | 'set' | 'clear';

/**
 * Assign one slot box, bumping __v. Returns null when the plan does
 * not exist (for this user).
 *
 * Actions:
 * - 'add': append recipeId if not already present (cap enforced).
 * - 'remove': drop recipeId from the box, keeping the rest.
 * - 'set': replace the whole box with recipeIds (or [recipeId]).
 * - 'clear': empty the box.
 * With no action, the legacy semantics hold: recipeId replaces the
 * box with that single recipe, null clears it — existing callers and
 * the chat add_to_plan flow (which passes 'add') keep working.
 *
 * 'set'/'clear' keep the atomic positional/conditional-push path: a
 * missing day is pushed only if still absent (conditional on
 * 'days.day' $ne), so two concurrent assigns to a missing day cannot
 * both push it; the loser loops and takes the positional path.
 * 'add'/'remove' load-mutate-save with VersionError retry, because
 * $addToSet/$pull cannot run against a legacy stored single ObjectId
 * (hydration wraps it, and the save persists the array shape).
 */
export async function assignMealPlanSlot(input: {
  planId: Types.ObjectId | string;
  userId: Types.ObjectId | string;
  day: DayOfWeek;
  slot: MealPlanSlot;
  recipeId?: Types.ObjectId | string | null;
  recipeIds?: Array<Types.ObjectId | string> | null;
  action?: AssignSlotAction;
}): Promise<MealPlanDocument | null> {
  const { planId, userId, day } = input;
  const slot: MealPlanSlot = input.slot === 'drinks' ? 'dinner' : input.slot;
  const action: AssignSlotAction =
    input.action ?? (input.recipeId || input.recipeIds?.length ? 'set' : 'clear');

  if (action === 'add' || action === 'remove') {
    if (!input.recipeId) {
      throw AppError.badRequest(`recipeId is required to ${action} a recipe`);
    }
    const recipeId = new Types.ObjectId(input.recipeId);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const plan = await MealPlan.findOne({ _id: planId, user: userId });
      if (!plan) return null;
      let dayPlan = plan.days.find((d) => d.day === day);
      if (!dayPlan) {
        plan.days.push(emptyDayPlan(day));
        dayPlan = plan.days[plan.days.length - 1]!;
      }
      const box = normalizeSlotIds(dayPlan[slot]);
      if (action === 'add') {
        if (!box.some((id) => String(id) === String(recipeId))) {
          if (box.length >= MAX_RECIPES_PER_SLOT) {
            throw AppError.badRequest(
              `A meal slot can hold at most ${MAX_RECIPES_PER_SLOT} recipes`
            );
          }
          box.push(recipeId);
        }
      } else {
        for (let i = box.length - 1; i >= 0; i -= 1) {
          if (String(box[i]) === String(recipeId)) box.splice(i, 1);
        }
      }
      dayPlan[slot] = box;
      // Always bump __v (even a no-op add/remove), matching the
      // legacy assign path's version semantics.
      plan.markModified('days');
      try {
        await plan.save();
        return plan;
      } catch (err) {
        if (err instanceof Error && err.name === 'VersionError' && attempt < 4) continue;
        throw err;
      }
    }
    throw AppError.conflict('Meal plan changed while assigning. Please try again.');
  }

  const nextBox =
    action === 'clear'
      ? []
      : normalizeSlotIds(input.recipeIds ?? (input.recipeId ? [input.recipeId] : []));
  if (nextBox.length > MAX_RECIPES_PER_SLOT) {
    throw AppError.badRequest(`A meal slot can hold at most ${MAX_RECIPES_PER_SLOT} recipes`);
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const positional = await MealPlan.findOneAndUpdate(
      { _id: planId, user: userId, 'days.day': day },
      { $set: { [`days.$.${slot}`]: nextBox }, $inc: { __v: 1 } },
      { new: true }
    );
    if (positional) return positional;
    const pushed = await MealPlan.findOneAndUpdate(
      { _id: planId, user: userId, 'days.day': { $ne: day } },
      {
        $push: { days: { ...emptyDayPlan(day), [slot]: nextBox } },
        $inc: { __v: 1 },
      },
      { new: true }
    );
    if (pushed) return pushed;
    // Neither matched: plan missing, or a concurrent writer just added
    // the day — re-check existence, then loop to the positional path.
    if (!(await MealPlan.exists({ _id: planId, user: userId }))) return null;
  }
  throw AppError.conflict('Meal plan changed while assigning. Please try again.');
}
