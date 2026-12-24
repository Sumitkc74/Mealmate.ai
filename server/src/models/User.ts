import mongoose, { Schema, Model, HydratedDocument, Types } from 'mongoose';
import bcrypt from 'bcryptjs';

export interface IPantryItem {
  ingredient: string;
  quantity?: string;
  unit?: string;
  addedAt: Date;
  expiresAt?: Date;
  category?: string;
}

export interface ICookingHistoryEntry {
  recipeId: string;
  recipeTitle: string;
  cookedAt: Date;
  servingsCooked?: number;
  /** Per-serving nutrition snapshot from when it was cooked. */
  nutritionPerServing?: {
    calories?: number; protein?: number; carbs?: number; fat?: number;
    fiber?: number; sugar?: number; sodium?: number;
  };
  rating?: number;
  notes?: string;
}

export interface IUser {
  name: string;
  email: string;
  password: string;
  role: 'user' | 'admin';
  pantry: IPantryItem[];
  cookingHistory: ICookingHistoryEntry[];
  dietaryPreferences: string[];
  allergies: string[];
  /** Recipes this user saved with the heart toggle. */
  favoriteRecipes: Types.ObjectId[];
  termsAcceptedAt?: Date;
  dietaryConsentAt?: Date;
  marketingOptIn?: boolean;
  /** SHA-256 hash of the active password-reset token (never the raw token). */
  passwordResetToken?: string;
  /** Expiry of the active password-reset token. */
  passwordResetExpires?: Date;
  /**
   * Hashes of the most recent password-reset tokens (capped, newest
   * last). Issuing a second link appends instead of replacing, so a
   * concurrent forgot-password/admin reset does not invalidate the
   * first link; a successful reset clears the whole list (single-use
   * for every outstanding link). The legacy single-token fields above
   * mirror the newest entry for older readers.
   */
  passwordResetTokens?: Array<{ tokenHash: string; expiresAt: Date }>;
  /**
   * Optimistic-concurrency version for profile-array writes. Bumped
   * atomically ($inc) on every PATCH /auth/me; exposed in the profile
   * JSON so a client can send it back as expectedProfileVersion.
   */
  profileVersion: number;
  /**
   * Lockout epoch, bumped ($inc) whenever the failed-login state is
   * cleared (successful login, password reset, admin unlock). A failed
   * login only counts if the epoch it read is still current, so an
   * attempt that started before a reset/unlock cannot re-lock the
   * account afterwards with a stale count.
   */
  loginLockEpoch: number;
  /**
   * Token version, embedded in every JWT. Bumped on password reset/change so
   * all previously issued tokens are invalidated at once (a stolen token
   * stops working the moment the user resets their password).
   */
  tokenVersion: number;
  /**
   * Set by a backup restore for an account with no live copy
   * (clean-database recovery): the restored password hash is replaced
   * with an unusable value, so the backup-era password — which may
   * have been changed after the backup was taken — never works. The
   * account must set a new password through the forgot-password flow;
   * a successful reset clears this. Accounts restored over a live
   * copy keep the live hash and never get this flag from a restore.
   */
  passwordResetRequired?: boolean;
  /** Unexpired failed login attempts (resets on a successful login). */
  failedLoginAttempts: number;
  /** When each unexpired failed login happened; old entries decay. */
  failedLoginAttemptTimes?: Date[];
  /** Account locked until this time after too many failed logins. */
  lockUntil?: Date;
  /** Last successful sign-in (set on login and register). */
  lastSignInAt?: Date;
  /**
   * Keys of first-time hints the user has dismissed (see
   * client/src/hooks/useDismissibleHint.ts). One entry per hint; a key
   * present here means that hint never shows again for this account.
   */
  dismissedHints?: string[];
  /** People usually cooked for (1-8); default servings to cook. */
  householdSize?: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface IUserMethods {
  comparePassword(candidate: string): Promise<boolean>;
  toSafeJSON(): Omit<IUser, 'password'> & { id: string };
}

export type UserDocument = HydratedDocument<IUser, IUserMethods>;
export type UserModel = Model<IUser, Record<string, never>, IUserMethods>;

const PantryItemSchema = new Schema<IPantryItem>(
  {
    ingredient: { type: String, required: true, trim: true, lowercase: true, maxlength: 100 },
    quantity: { type: String, trim: true, maxlength: 20 },
    unit: { type: String, trim: true, lowercase: true, maxlength: 20 },
    addedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date },
    category: { type: String, trim: true },
  },
  { _id: false }
);

const CookingHistorySchema = new Schema<ICookingHistoryEntry>(
  {
    recipeId: { type: String, required: true, trim: true },
    recipeTitle: { type: String, required: true, trim: true },
    cookedAt: { type: Date, default: Date.now },
    servingsCooked: { type: Number, min: 1 },
    nutritionPerServing: {
      type: new Schema(
        {
          calories: { type: Number, min: 0 },
          protein: { type: Number, min: 0 },
          carbs: { type: Number, min: 0 },
          fat: { type: Number, min: 0 },
          fiber: { type: Number, min: 0 },
          sugar: { type: Number, min: 0 },
          sodium: { type: Number, min: 0 },
        },
        { _id: false }
      ),
      default: undefined,
    },
    rating: { type: Number, min: 1, max: 5 },
    notes: { type: String, trim: true, maxlength: 500 },
  },
  { _id: false }
);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const UserSchema = new Schema<IUser, UserModel, IUserMethods>(
  {
    name: { type: String, required: [true, 'Name is required'], trim: true, minlength: 2, maxlength: 80 },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [EMAIL_REGEX, 'Invalid email address'],
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: [8, 'Password must be at least 8 characters'],
      select: false, // never return by default
    },
    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    pantry: { type: [PantryItemSchema], default: [] },
    cookingHistory: { type: [CookingHistorySchema], default: [] },
    dietaryPreferences: {
      type: [String],
      default: [],
      validate: {
        validator: (arr: string[]) => arr.every((s) => s.length <= 40),
        message: 'Each dietary preference must be 40 characters or fewer',
      },
    },
    allergies: { type: [String], default: [] },
    favoriteRecipes: { type: [{ type: Schema.Types.ObjectId, ref: 'Recipe' }], default: [] },
    termsAcceptedAt: { type: Date, default: Date.now },
    dietaryConsentAt: { type: Date },
    marketingOptIn: { type: Boolean, default: false },
    // Password-reset token hash + expiry. select:false so they are never
    // returned by default; the reset handler selects them explicitly.
    passwordResetToken: { type: String, select: false },
    passwordResetExpires: { type: Date, select: false },
    passwordResetTokens: {
      type: [
        new Schema(
          {
            tokenHash: { type: String, required: true },
            expiresAt: { type: Date, required: true },
          },
          { _id: false }
        ),
      ],
      default: [],
      select: false,
    },
    profileVersion: { type: Number, default: 0 },
    loginLockEpoch: { type: Number, default: 0, select: false },
    // Bumped on password reset/change to invalidate all prior JWTs.
    tokenVersion: { type: Number, default: 0 },
    passwordResetRequired: { type: Boolean, default: false },
    // Per-account brute-force protection: consecutive failed logins, and a
    // lockout timestamp once the threshold is hit. select:false so they are
    // never returned; the login handler selects them explicitly.
    failedLoginAttempts: { type: Number, default: 0, select: false },
    failedLoginAttemptTimes: { type: [Date], default: [], select: false },
    lockUntil: { type: Date, select: false },
    lastSignInAt: { type: Date },
    dismissedHints: { type: [String], default: [] },
    householdSize: { type: Number, min: 1, max: 8 },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: Record<string, unknown>) => {
        ret.id = ret._id;
        // Client optimistic-concurrency precondition field: mirrors
        // profileVersion (the client sends it back as expectedVersion).
        ret.version =
          typeof ret.profileVersion === 'number' ? ret.profileVersion : 0;
        delete ret._id;
        delete ret.__v;
        delete ret.password;
        delete ret.passwordResetToken;
        delete ret.passwordResetExpires;
        delete ret.passwordResetTokens;
        delete ret.loginLockEpoch;
        delete ret.failedLoginAttempts;
        delete ret.failedLoginAttemptTimes;
        delete ret.lockUntil;
        return ret;
      },
    },
  }
);

// Indexes (email uniqueness already declared via `unique: true` above)

// Hash password before save (only when modified)
UserSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

UserSchema.methods.comparePassword = async function (candidate: string): Promise<boolean> {
  return bcrypt.compare(candidate, this.password);
};

UserSchema.methods.toSafeJSON = function () {
  const obj = this.toJSON();
  return obj as unknown as ReturnType<IUserMethods['toSafeJSON']>;
};

export const User =
  (mongoose.models.User as UserModel) ||
  mongoose.model<IUser, UserModel>('User', UserSchema);

export default User;

/** Outstanding reset links kept per account (newest wins beyond this). */
export const MAX_PASSWORD_RESET_TOKENS = 3;

/**
 * Issue a password-reset token atomically: append its hash to the
 * outstanding list (pruning expired entries, capped at
 * MAX_PASSWORD_RESET_TOKENS) and mirror it into the legacy
 * single-token fields. Appending — not replacing — means a second
 * concurrent issuance (forgot-password + admin reset, or two
 * forgot-password submits) does not invalidate the first link; every
 * outstanding link dies together when one is successfully used.
 * Returns false when the account no longer exists.
 */
export async function issuePasswordResetToken(
  userId: string,
  tokenHash: string,
  expiresAt: Date
): Promise<boolean> {
  const now = new Date();
  const result = await User.updateOne({ _id: userId }, [
    {
      $set: {
        passwordResetTokens: {
          $slice: [
            {
              $concatArrays: [
                {
                  $filter: {
                    input: { $ifNull: ['$passwordResetTokens', []] },
                    as: 't',
                    cond: { $gt: ['$$t.expiresAt', now] },
                  },
                },
                [{ tokenHash, expiresAt }],
              ],
            },
            -MAX_PASSWORD_RESET_TOKENS,
          ],
        },
        passwordResetToken: tokenHash,
        passwordResetExpires: expiresAt,
      },
    },
  ] as never);
  return result.matchedCount > 0;
}
