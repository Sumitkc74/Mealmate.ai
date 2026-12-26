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

  it('separates AI helper from AI model: service up, no model set up', async () => {
    vi.stubGlobal(
      'fetch',
      mockHealth({
        success: true,
        // Even if a server says ok, no model set up is not "everything working".
        status: 'ok',
        checks: { mongo: 'ok', ai: 'ok', aiModel: 'not_configured' },
      })
    );
    render(<HealthPage />);
    expect(await screen.findByText('No model set up')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /ai model/i })).toBeInTheDocument();
    expect(screen.getByText(/no ai model is set up behind it/i)).toBeInTheDocument();
    // Helper itself still shows Working; only the model is missing.
    expect(screen.getAllByText('Working')).toHaveLength(2);
    expect(screen.queryByText(/everything is working/i)).not.toBeInTheDocument();
    expect(screen.getByText(/mostly working — ai is unavailable/i)).toBeInTheDocument();
  });

  it('does not call it healthy when AI model availability is unknown', async () => {
    vi.stubGlobal(
      'fetch',
      mockHealth({
        success: true,
        status: 'ok',
        checks: { mongo: 'ok', ai: 'ok', aiModel: 'unknown' },
      })
    );
    render(<HealthPage />);
    expect(
      await screen.findByText(/mostly working — ai is unavailable/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/everything is working/i)).not.toBeInTheDocument();
    expect(screen.getByText('Unknown')).toBeInTheDocument();
  });

  it('shows Gemini ready, uptime, incidents and the resets-on-restart label', async () => {
    vi.stubGlobal(
      'fetch',
      mockHealth({
        success: true,
        status: 'ok',
        checks: { mongo: 'ok', ai: 'ok', aiModel: 'gemini' },
        history: [
          { at: '2026-12-25T00:00:00.000Z', status: 'degraded', mongo: 'ok', ai: 'unreachable', aiModel: 'unknown' },
          { at: '2026-12-25T00:05:00.000Z', status: 'ok', mongo: 'ok', ai: 'ok', aiModel: 'gemini' },
        ],
        uptime: { samples: 2, okPercent: 50, since: '2026-12-25T00:00:00.000Z' },
        incidents: [
          {
            startedAt: '2026-12-25T00:00:00.000Z',
            endedAt: '2026-12-25T00:05:00.000Z',
            worstStatus: 'degraded',
            checks: 1,
          },
        ],
      })
    );
    render(<HealthPage />);
    expect(await screen.findByText('Gemini ready')).toBeInTheDocument();
    expect(screen.getByText(/working in 50% of the last 2 checks/i)).toBeInTheDocument();
    expect(screen.getByText(/survives server\s+restarts/i)).toBeInTheDocument();
    expect(screen.getByText(/ai was unavailable/i)).toBeInTheDocument();
    expect(screen.getByText(/not a full uptime record/i)).toBeInTheDocument();
  });
});
