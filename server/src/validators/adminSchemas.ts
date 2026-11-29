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
