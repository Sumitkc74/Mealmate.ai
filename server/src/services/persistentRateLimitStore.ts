import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import type { Options, Store } from 'express-rate-limit';
import { AiUsageCounter } from '../models/AiUsageCounter';
import { logger } from '../config/logger';

/**
 * Mongo-backed fixed-window store for express-rate-limit.
 *
 * Counts survive restarts and are shared across instances. If
 * Mongo is briefly unreachable the store falls back to an
 * in-process counter for that window rather than failing every AI
 * request (reliability first); the fallback is logged and the
 * persistent count resumes on the next successful write. Keys are
 * hashed so account ids / IPs are not stored in plain text.
 */
export class PersistentRateLimitStore implements Store {
  private windowMs = 15 * 60 * 1000;
  private readonly fallback = new Map<string, { count: number; resetTime: Date }>();

  constructor(private readonly storePrefix: string) {}

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  private bucket(key: string, now = Date.now()): { key: string; resetTime: Date } {
    const start = Math.floor(now / this.windowMs) * this.windowMs;
    const hash = createHash('sha256').update(key).digest('hex');
    return {
      key: `${this.storePrefix}:${start}:${hash}`,
      resetTime: new Date(start + this.windowMs),
    };
  }

  private fallbackIncrement(bucketKey: string, resetTime: Date) {
    const current = this.fallback.get(bucketKey);
    const count = (current?.count ?? 0) + 1;
    this.fallback.set(bucketKey, { count, resetTime });
    return { totalHits: count, resetTime };
  }

  async increment(key: string) {
    const { key: bucketKey, resetTime } = this.bucket(key);
    if (mongoose.connection.readyState !== 1) {
      return this.fallbackIncrement(bucketKey, resetTime);
    }
    try {
      const doc = await AiUsageCounter.findOneAndUpdate(
        { key: bucketKey },
        {
          $inc: { count: 1 },
          $setOnInsert: { expiresAt: new Date(resetTime.getTime() + 60_000) },
        },
        { upsert: true, new: true }
      ).lean();
      return { totalHits: doc?.count ?? 1, resetTime };
    } catch (err) {
      logger.warn({ err }, 'Persistent rate-limit store unavailable; using memory fallback');
      return this.fallbackIncrement(bucketKey, resetTime);
    }
  }

  async decrement(key: string): Promise<void> {
    const { key: bucketKey } = this.bucket(key);
    const current = this.fallback.get(bucketKey);
    if (current) current.count = Math.max(0, current.count - 1);
    if (mongoose.connection.readyState !== 1) return;
    try {
      await AiUsageCounter.updateOne(
        { key: bucketKey, count: { $gt: 0 } },
        { $inc: { count: -1 } }
      );
    } catch {
      // Best effort: decrement only happens for skipped/failed hits.
    }
  }

  async resetKey(key: string): Promise<void> {
    const { key: bucketKey } = this.bucket(key);
    this.fallback.delete(bucketKey);
    if (mongoose.connection.readyState !== 1) return;
    try {
      await AiUsageCounter.deleteOne({ key: bucketKey });
    } catch {
      // Best effort.
    }
  }
}
