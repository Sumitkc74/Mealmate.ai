import axios from 'axios';
import mongoose from 'mongoose';
import {
  getDeepHealth,
  resetHealthCache,
  HEALTH_CACHE_MS,
} from '../services/healthCheck';
import { env } from '../config/env';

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
        ? {
            status: 200,
            data: { llm: { provider: 'gemini', available: true, model: 'gemini-test' } },
          }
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
    expect(result.checks).toEqual({
      mongo: 'ok',
      ai: 'ok',
      aiModel: 'gemini',
      aiProvider: null,
      aiModelName: null,
      aiInference: null,
    });
  });

  it('degraded, not ok, when AI model availability is unknown', async () => {
    // A bare boolean probe (or a failed /capabilities check) knows
    // nothing about the model: claiming overall health would be false.
    const result = await getDeepHealth({
      mongo: async () => true,
      ai: async () => true,
    });
    expect(result.checks).toEqual({
      mongo: 'ok',
      ai: 'ok',
      aiModel: 'unknown',
      aiProvider: null,
      aiModelName: null,
      aiInference: null,
    });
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
      aiProvider: null,
      aiModelName: null,
      aiInference: null,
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
      aiProvider: null,
      aiModelName: null,
      aiInference: null,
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
      aiProvider: null,
      aiModelName: null,
      aiInference: null,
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
    mockAi({
      llm: { provider: 'gemini', available: true, fallback_active: false, model: 'gemini-test' },
    });
    const result = await getDeepHealth();
    expect(result.checks).toEqual({
      mongo: 'ok',
      ai: 'ok',
      aiModel: 'gemini',
      aiProvider: 'gemini',
      aiModelName: 'gemini-test',
      aiInference: null,
    });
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
    expect(result.checks).toEqual({
      mongo: 'ok',
      ai: 'ok',
      aiModel: 'unknown',
      aiProvider: null,
      aiModelName: null,
      aiInference: null,
    });
    expect(result.status).toBe('degraded');
  });

  it('service unreachable reports aiModel unknown, never a config claim', async () => {
    mockAi({ llm: { provider: 'gemini', available: true } }, 503);
    const result = await getDeepHealth();
    expect(result.checks.ai).toBe('unreachable');
    expect(result.checks.aiModel).toBe('unknown');
    expect(result.status).toBe('degraded');
  });

  it('sends the AI service key to /capabilities and reports provider + model name', async () => {
    // Regression: /capabilities is not a public path on the AI
    // service, so without X-AI-Service-Key production answered 401
    // and the model read as "unknown" forever.
    const originalKey = env.AI_SERVICE_KEY;
    env.AI_SERVICE_KEY = 'test-service-key';
    try {
      mockedAxiosGet.mockImplementation((url: string, config?: { headers?: Record<string, string> }) => {
        if (String(url).endsWith('/capabilities')) {
          return Promise.resolve(
            config?.headers?.['X-AI-Service-Key'] === 'test-service-key'
              ? {
                  status: 200,
                  data: {
                    llm: {
                      provider: 'gemini',
                      available: true,
                      fallback_active: false,
                      model: 'gemini-2.5-flash',
                    },
                  },
                }
              : { status: 401, data: { success: false } }
          );
        }
        return Promise.resolve({ status: 200, data: { success: true, model_loaded: true } });
      });
      const result = await getDeepHealth();
      expect(result.status).toBe('ok');
      expect(result.checks).toEqual({
        mongo: 'ok',
        ai: 'ok',
        aiModel: 'gemini',
        aiProvider: 'gemini',
        aiModelName: 'gemini-2.5-flash',
        aiInference: null,
      });
    } finally {
      env.AI_SERVICE_KEY = originalKey;
    }
  });

  it('a configured fallback provider without fallback_active still reads as fallback', async () => {
    mockAi({ llm: { provider: 'groq', available: true, model: 'llama-test' } });
    const result = await getDeepHealth();
    expect(result.checks.aiModel).toBe('fallback');
    expect(result.checks.aiProvider).toBe('groq');
    expect(result.checks.aiModelName).toBe('llama-test');
    expect(result.status).toBe('ok');
  });


  it('exposes actual inference health and the last successful AI response', async () => {
    const lastSuccess = Math.floor(Date.parse('2026-12-27T08:00:00.000Z') / 1000);
    mockAi({
      llm: {
        provider: 'gemini',
        available: true,
        fallback_active: false,
        model: 'gemini-test',
        gemini_health: {
          configured: true,
          connectivity: 'ok',
          generation_verified: true,
          last_attempt_at: lastSuccess,
          last_success_at: lastSuccess,
          last_failure_at: null,
          last_error_kind: null,
          consecutive_failures: 0,
        },
      },
    });
    const result = await getDeepHealth();
    expect(result.status).toBe('ok');
    expect(result.checks.aiInference).toEqual({
      connectivity: 'ok',
      generationVerified: true,
      lastSuccessAt: '2026-12-27T08:00:00.000Z',
      lastFailureAt: null,
      lastErrorKind: null,
      consecutiveFailures: 0,
    });
  });

  it('a failed last inference attempt is degraded, not ok, even when configured', async () => {
    const lastSuccess = Math.floor(Date.parse('2026-12-26T08:00:00.000Z') / 1000);
    const lastFailure = Math.floor(Date.parse('2026-12-27T08:00:00.000Z') / 1000);
    mockAi({
      llm: {
        provider: 'gemini',
        available: true,
        fallback_active: false,
        model: 'gemini-test',
        gemini_health: {
          configured: true,
          connectivity: 'failed',
          generation_verified: true,
          last_attempt_at: lastFailure,
          last_success_at: lastSuccess,
          last_failure_at: lastFailure,
          last_error_kind: 'quota_exceeded',
          consecutive_failures: 3,
        },
      },
    });
    const result = await getDeepHealth();
    expect(result.checks.aiModel).toBe('gemini');
    expect(result.checks.aiInference?.connectivity).toBe('failed');
    expect(result.checks.aiInference?.lastSuccessAt).toBe('2026-12-26T08:00:00.000Z');
    expect(result.checks.aiInference?.lastErrorKind).toBe('quota_exceeded');
    expect(result.status).toBe('degraded');
  });

  it('no inference attempt yet is reported unknown and does not degrade alone', async () => {
    mockAi({
      llm: {
        provider: 'gemini',
        available: true,
        fallback_active: false,
        model: 'gemini-test',
        gemini_health: {
          configured: true,
          connectivity: 'unknown',
          generation_verified: false,
          last_attempt_at: null,
          last_success_at: null,
          last_failure_at: null,
          last_error_kind: null,
          consecutive_failures: 0,
        },
      },
    });
    const result = await getDeepHealth();
    expect(result.checks.aiInference?.connectivity).toBe('unknown');
    expect(result.checks.aiInference?.lastSuccessAt).toBeNull();
    expect(result.status).toBe('ok');
  });

  it('uptime separates fully-ok from core-ok and model-unconfirmed probes', async () => {
    const unknownModel = {
      mongo: async () => true,
      ai: async () => ({ ok: true, model: 'unknown' as const }),
    };
    await getDeepHealth(unknownModel);
    await getDeepHealth(unknownModel);
    const result = await getDeepHealth({
      mongo: async () => true,
      ai: async () => ({ ok: true, model: 'gemini' as const }),
    });
    // 0%-style misleading headline avoided: fully-ok is 33.3%, but
    // the core app and AI helper answered in every check, and the
    // two degraded probes were only "model not confirmed".
    expect(result.uptime.okPercent).toBe(33.3);
    expect(result.uptime.coreOkPercent).toBe(100);
    expect(result.uptime.aiOkPercent).toBe(100);
    expect(result.uptime.modelUnknownSamples).toBe(2);
    expect(result.incidents).toHaveLength(1);
    expect(result.incidents[0]!.kind).toBe('model_unknown');
    expect(result.incidents[0]!.worstStatus).toBe('degraded');
  });

  it('an AI-helper outage incident is ai_unavailable, not model_unknown', async () => {
    const result = await getDeepHealth({
      mongo: async () => true,
      ai: async () => false,
    });
    expect(result.incidents[0]!.kind).toBe('ai_unavailable');
    expect(result.uptime.coreOkPercent).toBe(100);
    expect(result.uptime.aiOkPercent).toBe(0);
    expect(result.uptime.modelUnknownSamples).toBe(0);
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
