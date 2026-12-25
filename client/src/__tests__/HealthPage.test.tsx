import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HealthPage } from '@/pages/HealthPage';

function mockHealth(body: unknown, status = 200) {
  return vi.fn().mockResolvedValue({
    status,
    json: () => Promise.resolve(body),
  });
}

describe('HealthPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('explains a healthy service in plain English', async () => {
    vi.stubGlobal(
      'fetch',
      mockHealth({
        success: true,
        status: 'ok',
        checks: { mongo: 'ok', ai: 'ok' },
      })
    );
    render(<HealthPage />);
    expect(
      await screen.findByText(/everything is working/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/recipes, pantry and lists/i)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /ai helper/i })).toBeInTheDocument();
    expect(screen.getAllByText('Working')).toHaveLength(2);
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/health'),
      expect.anything()
    );
  });

  it('explains degraded AI without calling the app down', async () => {
    vi.stubGlobal(
      'fetch',
      mockHealth({
        success: true,
        status: 'degraded',
        checks: { mongo: 'ok', ai: 'unreachable' },
      })
    );
    render(<HealthPage />);
    expect(
      await screen.findByText(/mostly working — ai is unavailable/i)
    ).toBeInTheDocument();
    expect(screen.getByText('Not responding')).toBeInTheDocument();
  });

  it('reads the 503 body when the main service is down, and can re-check', async () => {
    const fetchMock = mockHealth(
      {
        success: false,
        status: 'down',
        checks: { mongo: 'unreachable', ai: 'ok' },
      },
      503
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<HealthPage />);
    expect(
      await screen.findByText(/not working right now/i)
    ).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /check again/i }));
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('says plainly when the check itself cannot reach the service', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    render(<HealthPage />);
    expect(
      await screen.findByText(/could not check the service/i)
    ).toBeInTheDocument();
  });
});
