import request from 'supertest';
import { createApp } from '../app';
import { getDeepHealth } from '../services/healthCheck';

jest.mock('../services/healthCheck', () => ({
  getDeepHealth: jest.fn(),
}));

const mockedGetDeepHealth = getDeepHealth as jest.Mock;

describe('GET /api/health', () => {
  const app = createApp();

  it('returns ok when Mongo and AI are reachable', async () => {
    mockedGetDeepHealth.mockResolvedValue({
      status: 'ok',
      checks: { mongo: 'ok', ai: 'ok', aiModel: 'gemini' },
      history: [
        {
          at: '2026-12-25T00:00:00.000Z',
          status: 'ok',
          mongo: 'ok',
          ai: 'ok',
          aiModel: 'gemini',
        },
      ],
      uptime: { samples: 1, okPercent: 100, since: '2026-12-25T00:00:00.000Z' },
      incidents: [],
    });
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      status: 'ok',
      checks: { mongo: 'ok', ai: 'ok', aiModel: 'gemini' },
      uptime: { samples: 1, okPercent: 100 },
      incidents: [],
      service: 'mealmate-server',
      env: 'test',
    });
    expect(res.body.history).toHaveLength(1);
    expect(typeof res.body.uptimeSeconds).toBe('number');
  });

  it('stays 200 with success true when only the AI service is unreachable', async () => {
    // Core app works without AI and the free-tier AI service sleeps
    // routinely; the keep-alive hook requires success: true.
    mockedGetDeepHealth.mockResolvedValue({
      status: 'degraded',
      checks: { mongo: 'ok', ai: 'unreachable' },
    });
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      status: 'degraded',
      checks: { mongo: 'ok', ai: 'unreachable' },
    });
  });

  it('returns 503 when Mongo is unreachable', async () => {
    mockedGetDeepHealth.mockResolvedValue({
      status: 'down',
      checks: { mongo: 'unreachable', ai: 'ok' },
    });
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      success: false,
      status: 'down',
      checks: { mongo: 'unreachable', ai: 'ok' },
    });
  });

  it('returns 404 for unknown routes', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });
});
