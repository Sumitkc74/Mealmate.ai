import axios from 'axios';
import mongoose from 'mongoose';
import {
  getDeepHealth,
  resetHealthCache,
  HEALTH_CACHE_MS,
} from '../services/healthCheck';

jest.mock('axios');
jest.mock('mongoose', () => {
  // Minimal stand-ins so models/ServiceAvailability can load under the
  // mock: persistence is a no-op here (real persistence is covered by
  // availabilityHistory.test.ts against in-memory Mongo).
  class Schema {
    index(): void {}
  }
  const availabilityModel = {
    create: jest.fn().mockResolvedValue({}),
    find: jest.fn(() => ({
      sort: () => ({ limit: () => ({ lean: () => Promise.resolve([]) }) }),
    })),
  };
  return {
    __esModule: true,
    Schema,
    default: {
      connection: {
        readyState: 1,
        db: { admin: () => ({ ping: jest.fn().mockResolvedValue({ ok: 1 }) }) },
      },
      models: { ServiceAvailability: availabilityModel },
      model: () => availabilityModel,
    },
  };
});

const mockedAxiosGet = axios.get as jest.Mock;
const connection = mongoose.connection as unknown as {
  readyState: number;
  db: { admin: () => { ping: jest.Mock } } | undefined;
};

beforeEach(() => {
  jest.clearAllMocks();
  resetHealthCache();
  connection.readyState = 1;
  connection.db = { admin: () => ({ ping: jest.fn().mockResolvedValue({ ok: 1 }) }) };
  // Default: /health ok and /capabilities says Gemini is configured,
  // so the overall status can honestly be ok.
  mockedAxiosGet.mockImplementation((url: string) =>
    Promise.resolve(
      String(url).endsWith('/capabilities')
        ? { status: 200, data: { llm: { provider: 'gemini', available: true } } }
        : { status: 200, data: { success: true, model_loaded: true } }
    )
  );
});

describe('getDeepHealth probe logic', () => {
  it('ok only when Mongo, AI service and a known model all pass', async () => {
    const result = await getDeepHealth({
      mongo: async () => true,
      ai: async () => ({ ok: true, model: 'gemini' as const }),
    });
    expect(result.status).toBe('ok');
    expect(result.checks).toEqual({ mongo: 'ok', ai: 'ok', aiModel: 'gemini' });
  });

  it('degraded, not ok, when AI model availability is unknown', async () => {
    // A bare boolean probe (or a failed /capabilities check) knows
    // nothing about the model: claiming overall health would be false.
    const result = await getDeepHealth({
      mongo: async () => true,
      ai: async () => true,
    });
    expect(result.checks).toEqual({ mongo: 'ok', ai: 'ok', aiModel: 'unknown' });
    expect(result.status).toBe('degraded');
  });

  it('degraded when no model is configured; ok on a fallback model', async () => {
    const none = await getDeepHealth({
      mongo: async () => true,
      ai: async () => ({ ok: true, model: 'not_configured' as const }),
    });
    expect(none.status).toBe('degraded');
    const fallback = await getDeepHealth({
      mongo: async () => true,
      ai: async () => ({ ok: true, model: 'fallback' as const }),
    });
    expect(fallback.status).toBe('ok');
  });

  it('degraded when only AI fails or throws', async () => {
    const result = await getDeepHealth({
      mongo: async () => true,
      ai: async () => {
        throw new Error('timeout');
      },
    });
    expect(result.status).toBe('degraded');
    expect(result.checks).toEqual({
      mongo: 'ok',
      ai: 'unreachable',
      aiModel: 'unknown',
    });
  });

  it('down when Mongo fails, even if AI is fine', async () => {
    const result = await getDeepHealth({
      mongo: async () => false,
      ai: async () => true,
    });
    expect(result.status).toBe('down');
    expect(result.checks).toEqual({
      mongo: 'unreachable',
      ai: 'ok',
      aiModel: 'unknown',
    });
    expect(result.status).toBe('down');
  });
});

describe('getDeepHealth default probes + cache', () => {
  it('pings Mongo and the AI /health + /capabilities routes', async () => {
    const result = await getDeepHealth();
    expect(result.status).toBe('ok');
    // /health for the service, /capabilities for model config presence
    // (no Gemini call, no quota).
    expect(mockedAxiosGet).toHaveBeenCalledTimes(2);
    const urls = mockedAxiosGet.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => /\/health$/.test(u))).toBe(true);
    expect(urls.some((u) => /\/capabilities$/.test(u))).toBe(true);
    for (const call of mockedAxiosGet.mock.calls) {
      expect(call[1]).toMatchObject({ timeout: 2000 });
    }
  });

  it('reports mongo unreachable when not connected', async () => {
    connection.readyState = 0;
    const result = await getDeepHealth();
    expect(result.status).toBe('down');
    expect(result.checks.mongo).toBe('unreachable');
    expect(result.checks.ai).toBe('ok');
  });

  it('caches briefly so polling does not hammer dependencies', async () => {
    await getDeepHealth();
    await getDeepHealth();
    expect(mockedAxiosGet).toHaveBeenCalledTimes(2);

    const nowSpy = jest
      .spyOn(Date, 'now')
      .mockReturnValue(Date.now() + HEALTH_CACHE_MS + 1);
    try {
      await getDeepHealth();
      expect(mockedAxiosGet).toHaveBeenCalledTimes(4);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('reports AI unreachable when /health body says model not loaded', async () => {
    mockedAxiosGet.mockResolvedValue({
      status: 200,
      data: { success: false, model_loaded: false },
    });
    const result = await getDeepHealth();
    expect(result.status).toBe('degraded');
    expect(result.checks).toEqual({
      mongo: 'ok',
      ai: 'unreachable',
      aiModel: 'unknown',
    });
  });

  it('reports AI unreachable on a 503 from /health (waking or model down)', async () => {
    mockedAxiosGet.mockResolvedValue({ status: 503, data: { success: false } });
    const result = await getDeepHealth();
    expect(result.checks.ai).toBe('unreachable');
    expect(result.status).toBe('degraded');
  });
});

describe('AI service vs AI model distinction', () => {
  function mockAi(capabilities: unknown, healthStatus = 200) {
    mockedAxiosGet.mockImplementation((url: string) =>
      Promise.resolve(
        String(url).endsWith('/capabilities')
          ? { status: 200, data: capabilities }
          : { status: healthStatus, data: { success: healthStatus === 200, model_loaded: healthStatus === 200 } }
      )
    );
  }

  it('service up + Gemini configured reports aiModel gemini', async () => {
    mockAi({ llm: { provider: 'gemini', available: true, fallback_active: false } });
    const result = await getDeepHealth();
    expect(result.checks).toEqual({ mongo: 'ok', ai: 'ok', aiModel: 'gemini' });
    expect(result.status).toBe('ok');
  });

  it('service up + only a fallback provider reports aiModel fallback', async () => {
    mockAi({ llm: { provider: 'groq', available: true, fallback_active: true } });
    const result = await getDeepHealth();
    expect(result.checks.ai).toBe('ok');
    expect(result.checks.aiModel).toBe('fallback');
    expect(result.status).toBe('ok');
  });

  it('service up + no model configured is distinct from service down', async () => {
    mockAi({ llm: { provider: null, available: false, fallback_active: false } });
    const result = await getDeepHealth();
    expect(result.checks.ai).toBe('ok');
    expect(result.checks.aiModel).toBe('not_configured');
    // Service up but no model: degraded overall, never ok.
    expect(result.status).toBe('degraded');
  });

  it('capabilities probe failure (model unknown) is degraded, not ok', async () => {
    mockedAxiosGet.mockImplementation((url: string) =>
      String(url).endsWith('/capabilities')
        ? Promise.reject(new Error('timeout'))
        : Promise.resolve({ status: 200, data: { success: true, model_loaded: true } })
    );
    const result = await getDeepHealth();
    expect(result.checks).toEqual({ mongo: 'ok', ai: 'ok', aiModel: 'unknown' });
    expect(result.status).toBe('degraded');
  });

  it('service unreachable reports aiModel unknown, never a config claim', async () => {
    mockAi({ llm: { provider: 'gemini', available: true } }, 503);
    const result = await getDeepHealth();
    expect(result.checks.ai).toBe('unreachable');
    expect(result.checks.aiModel).toBe('unknown');
    expect(result.status).toBe('degraded');
  });
});

describe('probe history, uptime and incidents', () => {
  it('records probes, computes ok percent and groups incidents', async () => {
    const ok = {
      mongo: async () => true,
      ai: async () => ({ ok: true, model: 'gemini' as const }),
    };
    const degraded = { mongo: async () => true, ai: async () => false };
    const down = { mongo: async () => false, ai: async () => false };
    await getDeepHealth(ok);
    await getDeepHealth(degraded);
    await getDeepHealth(down);
    const result = await getDeepHealth(ok);
    expect(result.history).toHaveLength(4);
    expect(result.history.map((h) => h.status)).toEqual([
      'ok',
      'degraded',
      'down',
      'ok',
    ]);
    expect(result.uptime.samples).toBe(4);
    expect(result.uptime.okPercent).toBe(50);
    expect(result.uptime.since).toBe(result.history[0]!.at);
    expect(result.incidents).toHaveLength(1);
    expect(result.incidents[0]!.worstStatus).toBe('down');
    expect(result.incidents[0]!.checks).toBe(2);
    expect(result.incidents[0]!.endedAt).toBe(result.history[3]!.at);
  });

  it('an ongoing incident has endedAt null; reset clears history', async () => {
    const result = await getDeepHealth({
      mongo: async () => true,
      ai: async () => false,
    });
    expect(result.incidents).toHaveLength(1);
    expect(result.incidents[0]!.endedAt).toBeNull();
    resetHealthCache();
    const after = await getDeepHealth({
      mongo: async () => true,
      ai: async () => ({ ok: true, model: 'gemini' as const }),
    });
    expect(after.history).toHaveLength(1);
    expect(after.incidents).toHaveLength(0);
    expect(after.uptime.okPercent).toBe(100);
  });
});
