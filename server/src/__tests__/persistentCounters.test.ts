import { MongoGuestGenDemoCounterStore } from '../services/guestGenDemo';
import { PersistentRateLimitStore } from '../services/persistentRateLimitStore';
import { AiUsageCounter } from '../models/AiUsageCounter';
import {
  connectInMemoryDB,
  clearDB,
  disconnectInMemoryDB,
} from '../test/db';

beforeAll(async () => {
  await connectInMemoryDB();
});
afterEach(async () => {
  await clearDB();
});
afterAll(async () => {
  await disconnectInMemoryDB();
});

describe('persistent AI counters', () => {
  it('guest-demo caps survive a new store instance (restart)', async () => {
    const first = new MongoGuestGenDemoCounterStore();
    await expect(
      first.reserve('2026-12-30', '1.2.3.4', { perIp: 1, global: 2 })
    ).resolves.toMatchObject({ ok: true, perIp: 1, global: 1 });

    // A fresh instance stands in for a restarted/second server.
    const second = new MongoGuestGenDemoCounterStore();
    await expect(
      second.reserve('2026-12-30', '1.2.3.4', { perIp: 1, global: 2 })
    ).resolves.toEqual({ ok: false, reason: 'cappedIp' });
    await expect(second.counts('2026-12-30', '1.2.3.4')).resolves.toEqual({
      global: 1,
      perIp: 1,
    });
    // IPs are hashed at rest.
    const keys = (await AiUsageCounter.find().lean()).map((d) => d.key);
    expect(keys.join(' ')).not.toContain('1.2.3.4');
  });

  it('rolls back the per-IP count when the global cap is full', async () => {
    const store = new MongoGuestGenDemoCounterStore();
    await store.reserve('2026-12-30', 'a', { perIp: 3, global: 1 });
    await expect(
      store.reserve('2026-12-30', 'b', { perIp: 3, global: 1 })
    ).resolves.toEqual({ ok: false, reason: 'cappedGlobal' });
    await expect(store.counts('2026-12-30', 'b')).resolves.toEqual({
      global: 1,
      perIp: 0,
    });
  });

  it('rate-limit store counts across instances in one window', async () => {
    const a = new PersistentRateLimitStore('test-ai-cost');
    const b = new PersistentRateLimitStore('test-ai-cost');
    a.init({ windowMs: 15 * 60 * 1000 } as never);
    b.init({ windowMs: 15 * 60 * 1000 } as never);
    await expect(a.increment('user:123')).resolves.toMatchObject({ totalHits: 1 });
    await expect(b.increment('user:123')).resolves.toMatchObject({ totalHits: 2 });
    const keys = (await AiUsageCounter.find().lean()).map((d) => d.key);
    expect(keys.join(' ')).not.toContain('user:123');
  });

  it('global and auth stores count independently for the same key', async () => {
    const globalStore = new PersistentRateLimitStore('global-api');
    const authStore = new PersistentRateLimitStore('auth');
    globalStore.init({ windowMs: 15 * 60 * 1000 } as never);
    authStore.init({ windowMs: 15 * 60 * 1000 } as never);
    await expect(globalStore.increment('1.2.3.4')).resolves.toMatchObject({ totalHits: 1 });
    await expect(globalStore.increment('1.2.3.4')).resolves.toMatchObject({ totalHits: 2 });
    // Same caller key, different limiter: its own count, not the global one.
    await expect(authStore.increment('1.2.3.4')).resolves.toMatchObject({ totalHits: 1 });
    const keys = (await AiUsageCounter.find().lean()).map((d) => d.key);
    expect(keys.join(' ')).not.toContain('1.2.3.4');
  });
});

describe('persistent rate-limit fallback recovery', () => {
  it('reconciles outage hits into Mongo once, then clears them', async () => {
    const store = new PersistentRateLimitStore('test-reconcile');
    store.init({ windowMs: 15 * 60 * 1000 } as never);
    // Simulate two hits counted in memory while Mongo was down.
    const bucket = (store as never as { bucket(k: string): { key: string; resetTime: Date } })
      .bucket('user:9');
    const fallback = (store as never as { fallback: Map<string, unknown> }).fallback;
    fallback.set(bucket.key, { count: 2, resetTime: bucket.resetTime });
    // First successful write: 2 pending + 1 new = 3, fallback cleared.
    await expect(store.increment('user:9')).resolves.toMatchObject({ totalHits: 3 });
    expect(fallback.size).toBe(0);
    // Next hit counts once, not the pending hits again.
    await expect(store.increment('user:9')).resolves.toMatchObject({ totalHits: 4 });
  });

  it('does not double-fold pending hits when increments race during recovery', async () => {
    const store = new PersistentRateLimitStore('test-reconcile-race');
    store.init({ windowMs: 15 * 60 * 1000 } as never);
    // Simulate five hits counted in memory while Mongo was down.
    const bucket = (store as never as { bucket(k: string): { key: string; resetTime: Date } })
      .bucket('user:10');
    const fallback = (store as never as { fallback: Map<string, unknown> }).fallback;
    fallback.set(bucket.key, { count: 5, resetTime: bucket.resetTime });
    // Ten increments race on the first writes after recovery: the five
    // pending hits must fold exactly once, so the total is 5 + 10 = 15,
    // not 10 x (1 + 5). Only the claimer sees a jump; the rest count 1.
    const results = await Promise.all(
      Array.from({ length: 10 }, () => store.increment('user:10'))
    );
    expect(Math.max(...results.map((r) => r.totalHits))).toBe(15);
    expect(fallback.size).toBe(0);
    await expect(store.increment('user:10')).resolves.toMatchObject({ totalHits: 16 });
  });

  it('restores claimed pending hits when the recovery write fails', async () => {
    const store = new PersistentRateLimitStore('test-reconcile-failure');
    store.init({ windowMs: 15 * 60 * 1000 } as never);
    const bucket = (store as never as { bucket(k: string): { key: string; resetTime: Date } })
      .bucket('user:11');
    const fallback = (store as never as {
      fallback: Map<string, { count: number; resetTime: Date }>;
    }).fallback;
    fallback.set(bucket.key, { count: 2, resetTime: bucket.resetTime });
    // The recovery write fails: the two claimed hits plus this one go
    // back to the fallback instead of being lost.
    const spy = jest
      .spyOn(AiUsageCounter, 'findOneAndUpdate')
      .mockImplementationOnce((() => ({
        lean: async () => {
          throw new Error('mongo unavailable');
        },
      })) as never);
    try {
      await expect(store.increment('user:11')).resolves.toMatchObject({ totalHits: 3 });
    } finally {
      spy.mockRestore();
    }
    expect(fallback.get(bucket.key)?.count).toBe(3);
    // Next successful write folds the restored hits once: 3 + 1 = 4.
    await expect(store.increment('user:11')).resolves.toMatchObject({ totalHits: 4 });
    expect(fallback.size).toBe(0);
  });

  it('prunes expired fallback buckets instead of growing forever', async () => {
    const store = new PersistentRateLimitStore('test-prune');
    store.init({ windowMs: 15 * 60 * 1000 } as never);
    const fallback = (store as never as { fallback: Map<string, unknown> }).fallback;
    fallback.set('old:1', { count: 5, resetTime: new Date(Date.now() - 1000) });
    await store.increment('user:1');
    expect(fallback.has('old:1')).toBe(false);
  });

  it('counts concurrent increments atomically', async () => {
    const store = new PersistentRateLimitStore('test-concurrent');
    store.init({ windowMs: 15 * 60 * 1000 } as never);
    const results = await Promise.all(
      Array.from({ length: 20 }, () => store.increment('user:7'))
    );
    const hits = results.map((r) => r.totalHits).sort((a, b) => a - b);
    expect(hits).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });
});
