/**
 * Durable service-availability history (MongoDB), so the health/status
 * history and the admin AI-availability history survive restarts.
 *
 * Before this, both histories were in-process rings that reset on every
 * restart/deploy/sleep-wake — on Render's free tier that meant the
 * /status page almost always showed only the last few minutes. The
 * server disk is ephemeral, so samples go to MongoDB (the
 * ServiceAvailability collection, 30-day TTL), following the same
 * pattern as the OpsRunReport singleton reports.
 *
 * Design constraints:
 * - Recording must never slow down or fail a health probe: writes are
 *   fire-and-forget, skipped entirely when Mongo is not connected
 *   (mongoose would otherwise buffer the write for ~10 s), and every
 *   error is logged and swallowed. When Mongo itself is down, that
 *   sample simply is not persisted — the in-process ring still shows
 *   it until restart, and the gap is honest.
 * - Loading is best-effort with a short timeout for the same reason:
 *   a slow/unreachable Mongo must not hang /api/health. Callers hydrate
 *   their in-process ring once from here, then keep appending live.
 */
import mongoose from 'mongoose';
import {
  ServiceAvailability,
  type AvailabilitySource,
} from '../models/ServiceAvailability';
import { logger } from '../config/logger';

export interface AvailabilitySample {
  at: string; // ISO timestamp
  source: AvailabilitySource;
  status: 'ok' | 'degraded' | 'down' | null;
  mongo: 'ok' | 'unreachable' | null;
  ai: 'ok' | 'unreachable';
  aiModel: 'gemini' | 'fallback' | 'not_configured' | 'unknown' | null;
  aiLatencyMs: number | null;
}

const LOAD_TIMEOUT_MS = 1500;

let pendingWrites: Promise<void>[] = [];

function mongoConnected(): boolean {
  return mongoose.connection.readyState === 1;
}

/**
 * Persist one probe sample. Fire-and-forget: returns immediately, never
 * throws. Use flushAvailabilityWrites() in tests/shutdown to wait.
 */
export function recordAvailabilitySample(sample: AvailabilitySample): void {
  if (!mongoConnected()) return;
  const write = ServiceAvailability.create({
    at: new Date(sample.at),
    source: sample.source,
    status: sample.status,
    mongo: sample.mongo,
    ai: sample.ai,
    aiModel: sample.aiModel,
    aiLatencyMs: sample.aiLatencyMs,
  })
    .then(() => undefined)
    .catch((err: unknown) => {
      logger.error({ err }, 'Availability sample record failed');
    });
  pendingWrites.push(write);
  void write.finally(() => {
    pendingWrites = pendingWrites.filter((p) => p !== write);
  });
}

/** Wait for in-flight sample writes (tests, graceful shutdown). */
export async function flushAvailabilityWrites(): Promise<void> {
  await Promise.allSettled(pendingWrites);
}

/**
 * Load the most recent persisted samples, oldest first. With `source`
 * set, only that source; without it, both (the AI-availability view
 * counts health probes and admin probes alike). Returns null when
 * Mongo is disconnected, slow, or errors (callers retry hydration on a
 * later probe) and [] when the collection is genuinely empty —
 * history is a nice-to-have, never a reason to fail a health check.
 */
export async function loadAvailabilitySamples(
  limit: number,
  source?: AvailabilitySource
): Promise<AvailabilitySample[] | null> {
  if (!mongoConnected() || limit <= 0) return null;
  try {
    const query = ServiceAvailability.find(source ? { source } : {})
      .sort({ at: -1 })
      .limit(limit)
      .lean();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const docs = await Promise.race([
      query,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('availability load timeout')),
          LOAD_TIMEOUT_MS
        );
      }),
    ]).finally(() => clearTimeout(timer));
    return docs
      .map((d) => ({
        at: d.at.toISOString(),
        source: d.source,
        status: d.status,
        mongo: d.mongo,
        ai: d.ai,
        aiModel: d.aiModel,
        aiLatencyMs: d.aiLatencyMs,
      }))
      .reverse();
  } catch (err) {
    logger.error({ err }, 'Availability history load failed');
    return null;
  }
}
