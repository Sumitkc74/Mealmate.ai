import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AdminRecipeReviewPage } from '@/pages/AdminRecipeReviewPage';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;
const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;
const mockedDelete = api.delete as unknown as ReturnType<typeof vi.fn>;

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

const ITEMS = [
  {
    id: 'r1',
    title: 'Tagged Soup',
    slug: 'tagged-soup-abc',
    submitter: { name: 'Regular', email: 'regular@example.com' },
    verdict: 'needs_review' as const,
    reason: 'needs-review' as const,
    aiReviewPending: false,
    verification: null,
    createdAt: '2026-11-28T12:00:00.000Z',
  },
  {
    id: 'r2',
    title: 'Pending Soup',
    slug: 'pending-soup-def',
    submitter: { name: 'Community', email: null },
    verdict: 'needs_review' as const,
    reason: 'ai-unavailable' as const,
    aiReviewPending: true,
    verification: {
      score: 55,
      verdict: 'needs_review' as const,
      summary: 'Title and ingredients do not line up.',
      issues: [
        {
          severity: 'warning' as const,
          category: 'coherence',
          message: 'Title mentions chicken but no chicken is listed.',
          field: 'title',
        },
      ],
      aiUnavailable: true,
      checkedAt: '2026-11-27T12:00:00.000Z',
    },
    createdAt: '2026-11-27T12:00:00.000Z',
  },
];

interface ReverifyStatus {
  pendingCount: number;
  pending: { id: string; title: string; slug: string; createdAt: string }[];
  lastRun: {
    ranAt: string;
    checked: number;
    cleared: number;
    stillPending: number;
    failed: number;
  } | null;
}

const DEFAULT_STATUS: ReverifyStatus = {
  pendingCount: 1,
  pending: [
    {
      id: 'r2',
      title: 'Pending Soup',
      slug: 'pending-soup-def',
      createdAt: '2026-11-27T12:00:00.000Z',
    },
  ],
  lastRun: null,
};

/** Runtime-computed "Last run …" text, so the expectation holds in any timezone. */
function lastRunText(lastRun: NonNullable<ReverifyStatus['lastRun']>): string {
  const date = new Date(lastRun.ranAt);
  const when = `${date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })} at ${date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  })}`;
  return `Last run ${when} — checked ${lastRun.checked}, cleared ${lastRun.cleared}, still pending ${lastRun.stillPending}, failed ${lastRun.failed}.`;
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AdminRecipeReviewPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('AdminRecipeReviewPage', () => {
  let items: typeof ITEMS;
  let status: ReverifyStatus;

  beforeEach(() => {
    mockedGet.mockClear();
    mockedPost.mockClear();
    mockedDelete.mockClear();
    items = [...ITEMS];
    status = JSON.parse(JSON.stringify(DEFAULT_STATUS)) as ReverifyStatus;
    mockedGet.mockImplementation((url: string) => {
      if (url === '/admin/review-queue') {
        return Promise.resolve({ data: { items } });
      }
      if (url === '/admin/reverify-status') {
        return Promise.resolve({ data: { status } });
      }
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
    mockedPost.mockImplementation((url: string) => {
      if (url === '/admin/review-queue/r1/approve') {
        items = items.filter((i) => i.id !== 'r1');
        return Promise.resolve({
          data: {
            message: '"Tagged Soup" approved and removed from the review queue.',
          },
        });
      }
      if (url === '/recipes/reverify-pending') {
        // The run clears the pending recipe; the refetch picks that up.
        status = {
          pendingCount: 0,
          pending: [],
          lastRun: {
            ranAt: '2026-11-30T12:00:00.000Z',
            checked: 1,
            cleared: 1,
            stillPending: 0,
            failed: 0,
          },
        };
        return Promise.resolve({
          data: { checked: 1, cleared: 1, stillPending: 0, failed: 0 },
        });
      }
      return Promise.reject(new Error(`unexpected POST ${url}`));
    });
    mockedDelete.mockImplementation((url: string) => {
      if (url === '/recipes/r1') {
        items = items.filter((i) => i.id !== 'r1');
        return Promise.resolve({ data: {} });
      }
      return Promise.reject(new Error(`unexpected DELETE ${url}`));
    });
    useAuthStore.setState({ user: { ...ADMIN_USER } });
  });

  it('renders rows with verdict pills and submitter info', async () => {
    renderPage();
    expect(
      await screen.findByRole('heading', { name: /Review queue/i })
    ).toBeInTheDocument();
    // Wait for the rows: the heading renders before the query resolves.
    expect(await screen.findByText('Tagged Soup')).toBeInTheDocument();
    expect(screen.getByText('Pending Soup')).toBeInTheDocument();
    expect(screen.getAllByText('Needs review')).toHaveLength(2);
    expect(screen.getByText('AI check pending')).toBeInTheDocument();
    expect(screen.getByText(/regular@example\.com/)).toBeInTheDocument();
    expect(screen.getByText(/Community/)).toBeInTheDocument();
    expect(screen.getByText(/Nov 28, 2026/)).toBeInTheDocument();
  });

  it('shows the stored gatekeeper score, summary and issues; legacy rows show none', async () => {
    renderPage();
    await screen.findByText('Pending Soup');
    // Score chip on the row with a stored verification only.
    expect(screen.getByText('Score 55/100')).toBeInTheDocument();
    expect(screen.getAllByText(/score \d+\/100/i)).toHaveLength(1);
    // Details expand to the summary and issue messages.
    fireEvent.click(screen.getAllByRole('button', { name: 'Details' })[1]!);
    expect(
      await screen.findByText(/gatekeeper score 55\/100/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText('Title and ingredients do not line up.')
    ).toBeInTheDocument();
    expect(
      screen.getByText(/title mentions chicken but no chicken is listed/i)
    ).toBeInTheDocument();
  });

  it('approves a recipe and removes it from the queue', async () => {
    renderPage();
    await screen.findByText('Tagged Soup');
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Details' })[0]!
    );
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith(
        '/admin/review-queue/r1/approve'
      )
    );
    expect(
      await screen.findByText(/approved and removed from the review queue/i)
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Tagged Soup')).not.toBeInTheDocument()
    );
    expect(screen.getByText('Pending Soup')).toBeInTheDocument();
  });

  it('deletes a recipe after confirming', async () => {
    renderPage();
    await screen.findByText('Tagged Soup');
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Details' })[0]!
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Delete recipe' })
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm delete' })
    );
    await waitFor(() =>
      expect(mockedDelete).toHaveBeenCalledWith('/recipes/r1')
    );
    expect(await screen.findByText(/"Tagged Soup" deleted/i)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Tagged Soup')).not.toBeInTheDocument()
    );
  });

  it('shows the empty state when the queue is clear', async () => {
    mockedGet.mockImplementation((url: string) => {
      if (url === '/admin/review-queue') {
        return Promise.resolve({ data: { items: [] } });
      }
      if (url === '/admin/reverify-status') {
        return Promise.resolve({ data: { status } });
      }
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
    renderPage();
    expect(
      await screen.findByText('No recipes need review.')
    ).toBeInTheDocument();
  });

  it('shows the re-verify section with the pending count and no-run message', async () => {
    renderPage();
    await screen.findByText('Tagged Soup');
    expect(
      screen.getByRole('heading', { name: /Re-verify pending/i })
    ).toBeInTheDocument();
    expect(
      screen.getByText('1 recipe waiting for the AI check.')
    ).toBeInTheDocument();
    expect(
      screen.getByText('No re-verify run has been recorded yet.')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Run re-verification now' })
    ).toBeInTheDocument();
  });

  it('runs re-verification and shows the result and updated count', async () => {
    renderPage();
    await screen.findByText('Tagged Soup');
    fireEvent.click(
      screen.getByRole('button', { name: 'Run re-verification now' })
    );
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith(
        '/recipes/reverify-pending'
      )
    );
    expect(
      await screen.findByText(
        /Re-verification done — checked 1, cleared 1, still pending 0, failed 0\./i
      )
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByText('No recipes are waiting for the AI check.')
      ).toBeInTheDocument()
    );
  });

  it('shows the last-run summary when one has been recorded', async () => {
    status = {
      pendingCount: 0,
      pending: [],
      lastRun: {
        ranAt: '2026-11-30T12:00:00.000Z',
        checked: 3,
        cleared: 2,
        stillPending: 1,
        failed: 0,
      },
    };
    renderPage();
    await screen.findByText('Tagged Soup');
    expect(
      await screen.findByText(lastRunText(status.lastRun!))
    ).toBeInTheDocument();
    expect(
      screen.getByText('No recipes are waiting for the AI check.')
    ).toBeInTheDocument();
  });

  it('shows an error when running re-verification fails', async () => {
    mockedPost.mockImplementation((url: string) => {
      if (url === '/recipes/reverify-pending') {
        return Promise.reject({
          isAxiosError: true,
          response: {
            data: { message: 'Re-verification is unavailable right now.' },
          },
        });
      }
      return Promise.reject(new Error(`unexpected POST ${url}`));
    });
    renderPage();
    await screen.findByText('Tagged Soup');
    fireEvent.click(
      screen.getByRole('button', { name: 'Run re-verification now' })
    );
    expect(
      await screen.findByText('Re-verification is unavailable right now.')
    ).toBeInTheDocument();
  });

  it('shows an error when the re-verify status fails to load', async () => {
    mockedGet.mockImplementation((url: string) => {
      if (url === '/admin/review-queue') {
        return Promise.resolve({ data: { items } });
      }
      if (url === '/admin/reverify-status') {
        return Promise.reject(new Error('status down'));
      }
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
    renderPage();
    await screen.findByText('Tagged Soup');
    expect(
      await screen.findByText('Could not load the re-verify status.')
    ).toBeInTheDocument();
  });

  it('shows the admin-required message to a signed-in non-admin', async () => {
    useAuthStore.setState({ user: { ...REGULAR_USER } });
    renderPage();
    expect(
      await screen.findByText(/the review queue needs the admin account/i)
    ).toBeInTheDocument();
  });

  it('redirects a signed-out visitor to sign in', async () => {
    useAuthStore.setState({ user: null });
    renderPage();
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: /Review queue/i })
      ).not.toBeInTheDocument()
    );
  });
});
