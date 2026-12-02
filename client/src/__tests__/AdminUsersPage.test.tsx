import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AdminUsersPage } from '@/pages/AdminUsersPage';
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
const mockedPatch = api.patch as unknown as ReturnType<typeof vi.fn>;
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

const USERS = [
  {
    id: 'u1',
    name: 'Victim',
    email: 'victim@example.com',
    role: 'user' as const,
    createdAt: '2026-11-28T12:00:00.000Z',
    lastSignInAt: '2026-11-29T12:00:00.000Z',
    locked: false,
    failedLoginAttempts: 0,
  },
  {
    id: 'u2',
    name: 'Locked User',
    email: 'locked@example.com',
    role: 'user' as const,
    createdAt: '2026-11-27T12:00:00.000Z',
    lastSignInAt: '2026-11-29T12:00:00.000Z',
    locked: true,
    failedLoginAttempts: 5,
  },
  {
    id: 'u3',
    name: 'Second Admin',
    email: 'admin2@example.com',
    role: 'admin' as const,
    createdAt: '2026-11-26T12:00:00.000Z',
    lastSignInAt: '2026-11-29T12:00:00.000Z',
    locked: false,
    failedLoginAttempts: 0,
  },
];

const DETAIL_U1 = {
  ...USERS[0],
  recipeCount: 2,
  mealPlanCount: 1,
  groceryListCount: 0,
  scheduledDeletion: {
    deleteAt: '2026-12-29T12:00:00.000Z',
    heldForReview: false,
  },
};

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AdminUsersPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('AdminUsersPage', () => {
  let users: typeof USERS;

  beforeEach(() => {
    mockedGet.mockClear();
    mockedPost.mockClear();
    mockedPatch.mockClear();
    mockedDelete.mockClear();
    users = [...USERS];
    mockedGet.mockImplementation((url: string) => {
      if (url === '/admin/users') {
        return Promise.resolve({ data: { users } });
      }
      if (url.startsWith('/admin/users?search=')) {
        const q = new URLSearchParams(url.split('?')[1]).get('search') ?? '';
        const needle = q.toLowerCase();
        return Promise.resolve({
          data: {
            users: users.filter(
              (u) =>
                u.email.toLowerCase().includes(needle) ||
                u.name.toLowerCase().includes(needle)
            ),
          },
        });
      }
      if (url === '/admin/users/u1') {
        return Promise.resolve({ data: { user: DETAIL_U1 } });
      }
      if (url === '/admin/users/u2') {
        return Promise.resolve({
          data: {
            user: {
              ...USERS[1],
              recipeCount: 0,
              mealPlanCount: 0,
              groceryListCount: 0,
              scheduledDeletion: null,
            },
          },
        });
      }
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
    mockedPost.mockImplementation((url: string) => {
      if (url === '/admin/users/u1/send-password-reset') {
        return Promise.resolve({
          data: { message: 'If the account can receive email, a password reset link is on its way.' },
        });
      }
      if (url === '/admin/users/u1/sign-out') {
        return Promise.resolve({
          data: { message: 'Signed out victim@example.com on all devices.', user: USERS[0] },
        });
      }
      if (url === '/admin/users/u2/unlock') {
        return Promise.resolve({
          data: { message: 'Account locked@example.com unlocked.', user: { ...USERS[1], locked: false } },
        });
      }
      return Promise.reject(new Error(`unexpected POST ${url}`));
    });
    mockedPatch.mockImplementation((url: string, body: { role: string }) => {
      if (url === '/admin/users/u1/role') {
        return Promise.resolve({
          data: { user: { ...USERS[0], role: body.role } },
        });
      }
      return Promise.reject(new Error(`unexpected PATCH ${url}`));
    });
    mockedDelete.mockImplementation((url: string) => {
      if (url === '/admin/users/u1') {
        users = users.filter((u) => u.id !== 'u1');
        return Promise.resolve({
          data: { message: 'Account victim@example.com deleted. Their recipes were left as community recipes.' },
        });
      }
      return Promise.reject(new Error(`unexpected DELETE ${url}`));
    });
    useAuthStore.setState({ user: { ...ADMIN_USER } });
  });

  it('renders rows with role and locked pills', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: /Users/i })).toBeInTheDocument();
    // Wait for the rows: the heading renders before the query resolves.
    expect(await screen.findByText('victim@example.com')).toBeInTheDocument();
    expect(screen.getByText('locked@example.com')).toBeInTheDocument();
    expect(screen.getByText('admin2@example.com')).toBeInTheDocument();
    // The page eyebrow plus the admin role pill.
    expect(screen.getAllByText('Admin')).toHaveLength(2);
    expect(screen.getByText('Locked')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Search by email or name/i)).toBeInTheDocument();
  });

  it('searches by email or name on the server', async () => {
    renderPage();
    await screen.findByText('victim@example.com');
    fireEvent.change(screen.getByPlaceholderText(/Search by email or name/i), {
      target: { value: 'locked' },
    });
    await waitFor(() =>
      expect(mockedGet).toHaveBeenCalledWith('/admin/users?search=locked')
    );
    expect(await screen.findByText('locked@example.com')).toBeInTheDocument();
    expect(screen.queryByText('victim@example.com')).not.toBeInTheDocument();
  });

  it('shows the admin-required message to a signed-in non-admin', async () => {
    useAuthStore.setState({ user: { ...REGULAR_USER } });
    renderPage();
    expect(
      await screen.findByText(/the users list needs the admin account/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Sign in as admin/i })).toHaveAttribute(
      'href',
      '/login?returnTo=%2Fadmin%2Fusers'
    );
  });

  it('shows nothing of the page when signed out', async () => {
    useAuthStore.setState({ user: null });
    renderPage();
    await waitFor(() =>
      expect(
        screen.queryByText('Every account, newest first.')
      ).not.toBeInTheDocument()
    );
  });

  it('expands a row to show counts and the scheduled deletion', async () => {
    renderPage();
    await screen.findByText('victim@example.com');
    fireEvent.click(screen.getAllByRole('button', { name: 'Details' })[0]!);
    expect(await screen.findByText('Joined')).toBeInTheDocument();
    expect(screen.getByText('Nov 28, 2026')).toBeInTheDocument();
    expect(screen.getByText('Nov 29, 2026')).toBeInTheDocument();
    expect(screen.getByText('Deletes on')).toBeInTheDocument();
    expect(screen.getByText('Dec 29, 2026')).toBeInTheDocument();
    expect(screen.getByText('Recipes')).toBeInTheDocument();
    expect(mockedGet).toHaveBeenCalledWith('/admin/users/u1');
  });

  it('deletes a user after the confirm step', async () => {
    renderPage();
    await screen.findByText('victim@example.com');
    fireEvent.click(screen.getAllByRole('button', { name: 'Details' })[0]!);
    await screen.findByText('Joined');
    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
    expect(
      screen.getByText(/Delete victim@example.com\?/i)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() =>
      expect(mockedDelete).toHaveBeenCalledWith('/admin/users/u1')
    );
    expect(
      await screen.findByText(/Account victim@example.com deleted/i)
    ).toBeInTheDocument();
  });

  it('changes a role after the confirm step', async () => {
    renderPage();
    await screen.findByText('victim@example.com');
    fireEvent.click(screen.getAllByRole('button', { name: 'Details' })[0]!);
    await screen.findByText('Joined');
    fireEvent.change(screen.getByLabelText('Role'), {
      target: { value: 'admin' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change role' }));
    expect(
      screen.getByText(/Change victim@example.com's role to admin\?/i)
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm role change' })
    );
    await waitFor(() =>
      expect(mockedPatch).toHaveBeenCalledWith('/admin/users/u1/role', {
        role: 'admin',
      })
    );
    expect(
      await screen.findByText(/victim@example.com is now an admin/i)
    ).toBeInTheDocument();
  });

  it('sends a password reset and shows the notice', async () => {
    renderPage();
    await screen.findByText('victim@example.com');
    fireEvent.click(screen.getAllByRole('button', { name: 'Details' })[0]!);
    await screen.findByText('Joined');
    fireEvent.click(
      screen.getByRole('button', { name: 'Send password reset' })
    );
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith(
        '/admin/users/u1/send-password-reset'
      )
    );
    expect(
      await screen.findByText(/a password reset link is on its way/i)
    ).toBeInTheDocument();
  });

  it('signs a user out everywhere after the confirm step', async () => {
    renderPage();
    await screen.findByText('victim@example.com');
    fireEvent.click(screen.getAllByRole('button', { name: 'Details' })[0]!);
    await screen.findByText('Joined');
    fireEvent.click(
      screen.getByRole('button', { name: 'Sign out everywhere' })
    );
    expect(
      screen.getByText(/Sign out victim@example.com on all devices\?/i)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm sign-out' }));
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/admin/users/u1/sign-out')
    );
    expect(
      await screen.findByText(/Signed out victim@example.com on all devices/i)
    ).toBeInTheDocument();
  });

  it('shows Unlock only for locked accounts and clears the lock', async () => {
    renderPage();
    await screen.findByText('locked@example.com');
    // One locked row: exactly one Unlock button on the list.
    expect(screen.queryByRole('button', { name: 'Unlock account' })).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Details' })[1]!);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Unlock account' })
      ).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Unlock account' }));
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/admin/users/u2/unlock')
    );
    expect(
      await screen.findByText(/Account locked@example.com unlocked/i)
    ).toBeInTheDocument();
  });
});
