import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AdminOperationsPage } from '@/pages/AdminOperationsPage';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { OpsStatus } from '@/hooks/useOpsStatus';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;
const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;

/** The signed-in admin. */
const ADMIN_USER = {
  id: 'admin1',
  name: 'MealMate',
  email: 'admin@example.com',
  role: 'admin' as const,
  pantry: [],
  dietaryPreferences: [],
  allergies: [],
};

const REGULAR_USER = { ...ADMIN_USER, id: 'user1', role: 'user' as const };

const DEFAULT_STATUS: OpsStatus = {
  ragSync: {
    lastRun: {
      ranAt: '2026-11-30T12:00:00.000Z',
      outcome: 'ok',
      synced: 13,
      skipped: 0,
      failed: 0,
    },
  },
  imageRepair: {
    lastRun: {
      ranAt: '2026-11-30T12:00:00.000Z',
      outcome: 'partial',
      legacyChecked: 2,
      repaired: 1,
      skipped: 1,
      normalizeChecked: 7,
      normalized: 4,
      stillBroken: 3,
    },
  },
  deletionSweep: {
    lastRun: {
      ranAt: '2026-11-30T12:00:00.000Z',
      outcome: 'ok',
      due: 2,
      claimed: 2,
      deleted: 2,
      failed: 0,
    },
  },
  linkCheck: {
    lastRun: { ranAt: '2026-11-30T12:00:00.000Z', outcome: 'ok' },
    href: '/admin/link-health',
  },
  reverify: {
    lastRun: { ranAt: '2026-11-30T12:00:00.000Z', outcome: 'ok' },
    href: '/admin/recipe-review',
  },
};

const NEVER_RUN_STATUS: OpsStatus = {
  ragSync: { lastRun: null },
  imageRepair: { lastRun: null },
  deletionSweep: { lastRun: null },
  linkCheck: { lastRun: null, href: '/admin/link-health' },
  reverify: { lastRun: null, href: '/admin/recipe-review' },
};

/** Runtime-computed "Last run …" text, so the expectation holds in any timezone. */
function lastRunWhen(ranAt: string): string {
  const date = new Date(ranAt);
  return `Last run ${date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })} at ${date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  })}`;
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AdminOperationsPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('AdminOperationsPage', () => {
  let status: OpsStatus;

  beforeEach(() => {
    mockedGet.mockClear();
    mockedPost.mockClear();
    status = JSON.parse(JSON.stringify(DEFAULT_STATUS)) as OpsStatus;
    mockedGet.mockImplementation((url: string) => {
      if (url === '/admin/ops-status') {
        return Promise.resolve({ data: { status } });
      }
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
    mockedPost.mockImplementation((url: string) => {
      if (url === '/admin/ops/run-rag-sync') {
        status = {
          ...status,
          ragSync: {
            lastRun: {
              ranAt: '2026-11-30T12:00:00.000Z',
              outcome: 'ok',
              synced: 13,
              skipped: 0,
              failed: 0,
            },
          },
        };
        return Promise.resolve({
          data: {
            success: true,
            summary: status.ragSync.lastRun,
          },
        });
      }
      if (url === '/admin/ops/run-deletion-sweep') {
        status = {
          ...status,
          deletionSweep: {
            lastRun: {
              ranAt: '2026-11-30T12:00:00.000Z',
              outcome: 'ok',
              due: 0,
              claimed: 0,
              deleted: 0,
              failed: 0,
            },
          },
        };
        return Promise.resolve({
          data: {
            success: true,
            summary: status.deletionSweep.lastRun,
          },
        });
      }
      return Promise.reject(new Error(`unexpected POST ${url}`));
    });
    useAuthStore.setState({ user: { ...ADMIN_USER } });
  });

  it('renders one row per job with last-run counts and links', async () => {
    renderPage();
    expect(
      await screen.findByRole('heading', { name: /Operations/i })
    ).toBeInTheDocument();
    // Wait for the rows: the heading renders before the query resolves.
    expect(await screen.findByText('AI recipe search update')).toBeInTheDocument();
    expect(screen.getByText('Image repair')).toBeInTheDocument();
    expect(screen.getByText('Scheduled account deletions')).toBeInTheDocument();
    expect(screen.getByText('Link check')).toBeInTheDocument();
    expect(screen.getByText('AI recipe re-check')).toBeInTheDocument();
    expect(screen.getAllByText('OK')).toHaveLength(4);
    expect(screen.getByText('Partial')).toBeInTheDocument();
    expect(
      screen.getByText(
        `${lastRunWhen('2026-11-30T12:00:00.000Z')} — 13 updated, 0 skipped, 0 failed.`
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        `${lastRunWhen('2026-11-30T12:00:00.000Z')} — 2 old links checked, 1 fixed, 1 skipped; 7 links checked for cleanup, 4 cleaned up, 3 still broken.`
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        `${lastRunWhen('2026-11-30T12:00:00.000Z')} — 2 due, 2 started, 2 deleted, 0 failed.`
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Open link health' })
    ).toHaveAttribute('href', '/admin/link-health');
    expect(
      screen.getByRole('link', { name: 'Open review queue' })
    ).toHaveAttribute('href', '/admin/recipe-review');
    expect(
      screen.getByRole('button', { name: 'Update AI recipe search now' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Run scheduled deletions now' })
    ).toBeInTheDocument();
  });

  it('shows "Never run." for jobs with no recorded run', async () => {
    status = JSON.parse(JSON.stringify(NEVER_RUN_STATUS)) as OpsStatus;
    renderPage();
    await screen.findByText('AI recipe search update');
    expect(screen.getAllByText('Never run.')).toHaveLength(5);
    expect(screen.queryByText('OK')).not.toBeInTheDocument();
  });

  it('runs the RAG sync now and shows the result', async () => {
    renderPage();
    await screen.findByText('AI recipe search update');
    fireEvent.click(
      screen.getByRole('button', { name: 'Update AI recipe search now' })
    );
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/admin/ops/run-rag-sync')
    );
    expect(
      await screen.findByText(
        /AI recipe search updated — 13 updated, 0 skipped, 0 failed\./i
      )
    ).toBeInTheDocument();
  });

  it('runs the deletion sweep now and shows the result', async () => {
    renderPage();
    await screen.findByText('Scheduled account deletions');
    fireEvent.click(
      screen.getByRole('button', { name: 'Run scheduled deletions now' })
    );
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/admin/ops/run-deletion-sweep')
    );
    expect(
      await screen.findByText(
        /Scheduled deletions done — 0 due, 0 started, 0 deleted, 0 failed\./i
      )
    ).toBeInTheDocument();
  });

  it('shows an error when running the RAG sync fails', async () => {
    mockedPost.mockImplementation((url: string) => {
      if (url === '/admin/ops/run-rag-sync') {
        return Promise.reject({
          isAxiosError: true,
          response: {
            data: { message: 'The AI service is unavailable right now.' },
          },
        });
      }
      return Promise.reject(new Error(`unexpected POST ${url}`));
    });
    renderPage();
    await screen.findByText('AI recipe search update');
    fireEvent.click(
      screen.getByRole('button', { name: 'Update AI recipe search now' })
    );
    expect(
      await screen.findByText('The AI service is unavailable right now.')
    ).toBeInTheDocument();
  });

  it('shows an error when the status fails to load', async () => {
    mockedGet.mockImplementation(() =>
      Promise.reject(new Error('status down'))
    );
    renderPage();
    expect(
      await screen.findByText('Could not load operations status. Please try again.')
    ).toBeInTheDocument();
  });

  it('shows the admin-required message to a signed-in non-admin', async () => {
    useAuthStore.setState({ user: { ...REGULAR_USER } });
    renderPage();
    expect(
      await screen.findByText(/operations need the admin account/i)
    ).toBeInTheDocument();
  });

  it('redirects a signed-out visitor to sign in', async () => {
    useAuthStore.setState({ user: null });
    renderPage();
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: /Operations/i })
      ).not.toBeInTheDocument()
    );
  });
  it('shows AI availability, latency, failures and health history', async () => {
    mockedGet.mockImplementation((url: string) => {
      if (url === '/admin/ops-status') {
        return Promise.resolve({ data: { status } });
      }
      if (url === '/admin/metrics-summary') {
        return Promise.resolve({
          data: {
            metrics: {
              available: true,
              totalRequests: 120,
              byStatusClass: { '2xx': 118, '5xx': 2 },
              slowestRoutes: [],
              uptimeSeconds: 3600,
            },
            ai: {
              reachable: true,
              checkedAt: '2026-12-24T10:00:00.000Z',
              probeLatencyMs: 240,
              llm: { available: true, provider: 'gemini', model: 'test' },
              totalRequests: 100,
              failedRequests: 2,
              failureRate: 2,
              slowestEndpoints: [
                { endpoint: '/chat', requests: 42, failures: 2, meanSeconds: 2 },
              ],
              llmCalls: { total: 40, ok: 35, failed: 5, byOutcome: { ok: 35 } },
              alerts: [
                {
                  id: 'llm_quota_failures',
                  severity: 'warning',
                  message:
                    '9 AI model calls have hit the quota limit since the AI service last started.',
                },
              ],
              history: {
                samples: 20,
                availabilityPercent: 95,
                lastFailureAt: '2026-12-24T09:00:00.000Z',
                consecutiveFailures: 0,
                meanProbeLatencyMs: 210,
                p95ProbeLatencyMs: 480,
                recent: [],
              },
            },
          },
        });
      }
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
    renderPage();
    expect(await screen.findByText('AI service')).toBeInTheDocument();
    expect(
      await screen.findByText(/Answering \(240 ms health check\)/)
    ).toBeInTheDocument();
    expect(screen.getByText(/100 AI requests since it last started/)).toBeInTheDocument();
    expect(screen.getByText(/model calls 35 ok \/ 5 failed/)).toBeInTheDocument();
    expect(
      screen.getByText(/Warning: 9 AI model calls have hit the quota limit/)
    ).toBeInTheDocument();
    expect(screen.getByText(/\/chat — 2\.000s average, 42 requests, 2 failed/)).toBeInTheDocument();
    expect(
      screen.getByText(/95% answered \(20 checks since the server started\)/)
    ).toBeInTheDocument();
  });

});
