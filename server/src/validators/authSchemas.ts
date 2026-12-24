import { z } from 'zod';

/**
 * Password floor: 8-128 chars with at least one letter and one number.
 * Rejects the weakest choices (`password1`, `12345678`) without demanding
 * symbols (which mostly push users to write passwords down). Used for
 * register and password reset.
 */
const passwordSchema = z
  .string()
  .min(8)
  .max(128)
  .refine((v) => /[A-Za-z]/.test(v) && /[0-9]/.test(v), {
    message: 'Password must contain at least one letter and one number',
  });

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().toLowerCase().email(),
  password: passwordSchema,
  // Consent must be explicit: no default. The client renders both checkboxes
  // unchecked and requires them; the API is the enforcement point, so an
  // omitted or false value is rejected here too.
  termsAccepted: z.boolean().refine((v) => v === true, {
    message: 'You must accept the Terms of Service & Privacy Policy',
  }),
  dietaryConsent: z.boolean().refine((v) => v === true, {
    message: 'Please agree to let MealMate use your dietary and allergy details, or remove them.',
  }),
  marketingOptIn: z.boolean().default(false),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(1),
  password: passwordSchema,
});

/**
 * Account deletion recipe choice: when true the user's recipes are deleted
 * with the account; when false or absent they stay in the shared library,
 * reassigned to the community owner. The body itself is optional — a DELETE
 * with no body schedules the deletion and keeps the recipes.
 */
export const deleteAccountSchema = z
  .object({
    deleteRecipes: z.boolean().optional().default(false),
    // Re-authentication: scheduling deletion requires the account
    // password, so a stolen session cookie alone cannot destroy the
    // account. Required — a body without it is a 400.
    password: z.string().min(1, 'Password confirmation is required'),
  })
  .optional()
  .default({} as { deleteRecipes: boolean; password: string });

/**
 * Data-export re-authentication body (POST /me/export). The password
 * is optional at the schema level because the legacy GET form carries
 * it in the X-Password-Confirmation header instead; the controller
 * enforces that one of the two is present and correct.
 */
export const exportDataSchema = z
  .object({
    password: z.string().min(1).optional(),
  })
  .optional()
  .default({});

const pantryItemSchema = z.object({
  ingredient: z.string().trim().toLowerCase().min(1).max(100),
  quantity: z.string().trim().max(20).optional(),
  unit: z.string().trim().toLowerCase().max(20).optional(),
  expiresAt: z.string().optional(),
  category: z.string().trim().max(50).optional(),
});

const cookingHistoryEntrySchema = z.object({
  recipeId: z.string().trim().min(1),
  recipeTitle: z.string().trim().min(1),
  cookedAt: z.string().optional(),
  servingsCooked: z.number().int().positive().optional(),
  nutritionPerServing: z
    .object({
      calories: z.number().min(0).max(100000).optional(),
      protein: z.number().min(0).max(10000).optional(),
      carbs: z.number().min(0).max(10000).optional(),
      fat: z.number().min(0).max(10000).optional(),
      fiber: z.number().min(0).max(10000).optional(),
      sugar: z.number().min(0).max(10000).optional(),
      sodium: z.number().min(0).max(1000000).optional(),
    })
    .optional(),
  rating: z.number().min(1).max(5).optional(),
  notes: z.string().trim().max(500).optional(),
});

export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    pantry: z.array(pantryItemSchema).max(500).optional(),
    // No 500 cap here: at the cap every profile save bricked. The
    // controller trims to the newest 500 instead of rejecting.
    cookingHistory: z.array(cookingHistoryEntrySchema).max(5000).optional(),
    dietaryPreferences: z.array(z.string().trim().max(40)).max(50).optional(),
    allergies: z.array(z.string().trim().max(40)).max(50).optional(),
    marketingOptIn: z.boolean().optional(),
    dietaryConsent: z.boolean().optional(),
    dismissedHints: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    // null clears the setting (back to recipe servings as default).
    householdSize: z.number().int().min(1).max(8).nullable().optional(),
    // Optimistic-concurrency preconditions (not update fields): the
    // updatedAt / profile version the client's snapshot was taken
    // from. A mismatch is a 409 in the controller, compared
    // atomically in the update filter.
    expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
    expectedVersion: z
      .union([
        z.number().int().min(0),
        z.string().regex(/^\d+$/, 'Your profile changed since it was loaded. Reload the page and try again.'),
      ])
      .optional(),
    expectedProfileVersion: z.number().int().min(0).optional(),
  })
  .refine(
    (v) =>
      [
        'name',
        'pantry',
        'cookingHistory',
        'dietaryPreferences',
        'allergies',
        'marketingOptIn',
        'dietaryConsent',
        'dismissedHints',
        'householdSize',
      ].some((field) => field in v),
    { message: 'There is nothing to save yet.' }
  );

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
