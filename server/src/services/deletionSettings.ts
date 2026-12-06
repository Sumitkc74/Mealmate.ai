import {
  DeletionSettings,
  DELETION_SETTINGS_KEY,
} from '../models/DeletionSettings';

/** The deletion-flow policy value, in days. */
export interface DeletionSettingsValues {
  graceDays: number;
}

/** Default when no settings document has been saved yet. */
export const DELETION_SETTINGS_DEFAULTS: DeletionSettingsValues = {
  graceDays: 30,
};

/** One day in milliseconds — the single place day values become dates. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The live deletion-policy value, read at request time (these endpoints
 * are low-traffic, so no caching). The saved document is the source of
 * truth once it exists; until then the default applies.
 *
 * Deliberately a read, not a create: a plain GET (policy) must never
 * write a settings document.
 */
export async function getDeletionSettings(): Promise<DeletionSettingsValues> {
  const doc = await DeletionSettings.findOne({ key: DELETION_SETTINGS_KEY }).lean();
  if (!doc) {
    return { ...DELETION_SETTINGS_DEFAULTS };
  }
  return {
    graceDays: doc.graceDays,
  };
}

/**
 * Create the singleton (or update it) from a validated partial patch.
 * Missing fields keep their current value — or the schema default when
 * the document is created by this call.
 */
export async function upsertDeletionSettings(
  patch: Partial<DeletionSettingsValues>
): Promise<DeletionSettingsValues> {
  // First-time concurrent upserts race on the unique key: both see no
  // document, both try to insert, one gets E11000. That is not a 500 —
  // retry, and the retry updates the winner's document.
  let doc = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      doc = await DeletionSettings.findOneAndUpdate(
        { key: DELETION_SETTINGS_KEY },
        { $set: patch },
        { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
      ).lean();
      break;
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (code !== 11000 || attempt === 2) throw err;
    }
  }
  if (!doc) return getDeletionSettings();
  return {
    graceDays: doc.graceDays,
  };
}
