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
    contactEmail: 'requester@example.com',
    claimedName: 'Victim',
    status: 'pending-approval',
    createdAt: '2026-11-29T12:00:00.000Z',
    updatedAt: '2026-11-29T12:00:00.000Z',
    deleteAt: null,
    flagCount: 0,
  },
  {
    id: 'req2',
    accountEmail: null,
    accountDeleted: true,
    contactEmail: 'ghost@example.com',
    claimedName: 'Ghost',
    status: 'flagged',
    createdAt: '2026-11-28T12:00:00.000Z',
    updatedAt: '2026-11-28T12:00:00.000Z',
    deleteAt: null,
    flagCount: 2,
  },
  {
    id: 'req3',
    accountEmail: 'victim@example.com',
    accountDeleted: false,
    contactEmail: 'requester@example.com',
    claimedName: 'Victim',
    status: 'scheduled',
    createdAt: '2026-11-27T12:00:00.000Z',
    updatedAt: '2026-11-29T12:00:00.000Z',
    deleteAt: '2026-12-29T12:00:00.000Z',
    flagCount: 0,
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
      if (url === '/admin/resend-review') {
        return Promise.resolve({
          data: { request: { id: 'req1', status: 'pending-approval' } },
        });
      }
      if (url === '/admin/cancel-deletion') {
        return Promise.resolve({
          data: { request: { id: 'req3', status: 'cancelled' } },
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
    // The account email appears in two rows — wait for the data first,
    // then count both.
    expect(await screen.findByText('Nov 29, 2026')).toBeInTheDocument();
    // Status pill (the filter select holds the same label, so two match).
    expect(screen.getAllByText('Pending review')).toHaveLength(2);
    expect(screen.getAllByText('Requested')).toHaveLength(2);
    expect(screen.getAllByText('0 flags')).toHaveLength(2);
    expect(screen.getAllByText('victim@example.com')).toHaveLength(2);
    expect(screen.getByText('Dec 29, 2026')).toBeInTheDocument();
    expect(screen.getAllByText('requester@example.com')).toHaveLength(2);
    // Completed requests (here: the flagged one) start collapsed.
    expect(screen.queryByText('ghost@example.com')).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: /Completed \(1\)/i })
    );
    expect(screen.getByText('Account deleted')).toBeInTheDocument();
    expect(screen.getByText('Nov 28, 2026')).toBeInTheDocument();
    expect(screen.getByText('2 flags')).toBeInTheDocument();
    expect(mockedGet).toHaveBeenCalledWith('/admin/deletion-requests');
  });

  it('keeps the completed section collapsed until expanded', async () => {
    renderPage();
    await screen.findByText('Nov 29, 2026');
    const toggle = screen.getByRole('button', { name: /Completed \(1\)/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('ghost@example.com')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText('Nov 28, 2026')).toBeInTheDocument();
  });

  it('searches by account email, contact email and claimed name', async () => {
    renderPage();
    await screen.findByText('Nov 29, 2026');
    // By contact email: only the flagged request's requester matches.
    // A search also opens the completed section, so the match is visible.
    fireEvent.change(screen.getByLabelText(/Search/i), {
      target: { value: 'ghost@example.com' },
    });
    expect(await screen.findByText('ghost@example.com')).toBeInTheDocument();
    expect(screen.queryByText('victim@example.com')).not.toBeInTheDocument();
    // By claimed name: both Victim rows come back.
    fireEvent.change(screen.getByLabelText(/Search/i), {
      target: { value: 'victim' },
    });
    expect(await screen.findByText('Nov 29, 2026')).toBeInTheDocument();
    expect(screen.getAllByText('victim@example.com')).toHaveLength(2);
    // Nothing matches: both sections say so.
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
      target: { value: 'ghost' },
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
    expect(screen.queryByText('Nov 29, 2026')).not.toBeInTheDocument();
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
      target: { value: 'completed' },
    });
    expect(
      await screen.findByText(/No requests with this status/i)
    ).toBeInTheDocument();
  });

  it('re-sends the review email only after the confirm step, then shows a notice', async () => {
    renderPage();
    await screen.findByText('Nov 29, 2026');
    fireEvent.click(
      screen.getByRole('button', { name: /Resend review email/i })
    );
    // The confirm step appears first; nothing is sent yet.
    expect(
      await screen.findByText(/Re-send the review email for victim@example.com/i)
    ).toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Confirm re-send/i }));
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/admin/resend-review', {
        requestId: 'req1',
      })
    );
    expect(
      await screen.findByText(/Review email re-sent for victim@example.com/i)
    ).toBeInTheDocument();
  });

  it('cancels a scheduled deletion only after the confirm step, then shows a notice', async () => {
    renderPage();
    await screen.findByText('Nov 27, 2026');
    fireEvent.click(screen.getByRole('button', { name: /Cancel deletion/i }));
    // The confirm step appears first; nothing is sent yet.
    expect(
      await screen.findByText(/Cancel the scheduled deletion for victim@example.com/i)
    ).toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Confirm cancel/i }));
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/admin/cancel-deletion', {
        requestId: 'req3',
      })
    );
    expect(
      await screen.findByText(/Scheduled deletion cancelled for victim@example.com/i)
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
      screen.queryByRole('button', { name: /Resend review email/i })
    ).not.toBeInTheDocument();
  });
});
