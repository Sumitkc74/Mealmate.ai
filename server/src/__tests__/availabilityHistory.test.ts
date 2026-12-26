import mongoose from 'mongoose';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import {
  flushAvailabilityWrites,
  loadAvailabilitySamples,
  recordAvailabilitySample,
  type AvailabilitySample,
} from '../services/availabilityHistory';
import { getDeepHealth, resetHealthCache } from '../services/healthCheck';
import {
  aiHealthHistorySummary,
  hydrateAiHistory,
  recordAiHealth,
  resetAiHealthHistory,
} from '../services/aiMonitoring';
import { ServiceAvailability } from '../models/ServiceAvailability';

function healthSample(at: string, status: 'ok' | 'degraded' | 'down'): AvailabilitySample {
  return {
    at,
    source: 'health',
    status,
    mongo: status === 'down' ? 'unreachable' : 'ok',
    ai: status === 'ok' ? 'ok' : 'unreachable',
    aiModel: status === 'ok' ? 'gemini' : 'unknown',
    aiLatencyMs: status === 'ok' ? 120 : null,
  };
}

beforeAll(async () => {
  await connectInMemoryDB();
});

afterAll(async () => {
  await disconnectInMemoryDB();
});

beforeEach(async () => {
  await clearDB();
  resetHealthCache();
  resetAiHealthHistory();
});

describe('availability sample persistence', () => {
  it('records and loads samples oldest-first, with source filtering and limit', async () => {
    recordAvailabilitySample(healthSample('2026-12-25T00:00:00.000Z', 'ok'));
    recordAvailabilitySample(healthSample('2026-12-25T00:01:00.000Z', 'degraded'));
    recordAvailabilitySample({
      at: '2026-12-25T00:02:00.000Z',
      source: 'ai-probe',
      status: null,
      mongo: null,
      ai: 'unreachable',
      aiModel: null,
      aiLatencyMs: null,
    });
    await flushAvailabilityWrites();

    const all = await loadAvailabilitySamples(10);
    expect(all?.map((s) => s.at)).toEqual([
      '2026-12-25T00:00:00.000Z',
      '2026-12-25T00:01:00.000Z',
      '2026-12-25T00:02:00.000Z',
    ]);
    const healthOnly = await loadAvailabilitySamples(10, 'health');
    expect(healthOnly).toHaveLength(2);
    expect(healthOnly?.[0]).toMatchObject({ status: 'ok', aiLatencyMs: 120 });
    // Limit keeps the newest samples, still oldest-first.
    const newest = await loadAvailabilitySamples(1);
    expect(newest?.[0]?.at).toBe('2026-12-25T00:02:00.000Z');
  });

  it('returns [] for an empty collection and null for a non-positive limit', async () => {
    expect(await loadAvailabilitySamples(10)).toEqual([]);
    expect(await loadAvailabilitySamples(0)).toBeNull();
  });

  it('skips recording (and loading) while Mongo is disconnected', async () => {
    Object.defineProperty(mongoose.connection, 'readyState', {
      value: 0,
      configurable: true,
    });
    try {
      recordAvailabilitySample(healthSample('2026-12-25T00:00:00.000Z', 'ok'));
      await flushAvailabilityWrites();
      expect(await loadAvailabilitySamples(10)).toBeNull();
    } finally {
      // Remove the shadow so the real getter applies again.
      delete (mongoose.connection as unknown as Record<string, unknown>).readyState;
    }
    expect(mongoose.connection.readyState).toBe(1);
    expect(await ServiceAvailability.countDocuments()).toBe(0);
  });
});

describe('history survives a restart (hydration)', () => {
  it('health history reloads persisted probes after the ring is reset', async () => {
    recordAvailabilitySample(healthSample('2026-12-25T00:00:00.000Z', 'ok'));
    recordAvailabilitySample(healthSample('2026-12-25T00:01:00.000Z', 'degraded'));
    await flushAvailabilityWrites();

    // Simulate a restart: in-process ring and hydration flag cleared.
    resetHealthCache();
    const result = await getDeepHealth({
      mongo: async () => true,
      ai: async () => ({ ok: true, model: 'gemini' as const, latencyMs: 42 }),
    });
    expect(result.history.map((h) => h.status)).toEqual(['ok', 'degraded', 'ok']);
    expect(result.uptime.samples).toBe(3);
    expect(result.uptime.since).toBe('2026-12-25T00:00:00.000Z');
    expect(result.incidents).toHaveLength(1);
    expect(result.incidents[0]?.endedAt).toBe(result.history[2]?.at);

    // The new probe itself was persisted too.
    await flushAvailabilityWrites();
    const persisted = await loadAvailabilitySamples(10, 'health');
    expect(persisted).toHaveLength(3);
    expect(persisted?.[2]?.aiLatencyMs).toBe(42);
  });

  it('AI availability reloads persisted probes; admin probes persist, health-fed ones do not double', async () => {
    recordAvailabilitySample(healthSample('2026-12-25T00:00:00.000Z', 'ok'));
    recordAvailabilitySample(healthSample('2026-12-25T00:01:00.000Z', 'degraded'));
    await flushAvailabilityWrites();

    resetAiHealthHistory();
    await hydrateAiHistory();
    const summary = aiHealthHistorySummary();
    expect(summary.samples).toBe(2);
    expect(summary.availabilityPercent).toBe(50);
    expect(summary.consecutiveFailures).toBe(1);
    expect(summary.meanProbeLatencyMs).toBe(120);

    // Admin probe: persisted as its own ai-probe sample.
    recordAiHealth(true, 80, new Date('2026-12-25T00:02:00.000Z'));
    // Health-fed probe: ring only, the health sample carries it.
    recordAiHealth(true, 90, new Date('2026-12-25T00:03:00.000Z'), { persist: false });
    await flushAvailabilityWrites();
    const aiProbes = await loadAvailabilitySamples(10, 'ai-probe');
    expect(aiProbes).toHaveLength(1);
    expect(aiProbes?.[0]?.aiLatencyMs).toBe(80);
    expect(aiHealthHistorySummary().samples).toBe(4);
  });
});
