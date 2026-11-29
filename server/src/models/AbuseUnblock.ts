import mongoose, { Schema, Model, HydratedDocument } from 'mongoose';

/**
 * The moment the admin forgave a contact email's abuse flags — recorded
 * when a suspension is lifted or a blocked contact is unblocked.
 *
 * The flagged DeletionRequests are the audit trail and are never deleted,
 * so the block is derived from the flag count (see accountDeletion.ts).
 * Without this record, forgiving would be impossible: the old flags would
 * re-block the email the moment it was checked again. Flag counts only
 * consider flags raised after the latest unblock, so a later new flag
 * starts the count fresh instead of instantly re-blocking.
 */
export interface IAbuseUnblock {
  /** The forgiven contact email (lowercase). */
  contactEmail: string;
  /** Flags raised at or before this time no longer count. */
  unblockedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type AbuseUnblockDocument = HydratedDocument<IAbuseUnblock>;
export type AbuseUnblockModel = Model<IAbuseUnblock>;

const AbuseUnblockSchema = new Schema<IAbuseUnblock, AbuseUnblockModel>(
  {
    contactEmail: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    unblockedAt: { type: Date, required: true },
  },
  { timestamps: true }
);

export const AbuseUnblock =
  (mongoose.models.AbuseUnblock as AbuseUnblockModel) ||
  mongoose.model<IAbuseUnblock, AbuseUnblockModel>(
    'AbuseUnblock',
    AbuseUnblockSchema
  );

export default AbuseUnblock;
