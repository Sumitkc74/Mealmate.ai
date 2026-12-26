import mongoose, { Schema, Model, HydratedDocument } from 'mongoose';

/**
 * One recorded service-availability probe, persisted so the health /
 * status history survives server restarts (Render's disk is ephemeral,
 * so a file would not; MongoDB is the durable store the app already
 * has). Written by services/availabilityHistory from the deep health
 * check (`source: 'health'`, the public /status history) and from
 * admin AI-monitoring probes (`source: 'ai-probe'`, AI availability
 * only — mongo/status stay null there because that probe does not
 * check them).
 *
 * Retention: a TTL index drops samples after 30 days, and readers only
 * ever load the most recent few hundred, so the collection stays tiny
 * (health probes are cached for 10 s, so at most ~8.6k rows/day under
 * constant polling, typically far fewer).
 */
export type AvailabilitySource = 'health' | 'ai-probe';

export interface IServiceAvailability {
  at: Date;
  source: AvailabilitySource;
  /** Overall health status; null for ai-probe samples. */
  status: 'ok' | 'degraded' | 'down' | null;
  mongo: 'ok' | 'unreachable' | null;
  ai: 'ok' | 'unreachable';
  aiModel: 'gemini' | 'fallback' | 'not_configured' | 'unknown' | null;
  /** Timed AI /health probe latency; null when unreachable/not timed. */
  aiLatencyMs: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ServiceAvailabilityDocument = HydratedDocument<IServiceAvailability>;
export type ServiceAvailabilityModel = Model<IServiceAvailability>;

const ServiceAvailabilitySchema = new Schema<
  IServiceAvailability,
  ServiceAvailabilityModel
>(
  {
    at: { type: Date, required: true },
    source: { type: String, required: true, enum: ['health', 'ai-probe'] },
    status: {
      type: String,
      enum: ['ok', 'degraded', 'down', null],
      default: null,
    },
    mongo: { type: String, enum: ['ok', 'unreachable', null], default: null },
    ai: { type: String, required: true, enum: ['ok', 'unreachable'] },
    aiModel: {
      type: String,
      enum: ['gemini', 'fallback', 'not_configured', 'unknown', null],
      default: null,
    },
    aiLatencyMs: { type: Number, default: null },
  },
  { timestamps: true }
);

// Readers load the newest samples per source; TTL bounds growth.
ServiceAvailabilitySchema.index({ source: 1, at: -1 });
ServiceAvailabilitySchema.index(
  { at: 1 },
  { expireAfterSeconds: 30 * 24 * 60 * 60 }
);

export const ServiceAvailability =
  (mongoose.models.ServiceAvailability as ServiceAvailabilityModel) ||
  mongoose.model<IServiceAvailability, ServiceAvailabilityModel>(
    'ServiceAvailability',
    ServiceAvailabilitySchema
  );

export default ServiceAvailability;
