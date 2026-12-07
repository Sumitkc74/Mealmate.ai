import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ProfilePrivacyPage } from '@/pages/ProfilePrivacyPage';
import { useAuthStore } from '@/stores/authStore';
import { api } from '@/lib/api';
import type { User } from '@/types';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedDelete = api.delete as unknown as ReturnType<typeof vi.fn>;
const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;
const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;

function renderWithClient(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        {ui}
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const testUser: User = {
  id: 'u1',
  name: 'Chef Test',
  email: 'chef@test.com',
  role: 'user',
  pantry: [],
  dietaryPreferences: [],
  allergies: [],
};

describe('ProfilePrivacyPage delete-account recipe choice', () => {
  beforeEach(() => {
    mockedDelete.mockReset();
    mockedDelete.mockResolvedValue({ data: { success: true } });
    mockedGet.mockReset();
    mockedGet.mockResolvedValue({ data: { policy: { graceDays: 30 } } });
    mockedPost.mockReset();
    mockedPost.mockResolvedValue({ data: { success: true, message: 'Deletion cancelled.' } });
    localStorage.clear();
    useAuthStore.setState({ user: testUser, scheduledDeletion: null });
  });

  async function openDeleteModal() {
    const user = userEvent.setup();
    renderWithClient(<ProfilePrivacyPage />);
    await user.click(screen.getByRole('button', { name: /delete my account/i }));
    return user;
  }

  it('renders the recipe choice with "leave" as the default', async () => {
    await openDeleteModal();
    const leave = screen.getByRole('radio', { name: /^leave/i });
    const deleteToo = screen.getByRole('radio', { name: /^delete/i });
    expect(leave).toBeChecked();
    expect(deleteToo).not.toBeChecked();
    expect(
      screen.getByText(/my recipes stay in the shared library as community recipes, and anyone signed in can edit them/i)
    ).toBeInTheDocument();
  });

  it('sends deleteRecipes=false by default', async () => {
    const user = await openDeleteModal();
    await user.type(screen.getByLabelText(/type leave to confirm/i), 'LEAVE');
    await user.type(screen.getByLabelText(/confirm your password/i), 'secret-pass');
    await user.click(screen.getByRole('button', { name: /schedule deletion/i }));
    await waitFor(() => {
      expect(mockedDelete).toHaveBeenCalledWith('/auth/me', {
        data: { deleteRecipes: false, password: 'secret-pass' },
      });
    });
  });

  it('sends deleteRecipes=true when "Delete" is chosen', async () => {
    const user = await openDeleteModal();
    await user.click(screen.getByRole('radio', { name: /^delete/i }));
    await user.type(screen.getByLabelText(/type delete to confirm/i), 'DELETE');
    await user.type(screen.getByLabelText(/confirm your password/i), 'secret-pass');
    await user.click(screen.getByRole('button', { name: /schedule deletion/i }));
    await waitFor(() => {
      expect(mockedDelete).toHaveBeenCalledWith('/auth/me', {
        data: { deleteRecipes: true, password: 'secret-pass' },
      });
    });
  });

  it('promises the grace-period date and recovery in the modal', async () => {
    await openDeleteModal();
    const expected = new Date(
      Date.now() + 30 * 24 * 60 * 60 * 1000
    ).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    expect(
      screen.getByText(new RegExp(`permanently deleted on ${expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'))
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(/signing in alone does not cancel the deletion/i).length
    ).toBeGreaterThan(0);
  });

  it('shows the scheduled state with a Recover button instead of a delete button', async () => {
    const user = userEvent.setup();
    useAuthStore.setState({
      user: testUser,
      scheduledDeletion: {
        deleteAt: '2026-12-30T12:00:00.000Z',
        requestedAt: '2026-11-30T12:00:00.000Z',
      },
    });
    renderWithClient(<ProfilePrivacyPage />);
    expect(
      screen.getByText(/will be permanently deleted on December 30, 2026/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /delete my account/i })
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /recover my account/i }));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith('/auth/cancel-deletion');
    });
    expect(
      await screen.findByText(/scheduled deletion was cancelled/i)
    ).toBeInTheDocument();
  });

  it('lands on login with a deletion-scheduled confirmation', async () => {
    mockedDelete.mockResolvedValue({
      data: { success: true, deleteAt: '2027-01-01T12:00:00.000Z' },
    });
    function LoginProbe() {
      const location = useLocation();
      const message = (location.state as { message?: string } | null)?.message;
      return <div>{message ?? 'Login page'}</div>;
    }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter
          initialEntries={['/privacy/manage']}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <Routes>
            <Route path="/privacy/manage" element={<ProfilePrivacyPage />} />
            <Route path="/login" element={<LoginProbe />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /delete my account/i }));
    await user.type(screen.getByLabelText(/type leave to confirm/i), 'LEAVE');
    await user.type(screen.getByLabelText(/confirm your password/i), 'secret-pass');
    await user.click(screen.getByRole('button', { name: /schedule deletion/i }));
    expect(
      await screen.findByText(/your account deletion is scheduled/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/permanently deleted on January 1, 2027/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/signing in alone does not cancel it/i)
    ).toBeInTheDocument();
  });

  it('sends the password with the data export', async () => {
    const user = userEvent.setup();
    mockedPost.mockResolvedValue({ data: new Blob(['{}'], { type: 'application/json' }) });
    const createObjectURL = vi.fn(() => 'blob:export');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(window.URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(window.URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });
    renderWithClient(<ProfilePrivacyPage />);
    await user.type(screen.getByLabelText(/password for export/i), 'secret-pass');
    await user.click(screen.getByRole('button', { name: /export complete personal data/i }));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        '/auth/me/export',
        { password: 'secret-pass' },
        { responseType: 'blob' }
      );
    });
  });
});
