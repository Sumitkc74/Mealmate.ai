import mongoose, { Schema, Model, HydratedDocument } from 'mongoose';

/**
 * The sign-in lockout policy values the admin edits in the app
 * (/admin/settings): how many failed sign-ins lock an account, and for
 * how long. One singleton document, following the DeletionSettings
 * pattern: the saved value is the source of truth once the doc exists;
 * until then the defaults below apply.
 */
export interface ILoginSecuritySettings {
  key: string;
  /** Failed sign-ins before the account locks. */
  maxFailedLogins: number;
  /** How long the lock lasts, in minutes. */
  lockDurationMinutes: number;
  createdAt: Date;
  updatedAt: Date;
}

export type LoginSecuritySettingsDocument = HydratedDocument<ILoginSecuritySettings>;
export type LoginSecuritySettingsModel = Model<ILoginSecuritySettings>;

/** The singleton key: exactly one settings document ever exists. */
export const LOGIN_SECURITY_SETTINGS_KEY = 'login-security';

const LoginSecuritySettingsSchema = new Schema<
  ILoginSecuritySettings,
  LoginSecuritySettingsModel
>(
  {
    key: { type: String, required: true, unique: true, default: LOGIN_SECURITY_SETTINGS_KEY },
    maxFailedLogins: { type: Number, required: true, min: 1, max: 20, default: 5 },
    lockDurationMinutes: { type: Number, required: true, min: 1, max: 1440, default: 15 },
  },
  { timestamps: true }
);

export const LoginSecuritySettings =
  (mongoose.models.LoginSecuritySettings as LoginSecuritySettingsModel) ||
  mongoose.model<ILoginSecuritySettings, LoginSecuritySettingsModel>(
    'LoginSecuritySettings',
    LoginSecuritySettingsSchema
  );

export default LoginSecuritySettings;
