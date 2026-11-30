import mongoose, { Schema, Model, HydratedDocument } from 'mongoose';

/**
 * The deletion-flow policy value the admin edits in the app
 * (/admin/settings): how long after a user deletes their account the
 * deletion actually happens. One singleton document: the saved value is
 * the source of truth once the doc exists; until then the default below
 * applies.
 */
export interface IDeletionSettings {
  key: string;
  /** How long after scheduling the account is deleted. */
  graceDays: number;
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
    graceDays: { type: Number, required: true, min: 1, max: 365, default: 30 },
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
