import { z } from 'zod';
import {
  DAYS_OF_WEEK,
  MEAL_PLAN_SLOTS,
  MAX_RECIPES_PER_SLOT,
  MIN_PORTIONS,
  MAX_PORTIONS,
} from '../models/MealPlan';

const objectIdRegex = /^[a-fA-F0-9]{24}$/;
const objectId = z.string().regex(objectIdRegex, 'Invalid ObjectId');

/**
 * One slot box: an array of recipe ids (cap per box), a legacy single
 * id, or null — all normalize to an array. Responses always use arrays.
 */
const slotBox = z
  .union([
    z
      .array(objectId)
      .max(MAX_RECIPES_PER_SLOT, `A meal slot can hold at most ${MAX_RECIPES_PER_SLOT} recipes`),
    objectId,
    z.null(),
  ])
  .transform((value): string[] => (value === null ? [] : Array.isArray(value) ? value : [value]));

/**
 * Explicit servings to cook per planned recipe:
 * portions[slot][recipeId] = whole servings (1–8). Optional and
 * sparse — a missing entry means the default, the recipe's own
 * servings. Entries for recipes not in the box are pruned server-side
 * (normalizeMealPlanDays), not rejected, so a save that removes a
 * recipe and its portions in any order still succeeds.
 */
const portionsMap = z
  .object(
    Object.fromEntries(
      MEAL_PLAN_SLOTS.map((slot) => [
        slot,
        z
          .record(
            objectId,
            z
              .number()
              .int(`Portions must be whole servings (${MIN_PORTIONS}–${MAX_PORTIONS})`)
              .min(MIN_PORTIONS, `Portions must be at least ${MIN_PORTIONS}`)
              .max(MAX_PORTIONS, `Portions must be at most ${MAX_PORTIONS}`)
          )
          .optional(),
      ])
    ) as Record<(typeof MEAL_PLAN_SLOTS)[number], z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodNumber>>>
  )
  .strict();

const dayPlanSchema = z.object({
  day: z.enum(DAYS_OF_WEEK),
  breakfast: slotBox.default([]),
  lunch: slotBox.default([]),
  dinner: slotBox.default([]),
  drinks: slotBox.default([]),
  snacks: slotBox.default([]),
  portions: portionsMap.optional(),
});

export const createMealPlanSchema = z.object({
  name: z.string().trim().max(100).optional(),
  weekStartDate: z.coerce.date(),
  // Duplicate day entries are allowed here; normalizeMealPlanDays
  // union-merges them (and enforces the per-box cap on the union).
  days: z.array(dayPlanSchema).max(7).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const updateMealPlanSchema = createMealPlanSchema.partial();

const assignAction = z.enum(['add', 'remove', 'set', 'clear']);

export const assignSlotSchema = z
  .object({
    day: z.enum(DAYS_OF_WEEK),
    slot: z.enum(MEAL_PLAN_SLOTS),
    // Legacy shape: recipeId replaces the box, null clears it.
    recipeId: objectId.nullable().optional(),
    // Whole-box replacement ids for action 'set'.
    recipeIds: z
      .array(objectId)
      .max(MAX_RECIPES_PER_SLOT, `A meal slot can hold at most ${MAX_RECIPES_PER_SLOT} recipes`)
      .optional(),
    // add/remove one recipe, set/clear the whole box. `mode` and
    // `operation` are accepted aliases for the same instruction.
    action: assignAction.optional(),
    mode: assignAction.optional(),
    operation: assignAction.optional(),
  })
  .superRefine((value, ctx) => {
    const action = value.action ?? value.mode ?? value.operation;
    if ((action === 'add' || action === 'remove') && !value.recipeId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['recipeId'],
        message: `recipeId is required to ${action} a recipe`,
      });
    }
    if (action === 'set' && !value.recipeId && value.recipeIds === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['recipeId'],
        message: 'recipeId or recipeIds is required to set a meal slot',
      });
    }
  })
  .transform(({ mode, operation, ...value }) => ({
    ...value,
    action: value.action ?? mode ?? operation,
  }));

export const idParamSchema = z.object({
  id: objectId,
});

export type CreateMealPlanInput = z.infer<typeof createMealPlanSchema>;
export type UpdateMealPlanInput = z.infer<typeof updateMealPlanSchema>;
export type AssignSlotInput = z.infer<typeof assignSlotSchema>;
