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

/**
 * Portions per planned meal: how many servings to COOK of a planned
 * recipe, stored sparsely as day.portions[slot][recipeId] (only
 * explicit choices are stored). A missing entry means the default —
 * the recipe's own `servings` — so plans written before portions
 * existed behave exactly as before for groceries (full recipe
 * quantities, scale portions/servings = 1). Nutrition is per serving
 * on the recipe, so a planned meal contributes per-serving nutrition
 * × portions: the household total for the servings cooked, not a
 * per-person figure. Explicit portions are whole servings, 1–8.
 */
export const MIN_PORTIONS = 1;
export const MAX_PORTIONS = 8;
export type DayPortions = Partial<Record<MealPlanSlot, Record<string, number>>>;

export interface IDayPlan {
  day: DayOfWeek;
  breakfast: Types.ObjectId[];
  lunch: Types.ObjectId[];
  dinner: Types.ObjectId[];
  drinks: Types.ObjectId[];
  snacks: Types.ObjectId[];
  portions?: DayPortions;
}

/** A day as older callers / backups may still present it. */
export type IDayPlanInput = {
  day: DayOfWeek;
  portions?: DayPortions | null;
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

/** True for a storable explicit portions value (whole servings, 1–8). */
export function isValidPortions(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_PORTIONS &&
    value <= MAX_PORTIONS
  );
}

/**
 * Servings to cook for one planned recipe: the explicit portions when
 * set, else the recipe's own servings (the pre-portions default).
 */
export function effectivePortions(
  explicit: number | undefined,
  recipeServings: number | undefined,
  householdSize?: number | null
): number {
  if (isValidPortions(explicit)) return explicit;
  if (isValidPortions(householdSize)) return householdSize;
  return recipeServings && recipeServings > 0 ? recipeServings : 1;
}

/**
 * Clean a raw portions map against the recipes actually in each box:
 * unknown slots, invalid values, and entries for recipes no longer in
 * the box are dropped. Returns undefined when nothing explicit
 * remains, so default-only days store no portions field at all.
 * `slotIds` maps each slot to the recipe ids present in it.
 */
export function normalizeDayPortions(
  raw: unknown,
  slotIds: Partial<Record<MealPlanSlot, Iterable<string>>>
): DayPortions | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: DayPortions = {};
  for (const slot of MEAL_PLAN_SLOTS) {
    const entries = (raw as Record<string, unknown>)[slot];
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
    const present = new Set(slotIds[slot] ?? []);
    const kept: Record<string, number> = {};
    for (const [recipeId, value] of Object.entries(entries as Record<string, unknown>)) {
      if (present.has(recipeId) && isValidPortions(value)) kept[recipeId] = value;
    }
    if (Object.keys(kept).length > 0) out[slot] = kept;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Prune a day's stored portions to the recipes still in its boxes. */
export function pruneDayPortions(day: IDayPlan): void {
  const slotIds = Object.fromEntries(
    MEAL_PLAN_SLOTS.map((slot) => [slot, normalizeSlotIds(day[slot]).map(String)])
  ) as Record<MealPlanSlot, string[]>;
  day.portions = normalizeDayPortions(day.portions, slotIds);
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
    // Sparse explicit servings-to-cook per planned recipe (see
    // DayPortions). Mixed so the plain nested-object shape round-trips
    // through JSON/backups unchanged; the validator pins the shape.
    // Missing = default (recipe.servings) for every planned meal.
    portions: {
      type: Schema.Types.Mixed,
      default: undefined,
      validate: {
        validator: (value: unknown) => {
          if (value === undefined || value === null) return true;
          if (typeof value !== 'object' || Array.isArray(value)) return false;
          return Object.entries(value as Record<string, unknown>).every(
            ([slot, entries]) =>
              (MEAL_PLAN_SLOTS as readonly string[]).includes(slot) &&
              entries !== null &&
              typeof entries === 'object' &&
              !Array.isArray(entries) &&
              Object.entries(entries as Record<string, unknown>).every(
                ([recipeId, portions]) =>
                  /^[a-fA-F0-9]{24}$/.test(recipeId) && isValidPortions(portions)
              )
          );
        },
        message: `Portions must be whole servings (${MIN_PORTIONS}–${MAX_PORTIONS})`,
      },
    },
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
            const itemId = (item: unknown): string => {
              if (item && typeof item === 'object') {
                // Populated recipes serialize with `id` (their own
                // toJSON transform renames _id); unpopulated are ids.
                const rec = item as Record<string, unknown>;
                if (rec._id !== undefined) return String(rec._id);
                if (rec.id !== undefined) return String(rec.id);
              }
              return String(item);
            };
            // Portions follow a drinks item into the box it lands in;
            // if the recipe already sits in a box, that box's explicit
            // portions win, else the drinks entry is adopted there.
            const rawPortions =
              day.portions && typeof day.portions === 'object'
                ? (day.portions as Record<string, Record<string, number> | undefined>)
                : {};
            const portions: DayPortions = {};
            for (const slot of MEAL_PLAN_SLOTS) {
              if (rawPortions[slot]) portions[slot] = { ...rawPortions[slot] };
            }
            for (const item of day.drinks as unknown[]) {
              const id = itemId(item);
              for (const slot of ['dinner', 'lunch', 'breakfast', 'snacks'] as const) {
                const items = day[slot] as unknown[];
                if (items.some((i) => itemId(i) === id)) {
                  if (portions.drinks?.[id] !== undefined && portions[slot]?.[id] === undefined) {
                    portions[slot] = { ...portions[slot], [id]: portions.drinks[id]! };
                  }
                  break;
                }
                if (items.length < MAX_RECIPES_PER_SLOT) {
                  items.push(item);
                  if (portions.drinks?.[id] !== undefined) {
                    portions[slot] = { ...portions[slot], [id]: portions.drinks[id]! };
                  }
                  break;
                }
              }
            }
            day.drinks = [];
            // Prune to recipes still present; omit when all default.
            const slotIds = Object.fromEntries(
              MEAL_PLAN_SLOTS.map((slot) => [
                slot,
                (day[slot] as unknown[]).map((item) => itemId(item)),
              ])
            ) as Record<MealPlanSlot, string[]>;
            const cleaned = normalizeDayPortions(portions, slotIds);
            if (cleaned) day.portions = cleaned;
            else delete day.portions;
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
    // Portions union-merge with the boxes; a later duplicate day
    // entry's explicit value wins for the same recipe. Entries for
    // recipes that end up absent are pruned below.
    if (d.portions) {
      prior.portions = prior.portions ?? {};
      for (const slot of MEAL_PLAN_SLOTS) {
        const entries = d.portions[slot];
        if (!entries) continue;
        prior.portions[slot] = { ...prior.portions[slot], ...entries };
      }
    }
  }
  // Merge legacy drinks into dinner (overflow lunch/breakfast/snacks),
  // carrying each item's explicit portions into the box it lands in.
  for (const day of byDay.values()) {
    for (const id of day.drinks) {
      const key = String(id);
      for (const slot of ['dinner', 'lunch', 'breakfast', 'snacks'] as const) {
        if (day[slot].some((x) => String(x) === key)) {
          if (day.portions?.drinks?.[key] !== undefined && day.portions[slot]?.[key] === undefined) {
            day.portions[slot] = { ...day.portions[slot], [key]: day.portions.drinks[key]! };
          }
          break;
        }
        if (day[slot].length < MAX_RECIPES_PER_SLOT) {
          day[slot].push(id);
          if (day.portions?.drinks?.[key] !== undefined) {
            day.portions[slot] = { ...day.portions[slot], [key]: day.portions.drinks[key]! };
          }
          break;
        }
      }
    }
    day.drinks = [];
    pruneDayPortions(day);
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
      throw AppError.badRequest('Please choose a recipe first.');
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
      // A removed recipe's explicit portions go with it, so re-adding
      // the recipe later starts from the default again.
      pruneDayPortions(dayPlan);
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
    // Portions of recipes this set/clear removes are unset key by key
    // (not a whole-map $set), so a concurrent portions edit in another
    // box of the same day is not clobbered.
    const current = await MealPlan.findOne(
      { _id: planId, user: userId },
      { days: 1 }
    ).lean();
    const currentDay = current?.days.find((d) => d.day === day);
    const nextIds = new Set(nextBox.map(String));
    const unset: Record<string, ''> = {};
    for (const recipeId of Object.keys(currentDay?.portions?.[slot] ?? {})) {
      if (!nextIds.has(recipeId)) unset[`days.$.portions.${slot}.${recipeId}`] = '';
    }
    const positional = await MealPlan.findOneAndUpdate(
      { _id: planId, user: userId, 'days.day': day },
      {
        $set: { [`days.$.${slot}`]: nextBox },
        ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
        $inc: { __v: 1 },
      },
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
