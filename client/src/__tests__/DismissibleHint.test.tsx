import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DismissibleHint } from '@/components/ui/DismissibleHint';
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

const mockedPatch = api.patch as unknown as ReturnType<typeof vi.fn>;

const BASE_USER: User = {
  id: 'u1',
  name: 'Hint Test',
  email: 'hint@example.com',
  role: 'user',
  pantry: [],
  dietaryPreferences: [],
  allergies: [],
};

function renderHint(user: User | null) {
  useAuthStore.setState({ user });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <DismissibleHint hintKey="test-hint">
        This explains something longer.
      </DismissibleHint>
    </QueryClientProvider>
  );
}

describe('DismissibleHint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ user: null });
    mockedPatch.mockResolvedValue({
      data: { user: { ...BASE_USER, dismissedHints: ['test-hint'] } },
    });
  });

  it('shows the hint the first time for a signed-in user', () => {
    renderHint(BASE_USER);
    expect(screen.getByText(/This explains something longer/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Dismiss hint/i })).toBeInTheDocument();
  });

  it('hides after dismiss and PATCHes the key onto the profile', async () => {
    renderHint(BASE_USER);
    fireEvent.click(screen.getByRole('button', { name: /Dismiss hint/i }));
    await waitFor(() =>
      expect(mockedPatch).toHaveBeenCalledWith('/auth/me', {
        dismissedHints: ['test-hint'],
      })
    );
    expect(screen.queryByText(/This explains something longer/i)).not.toBeInTheDocument();
  });

  it('appends to keys the user already dismissed', async () => {
    mockedPatch.mockResolvedValue({
      data: { user: { ...BASE_USER, dismissedHints: ['other-hint', 'test-hint'] } },
    });
    renderHint({ ...BASE_USER, dismissedHints: ['other-hint'] });
    fireEvent.click(screen.getByRole('button', { name: /Dismiss hint/i }));
    await waitFor(() =>
      expect(mockedPatch).toHaveBeenCalledWith('/auth/me', {
        dismissedHints: ['other-hint', 'test-hint'],
      })
    );
  });

  it('stays hidden when the key is already dismissed', () => {
    renderHint({ ...BASE_USER, dismissedHints: ['test-hint'] });
    expect(screen.queryByText(/This explains something longer/i)).not.toBeInTheDocument();
    expect(mockedPatch).not.toHaveBeenCalled();
  });

  it('hides for the session only for guests, with no PATCH', () => {
    renderHint(null);
    expect(screen.getByText(/This explains something longer/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Dismiss hint/i }));
    expect(screen.queryByText(/This explains something longer/i)).not.toBeInTheDocument();
    expect(mockedPatch).not.toHaveBeenCalled();
  });
});
