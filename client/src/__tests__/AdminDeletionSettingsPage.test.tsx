import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AdminDeletionSettingsPage } from '@/pages/AdminDeletionSettingsPage';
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
const mockedPatch = api.patch as unknown as ReturnType<typeof vi.fn>;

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

const SAVED = {
  tokenTtlDays: 30,
  graceDays: 30,
  flagThreshold: 3,
  suspensionDays: 30,
  inactivityDays: 30,
};

function mockGetSuccess(settings = SAVED) {
  mockedGet.mockResolvedValue({ data: { settings } });
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AdminDeletionSettingsPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('AdminDeletionSettingsPage', () => {
  beforeEach(() => {
    mockedGet.mockClear();
    mockedPatch.mockClear();
    useAuthStore.setState({ user: { ...ADMIN_USER } });
  });

  it('loads the saved values into the inputs', async () => {
    mockGetSuccess();
    renderPage();
    expect(
      await screen.findByRole('heading', { name: /Deletion settings/i })
    ).toBeInTheDocument();
    // The form renders once the settings load — wait for the first input,
    // then the rest are there too.
    expect(await screen.findByLabelText(/Link valid for/i)).toHaveValue(30);
    expect(screen.getByLabelText(/Deletion delay after approval/i)).toHaveValue(30);
    expect(screen.getByLabelText(/Flags before suspension/i)).toHaveValue(3);
    expect(screen.getByLabelText(/Suspension length/i)).toHaveValue(30);
    expect(screen.getByLabelText(/Inactivity required/i)).toHaveValue(30);
    expect(mockedGet).toHaveBeenCalledWith('/admin/deletion-settings');
    expect(
      screen.getByRole('button', { name: /Save settings/i })
    ).toBeInTheDocument();
  });

  it('saves the edited values and shows a success state', async () => {
    mockGetSuccess();
    mockedPatch.mockResolvedValue({
      data: {
        settings: { ...SAVED, graceDays: 14, inactivityDays: 0 },
      },
    });
    renderPage();
    const grace = await screen.findByLabelText(/Deletion delay after approval/i);
    const inactivity = screen.getByLabelText(/Inactivity required/i);
    fireEvent.change(grace, { target: { value: '14' } });
    fireEvent.change(inactivity, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /Save settings/i }));
    await waitFor(() =>
      expect(mockedPatch).toHaveBeenCalledWith('/admin/deletion-settings', {
        tokenTtlDays: 30,
        graceDays: 14,
        flagThreshold: 3,
        suspensionDays: 30,
        inactivityDays: 0,
      })
    );
    expect(await screen.findByText(/Settings saved/i)).toBeInTheDocument();
  });

  it('rejects an out-of-range value without calling the API', async () => {
    mockGetSuccess();
    renderPage();
    const grace = await screen.findByLabelText(/Deletion delay after approval/i);
    fireEvent.change(grace, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /Save settings/i }));
    expect(
      await screen.findByText(/must be between 1 and 365/i)
    ).toBeInTheDocument();
    expect(mockedPatch).not.toHaveBeenCalled();
  });

  it('rejects a non-number value without calling the API', async () => {
    mockGetSuccess();
    renderPage();
    const threshold = await screen.findByLabelText(/Flags before suspension/i);
    fireEvent.change(threshold, { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: /Save settings/i }));
    expect(
      await screen.findByText(/must be a whole number/i)
    ).toBeInTheDocument();
    expect(mockedPatch).not.toHaveBeenCalled();
  });

  it('shows the server error when saving fails', async () => {
    mockGetSuccess();
    mockedPatch.mockRejectedValue({
      isAxiosError: true,
      response: { data: { message: 'graceDays must be between 1 and 365.' } },
    });
    renderPage();
    const grace = await screen.findByLabelText(/Deletion delay after approval/i);
    fireEvent.change(grace, { target: { value: '14' } });
    fireEvent.click(screen.getByRole('button', { name: /Save settings/i }));
    expect(
      await screen.findByText(/graceDays must be between 1 and 365/i)
    ).toBeInTheDocument();
  });

  it('shows the admin-required message to a signed-in non-admin', async () => {
    useAuthStore.setState({ user: { ...REGULAR_USER } });
    mockGetSuccess();
    renderPage();
    expect(
      await screen.findByText(/deletion settings need the admin account/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Sign in as admin/i })
    ).toHaveAttribute('href', '/login?returnTo=%2Fadmin%2Fsettings');
    expect(
      screen.queryByRole('button', { name: /Save settings/i })
    ).not.toBeInTheDocument();
  });

  it('sends a signed-out visitor to sign in instead of rendering the form', async () => {
    useAuthStore.setState({ user: null });
    mockGetSuccess();
    renderPage();
    // <Navigate> moves the router to /login, where this standalone render
    // has no route — so the settings form is gone entirely.
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: /Save settings/i })
      ).not.toBeInTheDocument()
    );
    expect(
      screen.queryByRole('heading', { name: /Deletion settings/i })
    ).not.toBeInTheDocument();
  });
});
