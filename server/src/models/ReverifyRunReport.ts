import mongoose, { Schema, Model, HydratedDocument } from 'mongoose';

/**
 * The outcome of the most recent re-verify run, for the admin
 * re-verify status (GET /api/admin/reverify-status, shown on the
 * review-queue page). One singleton document: every run — the manual
 * "Run now" trigger and the 10-minute interval run — overwrites it
 * with the fresh result. Until the first run there is no document,
 * and the status says no run has been recorded yet.
 */
export interface IReverifyRunReport {
  key: string;
  lastRanAt: Date | null;
  /** Recipes the AI actually reviewed in this run. */
  checked: number;
  /** Recipes the AI verified in this run (they left the pending state). */
  cleared: number;
  /** Recipes still waiting for their AI check after this run. */
  stillPending: number;
  /** Recipes whose verification itself threw (left pending). */
  failed: number;
  /** Persisted run claim so manual + interval (or two instances) cannot overlap. */
  claimToken?: string;
  claimedAt?: Date;
  claimExpiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type ReverifyRunReportDocument = HydratedDocument<IReverifyRunReport>;
export type ReverifyRunReportModel = Model<IReverifyRunReport>;

/** The singleton key: exactly one re-verify run report ever exists. */
export const REVERIFY_RUN_REPORT_KEY = 'reverify-run';

const ReverifyRunReportSchema = new Schema<IReverifyRunReport, ReverifyRunReportModel>(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: REVERIFY_RUN_REPORT_KEY,
    },
    lastRanAt: { type: Date, default: null },
    checked: { type: Number, required: true, default: 0 },
    cleared: { type: Number, required: true, default: 0 },
    stillPending: { type: Number, required: true, default: 0 },
    failed: { type: Number, required: true, default: 0 },
    claimToken: { type: String },
    claimedAt: { type: Date },
    claimExpiresAt: { type: Date },
  },
  { timestamps: true }
);

export const ReverifyRunReport =
  (mongoose.models.ReverifyRunReport as ReverifyRunReportModel) ||
  mongoose.model<IReverifyRunReport, ReverifyRunReportModel>(
    'ReverifyRunReport',
    ReverifyRunReportSchema
  );

export default ReverifyRunReport;
