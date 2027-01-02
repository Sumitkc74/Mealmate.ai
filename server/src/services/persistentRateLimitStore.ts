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

  private addToFallback(bucketKey: string, resetTime: Date, amount: number) {
    this.pruneFallback();
    const current = this.fallback.get(bucketKey);
    const count = (current?.count ?? 0) + amount;
    // Re-insert so Map order tracks recency for eviction.
    this.fallback.delete(bucketKey);
    this.fallback.set(bucketKey, { count, resetTime });
    this.pruneFallback();
    return { totalHits: count, resetTime };
  }

  private fallbackIncrement(bucketKey: string, resetTime: Date) {
    return this.addToFallback(bucketKey, resetTime, 1);
  }

  /**
   * Atomically claim the pending fallback hits for a bucket.
   * Synchronous (no await between read and delete), so when several
   * increments race to reconcile after an outage only the first one
   * claims the pending hits; the rest see none and cannot fold the
   * same hits into Mongo a second time. The caller must restore the
   * claimed hits to the fallback if its Mongo write fails.
   */
  private claimPending(bucketKey: string): number {
    const pending = this.fallback.get(bucketKey)?.count ?? 0;
    if (pending > 0) this.fallback.delete(bucketKey);
    return pending;
  }

  async increment(key: string) {
    const { key: bucketKey, resetTime } = this.bucket(key);
    if (mongoose.connection.readyState !== 1) {
      return this.fallbackIncrement(bucketKey, resetTime);
    }
    let pending = 0;
    try {
      // Reconcile: hits counted in memory while Mongo was down are
      // folded into the persistent count on the first successful
      // write for this bucket. Claim them synchronously, before the
      // await, so concurrent increments cannot fold them again; a
      // fallback hit recorded while this write is in flight stays in
      // the map and folds on a later write.
      this.pruneFallback();
      pending = this.claimPending(bucketKey);
      const doc = await AiUsageCounter.findOneAndUpdate(
        { key: bucketKey },
        {
          $inc: { count: 1 + pending },
          $setOnInsert: { expiresAt: new Date(resetTime.getTime() + 60_000) },
        },
        { upsert: true, new: true }
      ).lean();
      return { totalHits: doc?.count ?? 1 + pending, resetTime };
    } catch (err) {
      logger.warn({ err }, 'Persistent rate-limit store unavailable; using memory fallback');
      // The write failed, so the claimed pending hits were not folded
      // into Mongo: restore them plus this hit, merging with any
      // fallback hits recorded while the write was in flight, so a
      // later successful write folds each hit exactly once.
      return this.addToFallback(bucketKey, resetTime, pending + 1);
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
