import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { wakeServer, wakeAiService } from '@/lib/wakeBackends';

describe('wakeBackends', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('VITE_API_URL', 'http://localhost:5000/api');
    vi.stubEnv('VITE_AI_SERVICE_URL', 'http://localhost:8000');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('wakeServer pings only the server health endpoint', () => {
    wakeServer();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:5000/api/health', {
      mode: 'no-cors',
    });
  });

  it('wakeAiService pings only the ai-service health endpoint', () => {
    wakeAiService();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:8000/health', {
      mode: 'no-cors',
    });
  });

  it('skips the ai-service ping in dev when VITE_AI_SERVICE_URL is unset', () => {
    vi.stubEnv('VITE_AI_SERVICE_URL', undefined as never);

    wakeAiService();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('swallows fetch failures instead of throwing', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));

    expect(() => wakeServer()).not.toThrow();
    expect(() => wakeAiService()).not.toThrow();
    // Let the rejected promises settle; an unhandled rejection here
    // would fail the test run.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});
