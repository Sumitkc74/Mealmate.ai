import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AdminDeletionRequestsPage } from '@/pages/AdminDeletionRequestsPage';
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

const REQUESTS = [
  {
    id: 'req1',
    accountEmail: 'victim@example.com',
    accountDeleted: false,
    status: 'scheduled',
    createdAt: '2026-11-29T12:00:00.000Z',
    updatedAt: '2026-11-29T12:00:00.000Z',
    deleteAt: '2026-12-29T12:00:00.000Z',
    deleteRecipes: false,
    heldForReview: true,
  },
  {
    id: 'req2',
    accountEmail: null,
    accountDeleted: true,
    status: 'completed',
    createdAt: '2026-11-28T12:00:00.000Z',
    updatedAt: '2026-12-29T12:00:00.000Z',
    deleteAt: '2026-12-29T12:00:00.000Z',
    deleteRecipes: true,
    heldForReview: false,
  },
  {
    id: 'req3',
    accountEmail: 'second@example.com',
    accountDeleted: false,
    status: 'scheduled',
    createdAt: '2026-11-27T12:00:00.000Z',
    updatedAt: '2026-11-29T12:00:00.000Z',
    deleteAt: '2026-12-27T12:00:00.000Z',
    deleteRecipes: true,
    heldForReview: false,
  },
];

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AdminDeletionRequestsPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('AdminDeletionRequestsPage', () => {
  let requests: typeof REQUESTS;

  beforeEach(() => {
    mockedGet.mockClear();
    mockedPost.mockClear();
    requests = [...REQUESTS];
    mockedGet.mockImplementation((url: string) => {
      if (url === '/admin/deletion-requests') {
        return Promise.resolve({ data: { requests } });
      }
      if (url.startsWith('/admin/deletion-requests?status=')) {
        const status = url.split('=')[1];
        return Promise.resolve({
          data: { requests: requests.filter((r) => r.status === status) },
        });
      }
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
    mockedPost.mockImplementation((url: string) => {
      if (url === '/admin/cancel-deletion') {
        return Promise.resolve({
          data: { request: { id: 'req1', status: 'cancelled' } },
        });
      }
      if (url === '/admin/deletion-requests/req1/release') {
        return Promise.resolve({
          data: {
            request: { id: 'req1', status: 'scheduled', heldForReview: false },
          },
        });
      }
      return Promise.reject(new Error(`unexpected POST ${url}`));
    });
    useAuthStore.setState({ user: { ...ADMIN_USER } });
  });

  it('renders rows with status pills and labeled detail rows', async () => {
    renderPage();
    expect(
      await screen.findByRole('heading', { name: /Deletion requests/i })
    ).toBeInTheDocument();
    // The account email appears once — wait for the data first.
    expect(await screen.findByText('Nov 29, 2026')).toBeInTheDocument();
    // Status pill (the filter select holds the same label, so two match).
    expect(screen.getAllByText('Scheduled')).toHaveLength(3);
    expect(screen.getAllByText('Requested')).toHaveLength(2);
    expect(screen.getAllByText('Deletes on')).toHaveLength(2);
    expect(screen.getByText('victim@example.com')).toBeInTheDocument();
    expect(screen.getByText('second@example.com')).toBeInTheDocument();
    expect(screen.getByText('Dec 29, 2026')).toBeInTheDocument();
    expect(screen.getByText('Dec 27, 2026')).toBeInTheDocument();
    // The recipe choice reads in plain words.
    expect(screen.getByText('Left as community recipes')).toBeInTheDocument();
    expect(screen.getByText('Deleted with the account')).toBeInTheDocument();
    // Completed requests start collapsed.
    expect(screen.queryByText('Account deleted')).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: /Completed \(1\)/i })
    );
    expect(screen.getByText('Account deleted')).toBeInTheDocument();
    expect(screen.getByText('Nov 28, 2026')).toBeInTheDocument();
    expect(mockedGet).toHaveBeenCalledWith('/admin/deletion-requests');
  });

  it('keeps the completed section collapsed until expanded', async () => {
    renderPage();
    await screen.findByText('Nov 29, 2026');
    const toggle = screen.getByRole('button', { name: /Completed \(1\)/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Account deleted')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText('Nov 28, 2026')).toBeInTheDocument();
  });

  it('searches by account email only', async () => {
    renderPage();
    await screen.findByText('Nov 29, 2026');
    // By account email: only the matching row comes back.
    fireEvent.change(screen.getByLabelText(/Search/i), {
      target: { value: 'second@example.com' },
    });
    expect(await screen.findByText('second@example.com')).toBeInTheDocument();
    expect(screen.queryByText('victim@example.com')).not.toBeInTheDocument();
    // A contact-style address that is not an account email matches nothing.
    fireEvent.change(screen.getByLabelText(/Search/i), {
      target: { value: 'nobody-here' },
    });
    expect(
      await screen.findByText(/No active requests match your search/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/No completed requests match your search/i)
    ).toBeInTheDocument();
  });

  it('search combines with the status filter', async () => {
    renderPage();
    await screen.findByText('Nov 29, 2026');
    fireEvent.change(screen.getByLabelText(/Status/i), {
      target: { value: 'scheduled' },
    });
    await screen.findByText('Nov 27, 2026');
    fireEvent.change(screen.getByLabelText(/Search/i), {
      target: { value: 'victim' },
    });
    expect(await screen.findByText('Nov 29, 2026')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Search/i), {
      target: { value: 'nobody-here' },
    });
    expect(
      await screen.findByText(/No active requests match your search/i)
    ).toBeInTheDocument();
  });

  it('filters by status', async () => {
    renderPage();
    await screen.findByText('Nov 29, 2026');
    fireEvent.change(screen.getByLabelText(/Status/i), {
      target: { value: 'scheduled' },
    });
    await waitFor(() =>
      expect(mockedGet).toHaveBeenCalledWith(
        '/admin/deletion-requests?status=scheduled'
      )
    );
    expect(await screen.findByText('Nov 27, 2026')).toBeInTheDocument();
    expect(screen.queryByText('Nov 28, 2026')).not.toBeInTheDocument();
  });

  it('shows the empty state when there are no requests', async () => {
    requests = [];
    renderPage();
    expect(
      await screen.findByText(/No deletion requests yet/i)
    ).toBeInTheDocument();
  });

  it('shows the filtered empty state when no request has that status', async () => {
    renderPage();
    await screen.findByText('Nov 29, 2026');
    fireEvent.change(screen.getByLabelText(/Status/i), {
      target: { value: 'cancelled' },
    });
    expect(
      await screen.findByText(/No requests with this status/i)
    ).toBeInTheDocument();
  });

  it('cancels a scheduled deletion only after the confirm step, then shows a notice', async () => {
    renderPage();
    await screen.findByText('Nov 29, 2026');
    fireEvent.click(screen.getAllByRole('button', { name: /Cancel deletion/i })[0]!);
    // The confirm step appears first; nothing is sent yet.
    expect(
      await screen.findByText(/Cancel the scheduled deletion for victim@example.com/i)
    ).toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Confirm cancel/i }));
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/admin/cancel-deletion', {
        requestId: 'req1',
      })
    );
    expect(
      await screen.findByText(/Scheduled deletion cancelled for victim@example.com/i)
    ).toBeInTheDocument();
  });

  it('shows the held badge and releases a held request, then shows a notice', async () => {
    renderPage();
    await screen.findByText('Nov 29, 2026');
    // Only the held row carries the badge.
    expect(screen.getAllByText('Held for review')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Release' }));
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith(
        '/admin/deletion-requests/req1/release'
      )
    );
    expect(
      await screen.findByText(/Deletion released for victim@example.com/i)
    ).toBeInTheDocument();
  });

  it('shows the admin-required message to a signed-in non-admin', async () => {
    useAuthStore.setState({ user: { ...REGULAR_USER } });
    renderPage();
    expect(
      await screen.findByText(/the deletion-request list needs the admin account/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Sign in as admin/i })
    ).toHaveAttribute('href', '/login?returnTo=%2Fadmin%2Fdeletion-requests');
    expect(
      screen.queryByRole('button', { name: /Cancel deletion/i })
    ).not.toBeInTheDocument();
  });
});
