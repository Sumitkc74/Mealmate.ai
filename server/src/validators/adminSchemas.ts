import { z } from 'zod';

/**
 * The deletion-flow policy values, edited by the admin in the app.
 * Bounds are the typo guards: a day value above 365 or a flag threshold
 * above 10 is almost certainly a mistake, and the minimums keep the flow
 * working — a 0-day grace would delete immediately on approval and defeat
 * the safety window, while 0 inactivity stays allowed for testing (it
 * turns the inactivity rule off, same as the old env var did).
 */
export const deletionSettingsSchema = z
  .object({
    tokenTtlDays: z.number().int().min(1).max(365).optional(),
    graceDays: z.number().int().min(1).max(365).optional(),
    flagThreshold: z.number().int().min(1).max(10).optional(),
    suspensionDays: z.number().int().min(1).max(365).optional(),
    inactivityDays: z.number().int().min(0).max(365).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'No fields to update' });

export type DeletionSettingsInput = z.infer<typeof deletionSettingsSchema>;

/** One admin-targeted email (lift a suspension / unblock a contact). */
export const adminEmailSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
});

export type AdminEmailInput = z.infer<typeof adminEmailSchema>;

/** The eight deletion-request statuses (see the DeletionRequest model). */
export const deletionRequestStatuses = [
  'pending-confirmation',
  'pending-approval',
  'scheduled',
  'deleting',
  'cancelled',
  'rejected',
  'flagged',
  'completed',
] as const;

/** Optional ?status= filter for the admin deletion-requests list. */
export const deletionRequestsQuerySchema = z.object({
  status: z.enum(deletionRequestStatuses).optional(),
});

export type DeletionRequestsQueryInput = z.infer<
  typeof deletionRequestsQuerySchema
>;

/** One deletion request, by id (re-send the review email). */
export const adminRequestIdSchema = z.object({
  requestId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid request id'),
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
});

export type RecipeSuggestionsQueryInput = z.infer<
  typeof recipeSuggestionsQuerySchema
>;

/** One recipe suggestion, by :id in the URL (apply / discard). */
export const recipeSuggestionIdParamSchema = z.object({
  id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid suggestion id'),
});

export type RecipeSuggestionIdParamInput = z.infer<
  typeof recipeSuggestionIdParamSchema
>;
