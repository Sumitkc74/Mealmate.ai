import mongoose, { Schema, Model, HydratedDocument } from 'mongoose';

/**
 * The deletion-flow policy values the admin edits in the app
 * (/admin/settings). One singleton document: the saved values are the
 * source of truth once the doc exists. Until then the defaults below
 * apply — except inactivityDays, whose initial default comes from the
 * DELETION_INACTIVITY_DAYS env var (see services/deletionSettings).
 */
export interface IDeletionSettings {
  key: string;
  /** How long a deletion confirmation / approval / report link stays valid. */
  tokenTtlDays: number;
  /** How long after confirmation / approval the account is deleted. */
  graceDays: number;
  /** Abuse flags against one requester before their account is suspended. */
  flagThreshold: number;
  /** How long a flagged requester's account stays suspended. */
  suspensionDays: number;
  /** How long an account must be inactive before it can be asked for deletion. */
  inactivityDays: number;
  createdAt: Date;
  updatedAt: Date;
}

export type DeletionSettingsDocument = HydratedDocument<IDeletionSettings>;
export type DeletionSettingsModel = Model<IDeletionSettings>;

/** The singleton key: exactly one settings document ever exists. */
export const DELETION_SETTINGS_KEY = 'deletion';

const DeletionSettingsSchema = new Schema<IDeletionSettings, DeletionSettingsModel>(
  {
    key: { type: String, required: true, unique: true, default: DELETION_SETTINGS_KEY },
    tokenTtlDays: { type: Number, required: true, min: 1, max: 365, default: 30 },
    graceDays: { type: Number, required: true, min: 1, max: 365, default: 30 },
    flagThreshold: { type: Number, required: true, min: 1, max: 10, default: 3 },
    suspensionDays: { type: Number, required: true, min: 1, max: 365, default: 30 },
    inactivityDays: { type: Number, required: true, min: 0, max: 365, default: 30 },
  },
  { timestamps: true }
);

export const DeletionSettings =
  (mongoose.models.DeletionSettings as DeletionSettingsModel) ||
  mongoose.model<IDeletionSettings, DeletionSettingsModel>(
    'DeletionSettings',
    DeletionSettingsSchema
  );

export default DeletionSettings;
