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
    expect(screen.getByRole('heading', { name: 'AI model' })).toBeInTheDocument();
    expect(screen.getByText(/no ai model is set up behind it/i)).toBeInTheDocument();
    // Helper itself still shows Working; only the model is missing.
    expect(screen.getAllByText('Working')).toHaveLength(2);
    expect(screen.queryByText(/everything is working/i)).not.toBeInTheDocument();
    expect(
      screen.getByText(/mostly working — no ai model set up/i)
    ).toBeInTheDocument();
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
    // Unknown is "not confirmed", not a claimed outage.
    expect(
      await screen.findByText(/mostly working — ai model not confirmed/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/everything is working/i)).not.toBeInTheDocument();
    expect(screen.getByText('Not confirmed')).toBeInTheDocument();
    expect(screen.getByText(/not proof the model is down/i)).toBeInTheDocument();
  });

  it('shows the configured model name and separates fully-ok from core-ok uptime', async () => {
    vi.stubGlobal(
      'fetch',
      mockHealth({
        success: true,
        status: 'ok',
        checks: {
          mongo: 'ok',
          ai: 'ok',
          aiModel: 'gemini',
          aiProvider: 'gemini',
          aiModelName: 'gemini-2.5-flash',
        },
        history: [],
        uptime: {
          samples: 200,
          okPercent: 0,
          coreOkPercent: 100,
          aiOkPercent: 100,
          modelUnknownSamples: 200,
          since: '2026-12-25T00:00:00.000Z',
        },
        incidents: [
          {
            startedAt: '2026-12-25T00:00:00.000Z',
            endedAt: null,
            worstStatus: 'degraded',
            checks: 200,
            kind: 'model_unknown',
          },
        ],
      })
    );
    render(<HealthPage />);
    expect(await screen.findByText('Gemini ready')).toBeInTheDocument();
    expect(screen.getByText(/configured model as gemini-2.5-flash/i)).toBeInTheDocument();
    // 0% fully-ok must not read as "the app was down": core answered
    // in 100% and the model was simply unconfirmed in those checks.
    expect(
      screen.getByText(/fully working, including a confirmed ai model, in 0% of the last 200 checks/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/recipes, pantry and lists answered in 100%/i)).toBeInTheDocument();
    expect(screen.getByText(/ai model could not be confirmed/i)).toBeInTheDocument();
    expect(screen.queryByText(/ai was unavailable/i)).not.toBeInTheDocument();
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
    expect(
      screen.getByText(/fully working, including a confirmed ai model, in 50% of the last 2 checks/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/survives server\s+restarts/i)).toBeInTheDocument();
    expect(screen.getByText(/ai was unavailable/i)).toBeInTheDocument();
    expect(screen.getByText(/not a full uptime record/i)).toBeInTheDocument();
  });

  it('shows actual inference health and the last successful AI response', async () => {
    vi.stubGlobal(
      'fetch',
      mockHealth({
        success: true,
        status: 'ok',
        checks: {
          mongo: 'ok',
          ai: 'ok',
          aiModel: 'gemini',
          aiInference: {
            connectivity: 'ok',
            generationVerified: true,
            lastSuccessAt: '2026-12-27T08:00:00.000Z',
            lastFailureAt: null,
            lastErrorKind: null,
            consecutiveFailures: 0,
          },
        },
      })
    );
    render(<HealthPage />);
    expect(
      await screen.findByRole('heading', { name: 'Last AI answer' })
    ).toBeInTheDocument();
    expect(screen.getByText('Answering')).toBeInTheDocument();
    expect(
      screen.getByText(/last successful ai response:/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/everything is working/i)).toBeInTheDocument();
  });

  it('a failed last AI try is not "everything is working", even if configured', async () => {
    vi.stubGlobal(
      'fetch',
      mockHealth({
        success: true,
        // Even if an older server says ok, a failed last inference
        // attempt must not read as fully working.
        status: 'ok',
        checks: {
          mongo: 'ok',
          ai: 'ok',
          aiModel: 'gemini',
          aiInference: {
            connectivity: 'failed',
            generationVerified: true,
            lastSuccessAt: '2026-12-26T08:00:00.000Z',
            lastFailureAt: '2026-12-27T08:00:00.000Z',
            lastErrorKind: 'quota_exceeded',
            consecutiveFailures: 3,
          },
        },
      })
    );
    render(<HealthPage />);
    expect(await screen.findByText('Last try failed')).toBeInTheDocument();
    expect(
      screen.getByText(/mostly working — ai answers are failing/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/everything is working/i)).not.toBeInTheDocument();
    expect(screen.getByText(/free ai quota was used up/i)).toBeInTheDocument();
    expect(screen.getByText(/3 failed tries in a row/i)).toBeInTheDocument();
    expect(
      screen.getByText(/last successful ai response:/i)
    ).toBeInTheDocument();
  });

  it('no AI try yet since restart reads as not tested, not proven', async () => {
    vi.stubGlobal(
      'fetch',
      mockHealth({
        success: true,
        status: 'ok',
        checks: {
          mongo: 'ok',
          ai: 'ok',
          aiModel: 'gemini',
          aiInference: {
            connectivity: 'unknown',
            generationVerified: false,
            lastSuccessAt: null,
            lastFailureAt: null,
            lastErrorKind: null,
            consecutiveFailures: 0,
          },
        },
      })
    );
    render(<HealthPage />);
    expect(await screen.findByText('Not tested yet')).toBeInTheDocument();
    expect(
      screen.getByText(/set up but not yet proven/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/no successful ai response has been recorded/i)
    ).toBeInTheDocument();
  });
});
