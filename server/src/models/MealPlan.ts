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

export interface IDayPlan {
  day: DayOfWeek;
  breakfast?: Types.ObjectId;
  lunch?: Types.ObjectId;
  dinner?: Types.ObjectId;
  snacks: Types.ObjectId[];
}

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

const DayPlanSchema = new Schema<IDayPlan>(
  {
    day: { type: String, enum: DAYS_OF_WEEK, required: true },
    breakfast: { type: Schema.Types.ObjectId, ref: 'Recipe' },
    lunch: { type: Schema.Types.ObjectId, ref: 'Recipe' },
    dinner: { type: Schema.Types.ObjectId, ref: 'Recipe' },
    snacks: { type: [{ type: Schema.Types.ObjectId, ref: 'Recipe' }], default: [] },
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
      default: () => DAYS_OF_WEEK.map((d) => ({ day: d, snacks: [] })),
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
 * Merge duplicate day entries (later non-empty slots win, snacks union)
 * so a PATCH/create carrying the same day twice cannot store dup days.
 */
export function normalizeMealPlanDays(days: IDayPlan[]): IDayPlan[] {
  const byDay = new Map<DayOfWeek, IDayPlan>();
  for (const d of days) {
    const prior = byDay.get(d.day);
    if (!prior) {
      byDay.set(d.day, { ...d, snacks: [...(d.snacks ?? [])] });
      continue;
    }
    if (d.breakfast) prior.breakfast = d.breakfast;
    if (d.lunch) prior.lunch = d.lunch;
    if (d.dinner) prior.dinner = d.dinner;
    for (const snack of d.snacks ?? []) {
      if (!prior.snacks.some((x) => String(x) === String(snack))) prior.snacks.push(snack);
    }
  }
  return [...byDay.values()];
}

export type MealPlanSlot = 'breakfast' | 'lunch' | 'dinner';

/**
 * Atomically assign/clear one slot, bumping __v. A missing day is
 * pushed only if still absent (conditional on 'days.day' $ne), so two
 * concurrent assigns to a missing day cannot both push it; the loser
 * loops and takes the positional path. No load-mutate-save, so
 * concurrent writers never hit VersionError. Returns null when the
 * plan does not exist (for this user).
 */
export async function assignMealPlanSlot(input: {
  planId: Types.ObjectId | string;
  userId: Types.ObjectId | string;
  day: DayOfWeek;
  slot: MealPlanSlot;
  recipeId: Types.ObjectId | string | null;
}): Promise<MealPlanDocument | null> {
  const { planId, userId, day, slot, recipeId } = input;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const positional = await MealPlan.findOneAndUpdate(
      { _id: planId, user: userId, 'days.day': day },
      recipeId
        ? { $set: { [`days.$.${slot}`]: new Types.ObjectId(recipeId) }, $inc: { __v: 1 } }
        : { $unset: { [`days.$.${slot}`]: '' }, $inc: { __v: 1 } },
      { new: true }
    );
    if (positional) return positional;
    const pushed = await MealPlan.findOneAndUpdate(
      { _id: planId, user: userId, 'days.day': { $ne: day } },
      {
        $push: {
          days: {
            day,
            ...(recipeId ? { [slot]: new Types.ObjectId(recipeId) } : {}),
            snacks: [],
          },
        },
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
