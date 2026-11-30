import mongoose, { Schema, Model, HydratedDocument, Types } from 'mongoose';

/**
 * A deletion request from a user who cannot sign in (the in-app Privacy
 * delete needs a session, so locked-out users use this flow instead).
 *
 * Two paths, one record:
 * - Email-access path: the app emails a confirmation link to the registered
 *   address; clicking it moves the request to `scheduled`.
 * - Lost-email path: the request goes to the owner's inbox with the
 *   account's real details; on the review page the owner Approves (moves
 *   it to `scheduled`), Disapproves (moves it to `rejected`), or Flags it
 *   as abuse (moves it to `flagged` — nothing is deleted, and the
 *   requester earns a strike toward suspension). The account's registered
 *   email also gets a notice with a report link, so the real owner can
 *   report a false request themselves (also moves it to `flagged`, with
 *   the same strike).
 *
 * A strike only counts when the contact email is verified: after a
 * request is created, a verification link goes to the contact address,
 * and only a request whose contact email the requester proved they
 * control (`contactEmailVerified`) earns a strike when flagged. Without
 * that, anyone could get a stranger suspended by naming their address
 * as the contact on abusive requests.
 *
 * Once `scheduled`, `deleteAt` is set (approval/confirmation + 30 days) and
 * a server sweep deletes the account. The sweep first claims a due request
 * atomically (`deleting` + `claimedAt`) so a sign-in cancellation that lands
 * after the claim does not undo a deletion already in flight — only a
 * cancellation that succeeded before the claim is honored. Signing in at
 * any point while a request is live cancels it — the in-app Privacy page
 * is the way to delete instead.
 *
 * `requesterId` records the signed-in account that submitted the request,
 * when the form was submitted with a session (the form itself stays
 * public). A signed-out submission records none — the contact email is
 * the only attribution then, and only once it is verified.
 */
export type DeletionRequestStatus =
  | 'pending-confirmation'
  | 'pending-approval'
  | 'scheduled'
  | 'deleting'
  | 'cancelled'
  | 'rejected'
  | 'flagged'
  | 'completed';

export interface IDeletionRequest {
  /** The account to delete. */
  user: Types.ObjectId;
  /**
   * The signed-in account that submitted the request, when the form was
   * submitted with a session. Absent for signed-out submissions.
   */
  requesterId?: Types.ObjectId;
  /** Where to reach the requester (may differ from the registered email). */
  contactEmail: string;
  /**
   * Whether the requester proved they control the contact email, by
   * clicking the verification link sent to it. Only a verified contact
   * earns a strike when a request is flagged (see accountDeletion.ts).
   */
  contactEmailVerified: boolean;
  /** SHA-256 hash of the contact-verification token (never the raw token). */
  contactVerifyTokenHash?: string;
  /** Expiry of the contact-verification token. */
  contactVerifyTokenExpires?: Date;
  /** Display name the requester typed in (compared against the real one). */
  claimedName: string;
  /** A recipe the requester says they created (optional, for the review). */
  claimedRecipe?: string;
  /** Recipe choice, same semantics as DELETE /api/auth/me. */
  deleteRecipes: boolean;
  status: DeletionRequestStatus;
  /** SHA-256 hash of the confirmation token (never the raw token). */
  confirmTokenHash?: string;
  /** Expiry of the confirmation token. */
  confirmTokenExpires?: Date;
  /** SHA-256 hash of the owner's approval token (never the raw token). */
  approveTokenHash?: string;
  /** Expiry of the approval token. */
  approveTokenExpires?: Date;
  /**
   * SHA-256 hash of the victim's report token (never the raw token). Sent
   * to the account's registered email when a lost-email request is
   * created, so the real owner can report a false request. Same 30-day
   * TTL as the approval token.
   */
  reportTokenHash?: string;
  /** Expiry of the report token. */
  reportTokenExpiresAt?: Date;
  /** When the account is deleted (set when the request is scheduled). */
  deleteAt?: Date;
  /**
   * When the sweep claimed the request for deletion (status `deleting`).
   * A claim older than 10 minutes is stale — a crashed run's claim — and
   * the next sweep re-claims it instead of stranding the request.
   */
  claimedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type DeletionRequestDocument = HydratedDocument<IDeletionRequest>;
export type DeletionRequestModel = Model<IDeletionRequest>;

const DeletionRequestSchema = new Schema<IDeletionRequest, DeletionRequestModel>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    requesterId: { type: Schema.Types.ObjectId, ref: 'User' },
    contactEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    contactEmailVerified: { type: Boolean, default: false },
    contactVerifyTokenHash: { type: String, select: false },
    contactVerifyTokenExpires: { type: Date, select: false },
    claimedName: { type: String, required: true, trim: true, maxlength: 80 },
    claimedRecipe: { type: String, trim: true, maxlength: 120 },
    deleteRecipes: { type: Boolean, default: false },
    status: {
      type: String,
      enum: [
        'pending-confirmation',
        'pending-approval',
        'scheduled',
        'deleting',
        'cancelled',
        'rejected',
        'flagged',
        'completed',
      ],
      default: 'pending-confirmation',
    },
    // Token hashes + expiries. select:false so they are never returned by
    // default; the confirm/approve/report handlers select them explicitly.
    confirmTokenHash: { type: String, select: false },
    confirmTokenExpires: { type: Date, select: false },
    approveTokenHash: { type: String, select: false },
    approveTokenExpires: { type: Date, select: false },
    reportTokenHash: { type: String, select: false },
    reportTokenExpiresAt: { type: Date, select: false },
    deleteAt: { type: Date },
    claimedAt: { type: Date },
  },
  { timestamps: true }
);

// The sweep finds scheduled requests whose deleteAt has passed; sign-in
// cancellation finds a user's live requests.
DeletionRequestSchema.index({ status: 1, deleteAt: 1 });
DeletionRequestSchema.index({ user: 1, status: 1 });

export const DeletionRequest =
  (mongoose.models.DeletionRequest as DeletionRequestModel) ||
  mongoose.model<IDeletionRequest, DeletionRequestModel>(
    'DeletionRequest',
    DeletionRequestSchema
  );

export default DeletionRequest;
