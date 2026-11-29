import { asyncHandler } from '../utils/asyncHandler';
import {
  getDeletionSettings,
  upsertDeletionSettings,
} from '../services/deletionSettings';
import type { DeletionSettingsInput } from '../validators/adminSchemas';

/**
 * Read the deletion-flow policy values (admin only). Returns the saved
 * values, or the defaults when nothing has been saved yet.
 */
export const getDeletionSettingsHandler = asyncHandler(async (_req, res) => {
  const settings = await getDeletionSettings();
  res.json({ success: true, settings });
});

/** Save (partial) deletion-flow policy values (admin only). */
export const updateDeletionSettings = asyncHandler<
  unknown,
  unknown,
  DeletionSettingsInput
>(async (req, res) => {
  const settings = await upsertDeletionSettings(req.body);
  res.json({ success: true, settings });
});

/**
 * The two day values the public deletion pages promise (request page
 * intro: "deleted N days later"). Public — the numbers are already
 * disclosed in the deletion emails, so there is nothing to protect here.
 */
export const getDeletionPolicy = asyncHandler(async (_req, res) => {
  const settings = await getDeletionSettings();
  res.json({
    success: true,
    policy: { graceDays: settings.graceDays, tokenTtlDays: settings.tokenTtlDays },
  });
});
