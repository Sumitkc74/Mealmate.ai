import mongoose, { Schema, Model, HydratedDocument, Types } from 'mongoose';

/**
 * Proof an account was deleted, kept after the account itself is gone.
 *
 * Written in the same transaction as every account deletion (the
 * scheduled sweep and admin delete alike, including accounts with no
 * deletion request), so there is no window where the account is gone
 * but the tombstone is not. `_id` IS the deleted user's id: one
 * tombstone per account by construction, and a restore can match it
 * against backed-up user documents directly.
 *
 * Why it exists: a backup taken before a deletion still holds the
 * user, their meal plans, and their grocery lists. Without a
 * tombstone, restoring that backup resurrects the deleted account —
 * the completed deletion request (when one exists at all) does not
 * stop the importer upserting the user data, and an admin delete
 * leaves no request. Restore applies live + backup tombstones before
 * importing user data and suppresses everything owned by a
 * tombstoned id, so the deletion survives the restore. Tombstones
 * are part of the backup export (the `accounttombstones` collection),
 * so they also survive a clean-database recovery: restoring a newer
 * backup's tombstones and then an older backup cannot bring the
 * account back.
 *
 * Deliberately minimal — no email, no name: the id, when, and the
 * recipe choice the deletion applied (so a restore purging live data
 * for a tombstoned id treats their recipes the way the deletion did).
 */
export interface IAccountTombstone {
  /** The deleted account's id (also `_id`). */
  user: Types.ObjectId;
  /** Recipe choice the deletion applied. */
  deleteRecipes: boolean;
  /** When the account was deleted. */
  deletedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type AccountTombstoneDocument = HydratedDocument<IAccountTombstone>;
export type AccountTombstoneModel = Model<IAccountTombstone>;

const AccountTombstoneSchema = new Schema<
  IAccountTombstone,
  AccountTombstoneModel
>(
  {
    user: { type: Schema.Types.ObjectId, required: true },
    deleteRecipes: { type: Boolean, default: false },
    deletedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

export const AccountTombstone =
  (mongoose.models.AccountTombstone as AccountTombstoneModel) ||
  mongoose.model<IAccountTombstone, AccountTombstoneModel>(
    'AccountTombstone',
    AccountTombstoneSchema
  );

export default AccountTombstone;
