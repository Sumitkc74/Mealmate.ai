import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReportDeletionPage } from '@/pages/ReportDeletionPage';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;

// One constant for the link token, used in both the URL and the assertion,
// so the two can never drift apart.
const TOKEN = 'report-test-token';

const PREVIEW = {
  accountEmail: 'deleter@example.com',
  accountName: 'Deleter',
  createdAt: '2026-01-05T12:00:00.000Z',
  lastSignInAt: '2026-11-26T12:00:00.000Z',
  recipeCount: 1,
  recipeTitles: ['Deleter Soup'],
  mealPlanCount: 0,
  groceryListCount: 0,
  pantryItemCount: 3,
  claimedName: 'Deleter',
  claimedRecipe: 'Deleter Soup',
  contactEmail: 'reachme@example.com',
  deleteRecipes: true,
  priorFlags: 0,
  priorRequests: 0,
  graceDays: 30,
  tokenTtlDays: 30,
  flagThreshold: 3,
  suspensionDays: 30,
};

function mockPreviewSuccess(overrides?: {
  reportSuspended?: boolean;
  preview?: Partial<typeof PREVIEW>;
}) {
  mockedPost.mockImplementation((url: string) => {
    if (url === '/auth/deletion-report-preview') {
      return Promise.resolve({
        data: {
          success: true,
          request: { ...PREVIEW, ...(overrides?.preview ?? {}) },
        },
      });
    }
    if (url === '/auth/report-deletion') {
      return Promise.resolve({
        data: {
          success: true,
          message: 'Thanks — this deletion request has been cancelled and reported.',
          suspended: overrides?.reportSuspended ?? false,
        },
      });
    }
    throw new Error(`unexpected POST ${url}`);
  });
}

function renderPage(entry: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter
        initialEntries={[entry]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <ReportDeletionPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('ReportDeletionPage', () => {
  beforeEach(() => {
    // mockClear (not mockReset): see ConfirmDeletionPage.test.tsx — the
    // preview call fires from a mount effect, and mockReset breaks
    // toHaveBeenCalledWith deep-equality on the recorded call.
    mockedPost.mockClear();
  });

  it('loads the account and shows the report button without reporting', async () => {
    mockPreviewSuccess();
    renderPage(`/report-deletion?token=${TOKEN}`);
    expect(await screen.findByText('deleter@example.com')).toBeInTheDocument();
    expect(screen.getByText('Deleter')).toBeInTheDocument();
    expect(screen.getByText('January 5, 2026')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Report this request as false/i })
    ).toBeInTheDocument();
    // Loading the page decided nothing: only the preview call fired.
    expect(mockedPost.mock.calls).toHaveLength(1);
    expect(mockedPost.mock.calls[0]![0]).toBe('/auth/deletion-report-preview');
    expect((mockedPost.mock.calls[0]![1] as { token: string }).token).toBe(TOKEN);
    expect(screen.queryByText(/cancelled and reported/i)).not.toBeInTheDocument();
  });

  it('reports when the button is clicked and shows the reported outcome', async () => {
    mockPreviewSuccess();
    renderPage(`/report-deletion?token=${TOKEN}`);
    fireEvent.click(
      await screen.findByRole('button', { name: /Report this request as false/i })
    );
    expect(
      await screen.findByText(/cancelled and reported/i)
    ).toBeInTheDocument();
    expect(mockedPost.mock.calls.map((c) => c[0])).toContain('/auth/report-deletion');
    expect(mockedPost.mock.calls.map((c) => c[0])).not.toContain(
      '/auth/approve-deletion'
    );
    expect(mockedPost.mock.calls.map((c) => c[0])).not.toContain(
      '/auth/reject-deletion'
    );
    expect(mockedPost.mock.calls.map((c) => c[0])).not.toContain(
      '/auth/flag-deletion'
    );
  });

  it('says the requester is suspended when the report suspends them', async () => {
    mockPreviewSuccess({ reportSuspended: true });
    renderPage(`/report-deletion?token=${TOKEN}`);
    fireEvent.click(
      await screen.findByRole('button', { name: /Report this request as false/i })
    );
    expect(await screen.findByText(/suspended for 30 days/i)).toBeInTheDocument();
  });

  it('uses the live threshold and suspension length in the reported outcome', async () => {
    mockPreviewSuccess({
      reportSuspended: true,
      preview: { flagThreshold: 2, suspensionDays: 5 },
    });
    renderPage(`/report-deletion?token=${TOKEN}`);
    fireEvent.click(
      await screen.findByRole('button', { name: /Report this request as false/i })
    );
    expect(
      await screen.findByText(/flagged 2 times, so their account is now suspended for 5 days/i)
    ).toBeInTheDocument();
  });

  it('shows the error when the preview fails', async () => {
    mockedPost.mockRejectedValue(new Error('Invalid or expired report link'));
    renderPage(`/report-deletion?token=${TOKEN}`);
    expect(
      await screen.findByText(/Invalid or expired report link/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Report this request as false/i })
    ).not.toBeInTheDocument();
  });

  it('shows a request-again button when the failure is retryable', async () => {
    mockedPost.mockRejectedValue({
      isAxiosError: true,
      response: {
        data: {
          message: 'Invalid or expired report link',
          details: { retryable: true },
        },
      },
    });
    renderPage(`/report-deletion?token=${TOKEN}`);
    expect(await screen.findByText(/Request deletion again/i)).toBeInTheDocument();
  });
});
