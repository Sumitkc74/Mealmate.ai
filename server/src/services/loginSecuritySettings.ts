import {
  LoginSecuritySettings,
  LOGIN_SECURITY_SETTINGS_KEY,
} from '../models/LoginSecuritySettings';

/** The sign-in lockout policy values. */
export interface LoginSecuritySettingsValues {
  maxFailedLogins: number;
  lockDurationMinutes: number;
}

/** Defaults when no settings document has been saved yet. */
export const LOGIN_SECURITY_SETTINGS_DEFAULTS: LoginSecuritySettingsValues = {
  maxFailedLogins: 5,
  lockDurationMinutes: 15,
};

/**
 * The live lockout-policy values, read at request time (failed logins
 * are low-traffic, so no caching — same pattern as deletion settings).
 * The saved document is the source of truth once it exists; until then
 * the defaults apply.
 *
 * Deliberately a read, not a create: a plain GET must never write a
 * settings document.
 */
export async function getLoginSecuritySettings(): Promise<LoginSecuritySettingsValues> {
  const doc = await LoginSecuritySettings.findOne({
    key: LOGIN_SECURITY_SETTINGS_KEY,
  }).lean();
  if (!doc) {
    return { ...LOGIN_SECURITY_SETTINGS_DEFAULTS };
  }
  return {
    maxFailedLogins: doc.maxFailedLogins,
    lockDurationMinutes: doc.lockDurationMinutes,
  };
}

/**
 * Create the singleton (or update it) from a validated partial patch.
 * Missing fields keep their current value — or the schema default when
 * the document is created by this call.
 */
export async function upsertLoginSecuritySettings(
  patch: Partial<LoginSecuritySettingsValues>
): Promise<LoginSecuritySettingsValues> {
  // First-time concurrent upserts race on the unique key: both see no
  // document, both try to insert, one gets E11000. That is not a 500 —
  // retry, and the retry updates the winner's document.
  let doc = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      doc = await LoginSecuritySettings.findOneAndUpdate(
        { key: LOGIN_SECURITY_SETTINGS_KEY },
        { $set: patch },
        { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
      ).lean();
      break;
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (code !== 11000 || attempt === 2) throw err;
    }
  }
  if (!doc) return getLoginSecuritySettings();
  return {
    maxFailedLogins: doc.maxFailedLogins,
    lockDurationMinutes: doc.lockDurationMinutes,
  };
}

/**
 * Failed attempts only count inside a rolling window as long as the
 * admin-configured lock duration (15 minutes by default): a typo last
 * week must not combine with today's to lock the account. Entries at
 * or before the window start have decayed.
 */
export function unexpiredFailedLoginAttempts(
  attemptTimes: readonly Date[] | undefined,
  lockDurationMinutes: number,
  now = Date.now()
): Date[] {
  const cutoff = now - lockDurationMinutes * 60 * 1000;
  return (attemptTimes ?? []).filter((t) => t.getTime() > cutoff);
}
