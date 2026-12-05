import mongoose, { Schema, Model, HydratedDocument } from 'mongoose';

/**
 * The outcome of the most recent run of one background job, for the
 * admin operations page (GET /api/admin/ops-status). One singleton
 * document per job key: every run overwrites it with the fresh result.
 * Until the first run there is no document, and the status says the job
 * has never run.
 *
 * The counts are the ones each job naturally produces, sharing a row
 * per key: RAG sync uses synced/skipped/failed, image repair uses
 * legacyChecked/repaired/skipped/normalizeChecked/normalized/
 * stillBroken, and the deletion sweep uses due/claimed/deleted/failed.
 * A job only ever writes its own key's row, so the shared `skipped`
 * and `failed` fields never mix between jobs.
 */
export type OpsJobKey = 'rag-sync' | 'image-repair' | 'deletion-sweep';

/** 'ok' ran clean; 'partial' ran but left work undone or errored on some items; 'failed' the run itself failed. */
export type OpsOutcome = 'ok' | 'partial' | 'failed';

export const OPS_JOB_KEYS: OpsJobKey[] = ['rag-sync', 'image-repair', 'deletion-sweep'];

export interface IOpsRunReport {
  key: string;
  lastRanAt: Date | null;
  outcome: OpsOutcome;
  /** RAG sync: recipes indexed into the AI service's index. */
  synced: number;
  /**
   * RAG sync: legacy skipped count (empty library now syncs as empty); image repair:
   * legacy recipes left alone (file still on disk / unexpected path).
   */
  skipped: number;
  /**
   * RAG sync: 1 when every retry failed; deletion sweep: claimed
   * requests whose delete threw.
   */
  failed: number;
  /** Image repair, legacy pass: legacy candidates found / rewritten. */
  legacyChecked: number;
  repaired: number;
  /** Image repair, normalize pass: param URLs found / stripped / bare form did not load. */
  normalizeChecked: number;
  normalized: number;
  stillBroken: number;
  /** Deletion sweep: due requests found / claimed (incl. stale reclaims) / accounts deleted. */
  due: number;
  claimed: number;
  deleted: number;
  createdAt: Date;
  updatedAt: Date;
}

export type OpsRunReportDocument = HydratedDocument<IOpsRunReport>;
export type OpsRunReportModel = Model<IOpsRunReport>;

const OpsRunReportSchema = new Schema<IOpsRunReport, OpsRunReportModel>(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      enum: OPS_JOB_KEYS,
    },
    lastRanAt: { type: Date, default: null },
    outcome: {
      type: String,
      required: true,
      enum: ['ok', 'partial', 'failed'],
      default: 'ok',
    },
    synced: { type: Number, required: true, default: 0 },
    skipped: { type: Number, required: true, default: 0 },
    failed: { type: Number, required: true, default: 0 },
    legacyChecked: { type: Number, required: true, default: 0 },
    repaired: { type: Number, required: true, default: 0 },
    normalizeChecked: { type: Number, required: true, default: 0 },
    normalized: { type: Number, required: true, default: 0 },
    stillBroken: { type: Number, required: true, default: 0 },
    due: { type: Number, required: true, default: 0 },
    claimed: { type: Number, required: true, default: 0 },
    deleted: { type: Number, required: true, default: 0 },
  },
  { timestamps: true }
);

export const OpsRunReport =
  (mongoose.models.OpsRunReport as OpsRunReportModel) ||
  mongoose.model<IOpsRunReport, OpsRunReportModel>(
    'OpsRunReport',
    OpsRunReportSchema
  );

export default OpsRunReport;
