import axios from 'axios';
import mongoose from 'mongoose';
import {
  getDeepHealth,
  resetHealthCache,
  HEALTH_CACHE_MS,
} from '../services/healthCheck';

jest.mock('axios');
jest.mock('mongoose', () => ({
  __esModule: true,
  default: {
    connection: {
      readyState: 1,
      db: { admin: () => ({ ping: jest.fn().mockResolvedValue({ ok: 1 }) }) },
    },
  },
}));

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
  mockedAxiosGet.mockResolvedValue({ status: 200 });
});

describe('getDeepHealth probe logic', () => {
  it('ok when both probes pass', async () => {
    const result = await getDeepHealth({
      mongo: async () => true,
      ai: async () => true,
    });
    expect(result).toEqual({ status: 'ok', checks: { mongo: 'ok', ai: 'ok' } });
  });

  it('degraded when only AI fails or throws', async () => {
    const result = await getDeepHealth({
      mongo: async () => true,
      ai: async () => {
        throw new Error('timeout');
      },
    });
    expect(result).toEqual({
      status: 'degraded',
      checks: { mongo: 'ok', ai: 'unreachable' },
    });
  });

  it('down when Mongo fails, even if AI is fine', async () => {
    const result = await getDeepHealth({
      mongo: async () => false,
      ai: async () => true,
    });
    expect(result).toEqual({
      status: 'down',
      checks: { mongo: 'unreachable', ai: 'ok' },
    });
  });
});

describe('getDeepHealth default probes + cache', () => {
  it('pings Mongo and the AI /health route', async () => {
    const result = await getDeepHealth();
    expect(result.status).toBe('ok');
    expect(mockedAxiosGet).toHaveBeenCalledTimes(1);
    expect(mockedAxiosGet.mock.calls[0][0]).toMatch(/\/health$/);
    expect(mockedAxiosGet.mock.calls[0][1]).toMatchObject({ timeout: 2000 });
  });

  it('reports mongo unreachable when not connected', async () => {
    connection.readyState = 0;
    const result = await getDeepHealth();
    expect(result).toEqual({
      status: 'down',
      checks: { mongo: 'unreachable', ai: 'ok' },
    });
  });

  it('caches briefly so polling does not hammer dependencies', async () => {
    await getDeepHealth();
    await getDeepHealth();
    expect(mockedAxiosGet).toHaveBeenCalledTimes(1);

    const nowSpy = jest
      .spyOn(Date, 'now')
      .mockReturnValue(Date.now() + HEALTH_CACHE_MS + 1);
    try {
      await getDeepHealth();
      expect(mockedAxiosGet).toHaveBeenCalledTimes(2);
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
    expect(result).toEqual({
      status: 'degraded',
      checks: { mongo: 'ok', ai: 'unreachable' },
    });
  });

  it('reports AI unreachable on a 503 from /health (waking or model down)', async () => {
    mockedAxiosGet.mockResolvedValue({ status: 503, data: { success: false } });
    const result = await getDeepHealth();
    expect(result.checks.ai).toBe('unreachable');
    expect(result.status).toBe('degraded');
  });
});
