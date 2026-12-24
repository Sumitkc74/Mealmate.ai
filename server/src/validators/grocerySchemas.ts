import { z } from 'zod';
import { GROCERY_CATEGORIES } from '../models/GroceryList';

const objectId = z.string().regex(/^[a-fA-F0-9]{24}$/, 'We could not find what you were looking for.');

export const generateFromPlanSchema = z.object({
  // Legacy single-plan form. The rolling planner sends mealPlanIds +
  // dates instead: the displayed 7 days can span two stored weeks.
  mealPlanId: objectId.optional(),
  mealPlanIds: z.array(objectId).min(1).max(4).optional(),
  // Displayed dates (YYYY-MM-DD); only those days are collected.
  dates: z
    .array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Please choose a valid date.'))
    .min(1)
    .max(7)
    .optional(),
  name: z.string().trim().max(100).optional(),
  // Client sends usePantry; excludePantry is the old name. Either way
  // pantry items are now marked inPantry, never dropped from the list.
  usePantry: z.boolean().default(true),
  excludePantry: z.boolean().optional(),
}).refine((v) => Boolean(v.mealPlanId || v.mealPlanIds?.length), {
  message: 'Please choose a meal plan first.',
});

export const updateGroceryItemSchema = z.object({
  itemId: objectId,
  checked: z.boolean().optional(),
  quantity: z.number().nonnegative().optional(),
  unit: z.string().trim().max(20).optional(),
  category: z.enum(GROCERY_CATEGORIES).optional(),
  portions: z.number().int().min(1).max(99).optional(),
});

export const addGroceryItemSchema = z.object({
  ingredient: z.string().trim().min(1).max(100),
  quantity: z.number().nonnegative().optional(),
  unit: z.string().trim().max(20).optional(),
  category: z.enum(GROCERY_CATEGORIES).optional(),
});

export const setAllGroceryItemsCheckedSchema = z.object({
  checked: z.boolean(),
});

export const idParamSchema = z.object({ id: objectId });

export type GenerateFromPlanInput = z.infer<typeof generateFromPlanSchema>;
export type UpdateGroceryItemInput = z.infer<typeof updateGroceryItemSchema>;
export type AddGroceryItemInput = z.infer<typeof addGroceryItemSchema>;
export type SetAllGroceryItemsCheckedInput = z.infer<
  typeof setAllGroceryItemsCheckedSchema
>;
