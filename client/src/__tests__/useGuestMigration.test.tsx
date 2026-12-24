import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useGuestMigrationOnSignIn } from '@/hooks/useGuestMigration';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { migrateGuestData } from '@/lib/guestMigration';
import type { User } from '@/types';

vi.mock('@/lib/guestMigration', () => ({
  migrateGuestData: vi.fn(),
}));

const mockedMigrate = migrateGuestData as unknown as ReturnType<typeof vi.fn>;

function user(id: string): User {
  return {
    id,
    name: `User ${id}`,
    email: `${id}@example.com`,
    role: 'user',
    pantry: [],
    dietaryPreferences: [],
    allergies: [],
  };
}

function Probe() {
  useGuestMigrationOnSignIn();
  return <div>probe</div>;
}

function renderProbe() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Probe />
    </QueryClientProvider>
  );
}

describe('useGuestMigrationOnSignIn (auth sync trigger)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useGuestStore.getState().clearAll();
    useAuthStore.setState({ user: null });
    // A successful migration clears the guest store, like the real one.
    mockedMigrate.mockImplementation(async () => {
      useGuestStore.getState().clearAll();
      return { failures: [], warnings: [] };
    });
  });

  it('does not run for a guest or when there is no guest data', async () => {
    useGuestStore.getState().addPantryItem({ ingredient: 'tomato', quantity: '1', unit: 'pcs' });
    renderProbe();
    await act(async () => {});
    expect(mockedMigrate).not.toHaveBeenCalled();

    useGuestStore.getState().clearAll();
    act(() => useAuthStore.setState({ user: user('u1') }));
    await act(async () => {});
    expect(mockedMigrate).not.toHaveBeenCalled();
  });

  it('runs once per account and re-arms on an account switch', async () => {
    useGuestStore.getState().addPantryItem({ ingredient: 'tomato', quantity: '1', unit: 'pcs' });
    act(() => useAuthStore.setState({ user: user('u1') }));
    const { rerender } = renderProbe();
    await waitFor(() => expect(mockedMigrate).toHaveBeenCalledTimes(1));

    // Same account re-rendering must not migrate twice.
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <Probe />
      </QueryClientProvider>
    );
    await act(async () => {});
    expect(mockedMigrate).toHaveBeenCalledTimes(1);

    // A different account signing in re-arms migration for that account
    // (new guest data arrived in the meantime).
    useGuestStore.getState().addPantryItem({ ingredient: 'onion', quantity: '1', unit: 'pcs' });
    act(() => useAuthStore.setState({ user: user('u2') }));
    await waitFor(() => expect(mockedMigrate).toHaveBeenCalledTimes(2));
  });

  it('re-arms after a failed migration so the next sign-in retries', async () => {
    useGuestStore.getState().addPantryItem({ ingredient: 'tomato', quantity: '1', unit: 'pcs' });
    // Migration leaves the guest data in place (failure kept for retry).
    mockedMigrate.mockResolvedValue({
      failures: ['pantry item could not move'],
      warnings: [],
    });
    act(() => useAuthStore.setState({ user: user('u1') }));
    renderProbe();
    await waitFor(() => expect(mockedMigrate).toHaveBeenCalledTimes(1));

    act(() => useAuthStore.setState({ user: null }));
    act(() => useAuthStore.setState({ user: user('u1') }));
    await waitFor(() => expect(mockedMigrate).toHaveBeenCalledTimes(2));
  });
});
