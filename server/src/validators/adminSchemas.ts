import { z } from 'zod';

/**
 * The deletion-flow policy value, edited by the admin in the app.
 * Bounds are the typo guards: a day value above 365 is almost certainly
 * a mistake, and the minimum keeps the flow working — a 0-day grace
 * would delete immediately on scheduling and defeat the safety window.
 */
export const deletionSettingsSchema = z
  .object({
    graceDays: z.number().int().min(1).max(365).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'There is nothing to save yet.' });

export type DeletionSettingsInput = z.infer<typeof deletionSettingsSchema>;

/**
 * The sign-in lockout policy values, edited by the admin in the app.
 * Bounds are the typo guards: 1 failed attempt would lock on the
 * first typo, 20+ is no lockout at all in practice; a lock longer than
 * a day strands a real user with no self-serve recovery.
 */
export const securitySettingsSchema = z
  .object({
    maxFailedLogins: z.number().int().min(1).max(20).optional(),
    lockDurationMinutes: z.number().int().min(1).max(1440).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'There is nothing to save yet.' });

export type SecuritySettingsInput = z.infer<typeof securitySettingsSchema>;

/** The four deletion-request statuses (see the DeletionRequest model). */
export const deletionRequestStatuses = [
  'scheduled',
  'deleting',
  'cancelled',
  'completed',
] as const;

/** Optional ?status= filter for the admin deletion-requests list. */
export const deletionRequestsQuerySchema = z.object({
  status: z.enum(deletionRequestStatuses).optional(),
  limit: z.coerce.number().int().positive().max(500).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});

export type DeletionRequestsQueryInput = z.infer<
  typeof deletionRequestsQuerySchema
>;

/** One deletion request, by id (cancel a scheduled deletion). */
export const adminRequestIdSchema = z.object({
  requestId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'We could not find that deletion request.'),
});

export type AdminRequestIdInput = z.infer<typeof adminRequestIdSchema>;

/** The three recipe-suggestion statuses (see the RecipeSuggestion model). */
export const recipeSuggestionStatuses = [
  'pending',
  'applied',
  'discarded',
] as const;

/** Optional ?status= filter for the admin recipe-suggestions list. */
export const recipeSuggestionsQuerySchema = z.object({
  status: z.enum(recipeSuggestionStatuses).optional(),
  limit: z.coerce.number().int().positive().max(500).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});

export type RecipeSuggestionsQueryInput = z.infer<
  typeof recipeSuggestionsQuerySchema
>;

/** One recipe suggestion, by :id in the URL (apply / discard). */
export const recipeSuggestionIdParamSchema = z.object({
  id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'We could not find that suggestion.'),
});

export type RecipeSuggestionIdParamInput = z.infer<
  typeof recipeSuggestionIdParamSchema
>;

/** One queued recipe, by :id in the URL (approve). */
export const reviewQueueIdParamSchema = z.object({
  id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'We could not find that recipe.'),
});

export type ReviewQueueIdParamInput = z.infer<
  typeof reviewQueueIdParamSchema
>;

/** One deletion request, by :id in the URL (release). */
export const deletionRequestIdParamSchema = z.object({
  id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'We could not find that deletion request.'),
});

export type DeletionRequestIdParamInput = z.infer<
  typeof deletionRequestIdParamSchema
>;

/** One user, by :id in the URL (admin user management). */
export const adminUserIdParamSchema = z.object({
  id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'We could not find that user.'),
});

export type AdminUserIdParamInput = z.infer<typeof adminUserIdParamSchema>;

/** Optional ?search= for the admin users list (email or name). */
export const adminUsersQuerySchema = z.object({
  search: z.string().max(100).optional(),
  limit: z.coerce.number().int().positive().max(500).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});

export type AdminUsersQueryInput = z.infer<typeof adminUsersQuerySchema>;

/** New role for a user (admin only). */
export const adminUserRoleSchema = z.object({
  role: z.enum(['user', 'admin']),
});

export type AdminUserRoleInput = z.infer<typeof adminUserRoleSchema>;
