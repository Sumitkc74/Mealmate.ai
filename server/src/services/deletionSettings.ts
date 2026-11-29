import { env } from '../config/env';
import {
  DeletionSettings,
  DELETION_SETTINGS_KEY,
} from '../models/DeletionSettings';

/** The deletion-flow policy values, in days / counts. */
export interface DeletionSettingsValues {
  tokenTtlDays: number;
  graceDays: number;
  flagThreshold: number;
  suspensionDays: number;
  inactivityDays: number;
}

/** Defaults when no settings document has been saved yet. */
export const DELETION_SETTINGS_DEFAULTS: DeletionSettingsValues = {
  tokenTtlDays: 30,
  graceDays: 30,
  flagThreshold: 3,
  suspensionDays: 30,
  inactivityDays: 30,
};

/** One day in milliseconds — the single place day values become dates. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The live deletion-policy values, read at request time (these endpoints
 * are low-traffic, so no caching). The saved document is the source of
 * truth once it exists; until then the defaults apply — except
 * inactivityDays, whose initial default comes from the
 * DELETION_INACTIVITY_DAYS env var, so a value set in Render (e.g. 0
 * while live-testing the flow) keeps working until the admin saves in
 * the app. The env var never overrides a saved value.
 *
 * Deliberately a read, not a create: a plain GET (preview, policy)
 * must never write a settings document.
 */
export async function getDeletionSettings(): Promise<DeletionSettingsValues> {
  const doc = await DeletionSettings.findOne({ key: DELETION_SETTINGS_KEY }).lean();
  if (!doc) {
    return {
      ...DELETION_SETTINGS_DEFAULTS,
      inactivityDays: env.DELETION_INACTIVITY_DAYS,
    };
  }
  return {
    tokenTtlDays: doc.tokenTtlDays,
    graceDays: doc.graceDays,
    flagThreshold: doc.flagThreshold,
    suspensionDays: doc.suspensionDays,
    inactivityDays: doc.inactivityDays,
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
  const doc = await DeletionSettings.findOneAndUpdate(
    { key: DELETION_SETTINGS_KEY },
    { $set: patch },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
  ).lean();
  if (!doc) return getDeletionSettings();
  return {
    tokenTtlDays: doc.tokenTtlDays,
    graceDays: doc.graceDays,
    flagThreshold: doc.flagThreshold,
    suspensionDays: doc.suspensionDays,
    inactivityDays: doc.inactivityDays,
  };
}
