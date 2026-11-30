import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApproveDeletionPage } from '@/pages/ApproveDeletionPage';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockNavigate = vi.hoisted(() => vi.fn());

vi.mock('react-router-dom', async () => {
  const actual =
    await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;
const mockedPatch = api.patch as unknown as ReturnType<typeof vi.fn>;

/** The signed-in admin reviewing the request. */
const ADMIN_USER = {
  id: 'admin1',
  name: 'MealMate',
  email: 'admin@example.com',
  role: 'admin' as const,
  pantry: [],
  dietaryPreferences: [],
  allergies: [],
  deletionReviewHintDismissed: false,
};

// One constant for the link token, used in both the URL and the assertion,
// so the two can never drift apart.
const TOKEN = 'approve-test-token';
const REVIEW_URL = `/approve-deletion?token=${TOKEN}`;
const LOGIN_WITH_RETURN = `/login?returnTo=${encodeURIComponent(REVIEW_URL)}`;

/** An axios-shaped error, so extractErrorStatus can read the status. */
function axiosError(status: number, message: string) {
  return {
    isAxiosError: true,
    response: { status, data: { message } },
  };
}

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
  contactEmailVerified: false,
  deleteRecipes: true,
  graceDays: 30,
  tokenTtlDays: 30,
  flagThreshold: 3,
  suspensionDays: 30,
};

function mockPreviewSuccess(overrides?: {
  priorFlags?: number;
  priorRequests?: number;
  flagSuspended?: boolean;
  preview?: Partial<typeof PREVIEW>;
}) {
  mockedPost.mockImplementation((url: string) => {
    if (url === '/auth/deletion-request-preview') {
      return Promise.resolve({
        data: {
          success: true,
          request: {
            ...PREVIEW,
            ...(overrides?.preview ?? {}),
            ...(overrides?.priorFlags !== undefined
              ? { priorFlags: overrides.priorFlags }
              : {}),
            ...(overrides?.priorRequests !== undefined
              ? { priorRequests: overrides.priorRequests }
              : {}),
          },
        },
      });
    }
    if (url === '/auth/approve-deletion') {
      return Promise.resolve({
        data: {
          success: true,
          message: 'Deletion approved. The account is scheduled for deletion.',
          deleteAt: '2026-12-23T12:00:00.000Z',
        },
      });
    }
    if (url === '/auth/reject-deletion') {
      return Promise.resolve({
        data: {
          success: true,
          message: 'Deletion request declined. The account will not be deleted.',
        },
      });
    }
    if (url === '/auth/flag-deletion') {
      return Promise.resolve({
        data: {
          success: true,
          message: 'Deletion request flagged as abuse. The account will not be deleted.',
          suspended: overrides?.flagSuspended ?? false,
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
        <ApproveDeletionPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('ApproveDeletionPage', () => {
  beforeEach(() => {
    // mockClear (not mockReset): see ConfirmDeletionPage.test.tsx — the
    // preview call fires from a mount effect, and mockReset breaks
    // toHaveBeenCalledWith deep-equality on the recorded call.
    mockedPost.mockClear();
    mockedPatch.mockClear();
    mockNavigate.mockClear();
    // The admin is signed in and has never dismissed the hint.
    useAuthStore.setState({ user: { ...ADMIN_USER } });
  });

  it('loads the request details and shows both buttons without approving', async () => {
    mockPreviewSuccess();
    renderPage(`/approve-deletion?token=${TOKEN}`);
    // The account's real details and the claim, side by side.
    expect(await screen.findByText('deleter@example.com')).toBeInTheDocument();
    expect(screen.getByText('reachme@example.com')).toBeInTheDocument();
    expect(screen.getByText('Delete them')).toBeInTheDocument();
    expect(screen.getByText('January 5, 2026')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Approve deletion/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Disapprove/i })
    ).toBeInTheDocument();
    // Loading the page decided nothing: only the preview call fired.
    expect(mockedPost.mock.calls).toHaveLength(1);
    expect(mockedPost.mock.calls[0]![0]).toBe('/auth/deletion-request-preview');
    expect((mockedPost.mock.calls[0]![1] as { token: string }).token).toBe(TOKEN);
    expect(screen.queryByText(/Deletion approved/i)).not.toBeInTheDocument();
  });

  it('approves when the Approve button is clicked and shows the deletion date', async () => {
    mockPreviewSuccess();
    renderPage(`/approve-deletion?token=${TOKEN}`);
    fireEvent.click(
      await screen.findByRole('button', { name: /Approve deletion/i })
    );
    expect(await screen.findByText(/Deletion approved/i)).toBeInTheDocument();
    expect(screen.getByText(/December 23, 2026/)).toBeInTheDocument();
    expect(
      mockedPost.mock.calls.map((c) => c[0])
    ).toContain('/auth/approve-deletion');
    expect(
      mockedPost.mock.calls.map((c) => c[0])
    ).not.toContain('/auth/reject-deletion');
  });

  it('declines when the Disapprove button is clicked', async () => {
    mockPreviewSuccess();
    renderPage(`/approve-deletion?token=${TOKEN}`);
    fireEvent.click(
      await screen.findByRole('button', { name: /Disapprove/i })
    );
    expect(
      await screen.findByText(/Deletion request declined/i)
    ).toBeInTheDocument();
    expect(
      mockedPost.mock.calls.map((c) => c[0])
    ).toContain('/auth/reject-deletion');
    expect(
      mockedPost.mock.calls.map((c) => c[0])
    ).not.toContain('/auth/approve-deletion');
  });

  it('shows the Flag as abuse button alongside Approve and Disapprove', async () => {
    mockPreviewSuccess();
    renderPage(`/approve-deletion?token=${TOKEN}`);
    expect(
      await screen.findByRole('button', { name: /Flag as abuse/i })
    ).toBeInTheDocument();
  });

  it('flags when the Flag button is clicked and shows the flagged outcome', async () => {
    mockPreviewSuccess();
    renderPage(`/approve-deletion?token=${TOKEN}`);
    fireEvent.click(
      await screen.findByRole('button', { name: /Flag as abuse/i })
    );
    expect(
      await screen.findByText(/Deletion request flagged as abuse/i)
    ).toBeInTheDocument();
    expect(
      mockedPost.mock.calls.map((c) => c[0])
    ).toContain('/auth/flag-deletion');
    expect(
      mockedPost.mock.calls.map((c) => c[0])
    ).not.toContain('/auth/approve-deletion');
    expect(
      mockedPost.mock.calls.map((c) => c[0])
    ).not.toContain('/auth/reject-deletion');
  });

  it('always shows the requester history line, even with no history', async () => {
    mockPreviewSuccess();
    renderPage(`/approve-deletion?token=${TOKEN}`);
    expect(
      await screen.findByText(
        /submitted 0 deletion requests before and has been flagged 0 times/i
      )
    ).toBeInTheDocument();
  });

  it('shows the prior-requests and prior-flags counts when the requester has history', async () => {
    mockPreviewSuccess({ priorFlags: 2, priorRequests: 3 });
    renderPage(`/approve-deletion?token=${TOKEN}`);
    expect(
      await screen.findByText(
        /submitted 3 deletion requests before and has been flagged 2 times/i
      )
    ).toBeInTheDocument();
  });

  it('shows the contact email as verified when it is', async () => {
    mockPreviewSuccess({ preview: { contactEmailVerified: true } });
    renderPage(`/approve-deletion?token=${TOKEN}`);
    const row = await screen.findByText('Contact email verified');
    expect(row.closest('div')).toHaveTextContent('Yes');
  });

  it('shows the contact email as unverified when it is not', async () => {
    // No contactEmailVerified in the preview: an unverified requester.
    mockPreviewSuccess();
    renderPage(`/approve-deletion?token=${TOKEN}`);
    const row = await screen.findByText('Contact email verified');
    expect(row.closest('div')).toHaveTextContent('No');
  });

  it('says the requester is suspended when the flag suspends them', async () => {
    mockPreviewSuccess({ flagSuspended: true });
    renderPage(`/approve-deletion?token=${TOKEN}`);
    fireEvent.click(
      await screen.findByRole('button', { name: /Flag as abuse/i })
    );
    expect(
      await screen.findByText(/suspended for 30 days/i)
    ).toBeInTheDocument();
  });

  it('uses the live threshold and suspension length in the flagged outcome', async () => {
    mockPreviewSuccess({
      flagSuspended: true,
      preview: { flagThreshold: 2, suspensionDays: 7 },
    });
    renderPage(`/approve-deletion?token=${TOKEN}`);
    fireEvent.click(
      await screen.findByRole('button', { name: /Flag as abuse/i })
    );
    expect(
      await screen.findByText(/flagged 2 times, so their account is now suspended for 7 days/i)
    ).toBeInTheDocument();
  });

  it('uses the live grace in the hint, singular at 1 day', async () => {
    mockPreviewSuccess({ preview: { graceDays: 1 } });
    renderPage(`/approve-deletion?token=${TOKEN}`);
    expect(
      await screen.findByText(/deletes it 1 day later/i)
    ).toBeInTheDocument();
  });

  it('shows the error when the preview fails', async () => {
    mockedPost.mockRejectedValue(new Error('Invalid or expired approval link'));
    renderPage(`/approve-deletion?token=${TOKEN}`);
    expect(
      await screen.findByText(/Invalid or expired approval link/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Approve deletion/i })
    ).not.toBeInTheDocument();
  });

  it('shows a request-again button when the failure is retryable', async () => {
    mockedPost.mockRejectedValue({
      isAxiosError: true,
      response: {
        data: {
          message: 'Invalid or expired approval link',
          details: { retryable: true },
        },
      },
    });
    renderPage(`/approve-deletion?token=${TOKEN}`);
    expect(
      await screen.findByText(/Request deletion again/i)
    ).toBeInTheDocument();
  });

  it('sends a signed-out visitor to sign in, keeping the review link as returnTo', async () => {
    mockedPost.mockRejectedValue(
      axiosError(401, 'Missing or malformed Authorization header')
    );
    renderPage(REVIEW_URL);
    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith(LOGIN_WITH_RETURN)
    );
    // A missing session is not a bad link: no link error is shown.
    expect(screen.queryByText(/Invalid or expired/i)).not.toBeInTheDocument();
  });

  it('shows the admin-required message to a signed-in non-admin', async () => {
    mockedPost.mockRejectedValue(axiosError(403, 'Insufficient role'));
    renderPage(REVIEW_URL);
    expect(
      await screen.findByText(/deletion reviews need the admin account/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Sign in as admin/i })
    ).toHaveAttribute('href', LOGIN_WITH_RETURN);
    expect(
      screen.queryByRole('button', { name: /Approve deletion/i })
    ).not.toBeInTheDocument();
  });

  it('sends the approver to sign in when the session dies between preview and approve', async () => {
    mockedPost.mockImplementation((url: string) => {
      if (url === '/auth/deletion-request-preview') {
        return Promise.resolve({ data: { success: true, request: PREVIEW } });
      }
      if (url === '/auth/approve-deletion') {
        return Promise.reject(
          axiosError(401, 'Missing or malformed Authorization header')
        );
      }
      throw new Error(`unexpected POST ${url}`);
    });
    renderPage(REVIEW_URL);
    fireEvent.click(
      await screen.findByRole('button', { name: /Approve deletion/i })
    );
    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith(LOGIN_WITH_RETURN)
    );
  });

  it('shows the admin-required message when approve is forbidden', async () => {
    mockedPost.mockImplementation((url: string) => {
      if (url === '/auth/deletion-request-preview') {
        return Promise.resolve({ data: { success: true, request: PREVIEW } });
      }
      if (url === '/auth/approve-deletion') {
        return Promise.reject(axiosError(403, 'Insufficient role'));
      }
      throw new Error(`unexpected POST ${url}`);
    });
    renderPage(REVIEW_URL);
    fireEvent.click(
      await screen.findByRole('button', { name: /Approve deletion/i })
    );
    expect(
      await screen.findByText(/deletion reviews need the admin account/i)
    ).toBeInTheDocument();
  });

  it('shows the first-time hint to an admin who has not dismissed it', async () => {
    mockPreviewSuccess();
    renderPage(REVIEW_URL);
    expect(
      await screen.findByText(/Approve only if the claim matches/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Dismiss hint/i })
    ).toBeInTheDocument();
  });

  it('hides the hint when the admin has already dismissed it', async () => {
    useAuthStore.setState({
      user: { ...ADMIN_USER, deletionReviewHintDismissed: true },
    });
    mockPreviewSuccess();
    renderPage(REVIEW_URL);
    await screen.findByText('deleter@example.com');
    expect(
      screen.queryByText(/Approve only if the claim matches/i)
    ).not.toBeInTheDocument();
  });

  it('dismissing the hint hides it and saves the dismissal on the profile', async () => {
    mockedPatch.mockResolvedValue({
      data: { user: { ...ADMIN_USER, deletionReviewHintDismissed: true } },
    });
    mockPreviewSuccess();
    renderPage(REVIEW_URL);
    fireEvent.click(
      await screen.findByRole('button', { name: /Dismiss hint/i })
    );
    expect(
      screen.queryByText(/Approve only if the claim matches/i)
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(mockedPatch).toHaveBeenCalledWith('/auth/me', {
        deletionReviewHintDismissed: true,
      })
    );
  });
});
