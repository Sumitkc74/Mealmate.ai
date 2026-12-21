import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ScheduledDeletionBanner } from '@/components/ui/ScheduledDeletionBanner';
import { useAuthStore } from '@/stores/authStore';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;

const SCHEDULED = {
  deleteAt: '2026-12-30T12:00:00.000Z',
  requestedAt: '2026-11-30T12:00:00.000Z',
};

function renderBanner() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ScheduledDeletionBanner />
    </QueryClientProvider>
  );
}

describe('ScheduledDeletionBanner', () => {
  beforeEach(() => {
    mockedPost.mockReset();
    mockedPost.mockResolvedValue({
      data: { success: true, message: 'Deletion cancelled.' },
    });
    localStorage.clear();
    sessionStorage.clear();
  });

  it('renders nothing when nothing is scheduled', () => {
    useAuthStore.setState({ user: null, scheduledDeletion: null });
    renderBanner();
    expect(
      screen.queryByText(/requested for deletion/i)
    ).not.toBeInTheDocument();
  });

  it('shows both dates and asks whether to recover', () => {
    useAuthStore.setState({ user: null, scheduledDeletion: SCHEDULED });
    renderBanner();
    expect(
      screen.getByText(/requested for deletion on November 30, 2026/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/permanently deleted on December 30, 2026/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Recover my account/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Keep deletion scheduled/i })
    ).toBeInTheDocument();
  });

  it('hides for the session when "Keep deletion scheduled" is clicked', async () => {
    const user = userEvent.setup();
    useAuthStore.setState({ user: null, scheduledDeletion: SCHEDULED });
    renderBanner();
    expect(
      screen.getByText(/requested for deletion/i)
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: /Keep deletion scheduled/i })
    );
    expect(
      screen.queryByText(/requested for deletion/i)
    ).not.toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('recovers the account and shows a success notice', async () => {
    const user = userEvent.setup();
    useAuthStore.setState({ user: null, scheduledDeletion: SCHEDULED });
    renderBanner();
    await user.click(
      screen.getByRole('button', { name: /Recover my account/i })
    );
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/auth/cancel-deletion')
    );
    expect(
      await screen.findByText(/scheduled deletion was cancelled/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/requested for deletion/i)
    ).not.toBeInTheDocument();
  });
});
