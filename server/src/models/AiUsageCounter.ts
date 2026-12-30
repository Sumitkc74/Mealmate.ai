import mongoose, { Schema, Model, HydratedDocument } from 'mongoose';

/**
 * Durable usage counters (guest-demo daily caps and the global,
 * auth, and AI cost rate limiters), so restarts and multiple server instances share
 * the same counts instead of each resetting to zero. Keys are
 * hashed by callers where they contain an IP or account id.
 * TTL expiry removes each fixed-window bucket after it ends.
 */
export interface IAiUsageCounter {
  key: string;
  count: number;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type AiUsageCounterDocument = HydratedDocument<IAiUsageCounter>;
export type AiUsageCounterModel = Model<IAiUsageCounter>;

const AiUsageCounterSchema = new Schema<
  IAiUsageCounter,
  AiUsageCounterModel
>(
  {
    key: { type: String, required: true, unique: true },
    count: { type: Number, required: true, default: 0, min: 0 },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

AiUsageCounterSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const AiUsageCounter =
  (mongoose.models.AiUsageCounter as AiUsageCounterModel) ||
  mongoose.model<IAiUsageCounter, AiUsageCounterModel>(
    'AiUsageCounter',
    AiUsageCounterSchema
  );

export default AiUsageCounter;
