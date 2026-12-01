import { asyncHandler } from '../utils/asyncHandler';
import {
  getLoginSecuritySettings,
  upsertLoginSecuritySettings,
} from '../services/loginSecuritySettings';
import type { SecuritySettingsInput } from '../validators/adminSchemas';

/**
 * Read the sign-in lockout policy values (admin only). Returns the
 * saved values, or the defaults when nothing has been saved yet.
 */
export const getSecuritySettingsHandler = asyncHandler(async (_req, res) => {
  const settings = await getLoginSecuritySettings();
  res.json({ success: true, settings });
});

/** Save (partial) sign-in lockout policy values (admin only). */
export const updateSecuritySettings = asyncHandler<
  unknown,
  unknown,
  SecuritySettingsInput
>(async (req, res) => {
  const settings = await upsertLoginSecuritySettings(req.body);
  res.json({ success: true, settings });
});
