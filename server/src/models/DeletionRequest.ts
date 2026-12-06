import mongoose, { Schema, Model, HydratedDocument, Types } from 'mongoose';

/**
 * A self-service account deletion, scheduled from the in-app Privacy
 * page (DELETE /api/auth/me) by the signed-in owner. Nothing is deleted
 * at schedule time: the account stays intact until `deleteAt`, and the
 * owner can recover it any time before then by signing in and cancelling
 * (POST /api/auth/cancel-deletion), or the admin can cancel it from the
 * deletion-requests list.
 *
 * Only the owner can create one — there is no public request form — so
 * there are no tokens, no contact emails, and no abuse machinery on this
 * record. The recipe choice (`deleteRecipes`) is stored here and applied
 * by the sweep, so recovering restores everything.
 *
 * Once `scheduled`, `deleteAt` is set (scheduling + the grace period
 * from the deletion settings) and a server sweep deletes the account. The
 * sweep first claims a due request atomically (`deleting` + `claimedAt`)
 * so a cancellation that lands after the claim does not undo a deletion
 * already in flight — only a cancellation that succeeded before the
 * claim is honored.
 */
export type DeletionRequestStatus =
  | 'scheduled'
  | 'deleting'
  | 'cancelled'
  | 'completed';

export interface IDeletionRequest {
  /** The account to delete. */
  user: Types.ObjectId;
  /** Recipe choice, same semantics as DELETE /api/auth/me. */
  deleteRecipes: boolean;
  status: DeletionRequestStatus;
  /** When the account is deleted (set when the request is scheduled). */
  deleteAt?: Date;
  /**
   * When the sweep claimed the request for deletion (status `deleting`).
   * A claim older than 10 minutes is stale — a crashed run's claim — and
   * the next sweep re-claims it instead of stranding the request.
   */
  claimedAt?: Date;
  /**
   * Set by a backup restore: the request came in with the backup and
   * has not been released by an admin yet. The sweep skips held
   * requests entirely — a restore must never act on a deletion
   * decision it cannot see (e.g. a cancellation made after the backup
   * was taken). Only the sweep is blocked: the owner can still cancel
   * a held `scheduled` request, and the admin can cancel or release it.
   */
  heldForReview: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type DeletionRequestDocument = HydratedDocument<IDeletionRequest>;
export type DeletionRequestModel = Model<IDeletionRequest>;

const DeletionRequestSchema = new Schema<IDeletionRequest, DeletionRequestModel>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    deleteRecipes: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ['scheduled', 'deleting', 'cancelled', 'completed'],
      default: 'scheduled',
    },
    deleteAt: { type: Date },
    claimedAt: { type: Date },
    heldForReview: { type: Boolean, default: false },
  },
  { timestamps: true }
);

// The sweep finds scheduled requests whose deleteAt has passed; the
// recovery endpoints find a user's scheduled request.
DeletionRequestSchema.index({ status: 1, deleteAt: 1 });
DeletionRequestSchema.index({ user: 1, status: 1 });

// At most one live scheduled request per user: two concurrent schedules
// cannot both land (the second create fails with a duplicate-key error,
// which the schedule path maps to the existing 409). History is
// unrestricted — cancelled/completed requests never match the filter.
DeletionRequestSchema.index(
  { user: 1 },
  { unique: true, partialFilterExpression: { status: 'scheduled' } }
);

// Same guarantee across the whole live window, not just 'scheduled': a
// second schedule while the sweep has claimed the first ('deleting')
// must not create an orphan request for an account being deleted.
// Explicit name so it can be built alongside the older scheduled-only
// index above without a name conflict.
DeletionRequestSchema.index(
  { user: 1 },
  {
    unique: true,
    name: 'one_live_deletion_per_user',
    partialFilterExpression: { status: { $in: ['scheduled', 'deleting'] } },
  }
);

export const DeletionRequest =
  (mongoose.models.DeletionRequest as DeletionRequestModel) ||
  mongoose.model<IDeletionRequest, DeletionRequestModel>(
    'DeletionRequest',
    DeletionRequestSchema
  );

export default DeletionRequest;
