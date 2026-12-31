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
 * persistent count resumes on the next successful write, folding
 * the in-memory outage hits into Mongo (reconciled once, then
 * cleared). Fallback buckets expire with their window and are
 * capped, so a long outage cannot grow memory without bound.
 * Keys are
 * hashed so account ids / IPs are not stored in plain text.
 */
const MAX_FALLBACK_BUCKETS = 10_000;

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

  /** Drop expired fallback buckets; bound memory during a long outage. */
  private pruneFallback(now = Date.now()): void {
    for (const [key, entry] of this.fallback) {
      if (entry.resetTime.getTime() <= now) this.fallback.delete(key);
    }
    // Still oversized (many live keys in one window): evict oldest
    // first. Evicted counts are lost, which only loosens limiting
    // during an outage -- preferable to unbounded memory growth.
    while (this.fallback.size > MAX_FALLBACK_BUCKETS) {
      const oldest = this.fallback.keys().next().value;
      if (oldest === undefined) break;
      this.fallback.delete(oldest);
    }
  }

  private fallbackIncrement(bucketKey: string, resetTime: Date) {
    this.pruneFallback();
    const current = this.fallback.get(bucketKey);
    const count = (current?.count ?? 0) + 1;
    // Re-insert so Map order tracks recency for eviction.
    this.fallback.delete(bucketKey);
    this.fallback.set(bucketKey, { count, resetTime });
    this.pruneFallback();
    return { totalHits: count, resetTime };
  }

  async increment(key: string) {
    const { key: bucketKey, resetTime } = this.bucket(key);
    if (mongoose.connection.readyState !== 1) {
      return this.fallbackIncrement(bucketKey, resetTime);
    }
    try {
      // Reconcile: hits counted in memory while Mongo was down are
      // folded into the persistent count on the first successful
      // write for this bucket, then cleared so they count once.
      this.pruneFallback();
      const pending = this.fallback.get(bucketKey)?.count ?? 0;
      const doc = await AiUsageCounter.findOneAndUpdate(
        { key: bucketKey },
        {
          $inc: { count: 1 + pending },
          $setOnInsert: { expiresAt: new Date(resetTime.getTime() + 60_000) },
        },
        { upsert: true, new: true }
      ).lean();
      if (pending > 0) this.fallback.delete(bucketKey);
      return { totalHits: doc?.count ?? 1 + pending, resetTime };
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
