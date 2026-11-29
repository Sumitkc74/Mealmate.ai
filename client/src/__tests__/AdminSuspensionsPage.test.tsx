import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AdminSuspensionsPage } from '@/pages/AdminSuspensionsPage';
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

const SUSPENDED = [
  {
    id: 'user2',
    email: 'requester@example.com',
    name: 'Requester',
    suspendedUntil: '2026-12-29T12:00:00.000Z',
    flagCount: 3,
  },
];

const BLOCKED = [{ contactEmail: 'ghost@example.com', flagCount: 3 }];

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AdminSuspensionsPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('AdminSuspensionsPage', () => {
  // Mutable stand-ins for the server lists, so a lift/unblock is reflected
  // when the page refetches after the mutation.
  let suspended: typeof SUSPENDED;
  let blocked: typeof BLOCKED;

  beforeEach(() => {
    mockedGet.mockClear();
    mockedPost.mockClear();
    suspended = [...SUSPENDED];
    blocked = [...BLOCKED];
    mockedGet.mockImplementation((url: string) => {
      if (url === '/admin/suspended-users') {
        return Promise.resolve({ data: { suspendedUsers: suspended } });
      }
      if (url === '/admin/blocked-contacts') {
        return Promise.resolve({ data: { blockedContacts: blocked } });
      }
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
    mockedPost.mockImplementation((url: string, body: { email: string }) => {
      if (url === '/admin/lift-suspension') {
        suspended = suspended.filter((u) => u.email !== body.email);
        return Promise.resolve({
          data: { user: { email: body.email, suspended: false } },
        });
      }
      if (url === '/admin/unblock-contact') {
        blocked = blocked.filter((c) => c.contactEmail !== body.email);
        return Promise.resolve({
          data: {
            contact: { contactEmail: body.email, blocked: false, flagCount: 0 },
          },
        });
      }
      return Promise.reject(new Error(`unexpected POST ${url}`));
    });
    useAuthStore.setState({ user: { ...ADMIN_USER } });
  });

  it('renders both lists with flag counts and dates', async () => {
    renderPage();
    expect(
      await screen.findByRole('heading', { name: /Suspensions/i })
    ).toBeInTheDocument();
    expect(await screen.findByText(/Requester · requester@example.com/i)).toBeInTheDocument();
    expect(screen.getByText(/Suspended until Dec 29, 2026 · 3 flags/i)).toBeInTheDocument();
    expect(screen.getByText('ghost@example.com')).toBeInTheDocument();
    expect(screen.getByText(/3 flags · cannot submit new/i)).toBeInTheDocument();
    expect(mockedGet).toHaveBeenCalledWith('/admin/suspended-users');
    expect(mockedGet).toHaveBeenCalledWith('/admin/blocked-contacts');
  });

  it('shows the empty states when there is nothing to manage', async () => {
    suspended = [];
    blocked = [];
    renderPage();
    expect(await screen.findByText(/No suspended accounts/i)).toBeInTheDocument();
    expect(screen.getByText(/No blocked contacts/i)).toBeInTheDocument();
  });

  it('lifts a suspension only after the confirm step, then updates the list', async () => {
    renderPage();
    await screen.findByText(/Requester · requester@example.com/i);
    fireEvent.click(screen.getByRole('button', { name: /Lift suspension/i }));
    // The confirm step appears first; nothing is sent yet.
    expect(
      await screen.findByText(/Lift the suspension for requester@example.com/i)
    ).toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Confirm lift/i }));
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/admin/lift-suspension', {
        email: 'requester@example.com',
      })
    );
    expect(
      await screen.findByText(/Suspension lifted for requester@example.com/i)
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.queryByText(/Requester · requester@example.com/i)
      ).not.toBeInTheDocument()
    );
  });

  it('cancelling the lift confirm sends nothing', async () => {
    renderPage();
    await screen.findByText(/Requester · requester@example.com/i);
    fireEvent.click(screen.getByRole('button', { name: /Lift suspension/i }));
    expect(
      await screen.findByText(/Lift the suspension for requester@example.com/i)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
    await waitFor(() =>
      expect(
        screen.queryByText(/Lift the suspension for requester@example.com/i)
      ).not.toBeInTheDocument()
    );
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('unblocks a contact only after the confirm step, then updates the list', async () => {
    renderPage();
    await screen.findByText('ghost@example.com');
    fireEvent.click(screen.getByRole('button', { name: /^Unblock$/i }));
    expect(
      await screen.findByText(/Unblock ghost@example.com/i)
    ).toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Confirm unblock/i }));
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/admin/unblock-contact', {
        email: 'ghost@example.com',
      })
    );
    expect(
      await screen.findByText(/Contact unblocked: ghost@example.com/i)
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('ghost@example.com')).not.toBeInTheDocument()
    );
  });

  it('shows the server error when lifting fails', async () => {
    mockedPost.mockRejectedValueOnce({
      isAxiosError: true,
      response: { data: { message: 'That account is not currently suspended.' } },
    });
    renderPage();
    await screen.findByText(/Requester · requester@example.com/i);
    fireEvent.click(screen.getByRole('button', { name: /Lift suspension/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Confirm lift/i }));
    expect(
      await screen.findByText(/That account is not currently suspended/i)
    ).toBeInTheDocument();
  });

  it('shows the admin-required message to a signed-in non-admin', async () => {
    useAuthStore.setState({ user: { ...REGULAR_USER } });
    renderPage();
    expect(
      await screen.findByText(/suspension management needs the admin account/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Sign in as admin/i })
    ).toHaveAttribute('href', '/login?returnTo=%2Fadmin%2Fsuspensions');
    expect(
      screen.queryByRole('button', { name: /Lift suspension/i })
    ).not.toBeInTheDocument();
  });

  it('sends a signed-out visitor to sign in instead of rendering the lists', async () => {
    useAuthStore.setState({ user: null });
    renderPage();
    // <Navigate> moves the router to /login, where this standalone render
    // has no route — so the page is gone entirely.
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: /Suspensions/i })
      ).not.toBeInTheDocument()
    );
  });
});
