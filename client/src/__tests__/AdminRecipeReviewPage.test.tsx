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
    createdAt: '2026-11-27T12:00:00.000Z',
  },
];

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

  beforeEach(() => {
    mockedGet.mockClear();
    mockedPost.mockClear();
    mockedDelete.mockClear();
    items = [...ITEMS];
    mockedGet.mockImplementation((url: string) => {
      if (url === '/admin/review-queue') {
        return Promise.resolve({ data: { items } });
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
    mockedGet.mockImplementation(() =>
      Promise.resolve({ data: { items: [] } })
    );
    renderPage();
    expect(
      await screen.findByText('No recipes need review.')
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
