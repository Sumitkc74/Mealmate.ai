import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { UserNotices } from '@/components/ui/UserNotices';
import { publishUserNotice, clearUserNotices } from '@/lib/userNotices';
import {
  flushOfflineGroceryQueue,
  getOfflineGroceryQueue,
  queueOfflineGroceryUpdate,
} from '@/lib/offlineSync';
import {
  reloadForSwUpdate,
  resetSwUpdateStateForTests,
  trackDirtyEdits,
} from '@/lib/swUpdateReload';
import { GroceryPage } from '@/pages/GroceryPage';
import { RegisterPage } from '@/pages/RegisterPage';
import type { User } from '@/types';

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

const testUser: User = {
  id: 'u1',
  name: 'Test',
  email: 't@x.com',
  role: 'user',
  pantry: [],
  dietaryPreferences: [],
  allergies: [],
};

function withClient(ui: React.ReactElement, entry = '/') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter
        initialEntries={[entry]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        {ui}
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('client review fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    clearUserNotices();
    resetSwUpdateStateForTests();
    useGuestStore.getState().clearAll();
    useAuthStore.setState({ user: testUser });
  });

  it('renders published background notices with dismiss', async () => {
    render(<UserNotices />);
    publishUserNotice('Guest data kept in this browser', 'warning');
    expect(await screen.findByText(/guest data kept/i)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: /dismiss notice/i }));
    expect(screen.queryByText(/guest data kept/i)).not.toBeInTheDocument();
  });

  it('permanent offline rejection is surfaced, not a silent revert', async () => {
    queueOfflineGroceryUpdate('list-1', 'item-1', { checked: true });
    mockedPatch.mockRejectedValue({ response: { status: 404 } });
    render(<UserNotices />);
    await flushOfflineGroceryQueue();
    expect(getOfflineGroceryQueue()).toEqual([]);
    expect(
      await screen.findByText(/queued grocery edit was rejected.*reverted/i)
    ).toBeInTheDocument();
  });

  it('SW update reload is deferred with a prompt while editing, immediate when idle', () => {
    const reload = vi.fn();
    reloadForSwUpdate(reload);
    expect(reload).toHaveBeenCalledTimes(1);

    resetSwUpdateStateForTests();
    reload.mockClear();
    trackDirtyEdits();
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    fireEvent.input(input, { target: { value: 'draft' } });
    reloadForSwUpdate(reload);
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText(/update is ready/i)).toBeInTheDocument();
    input.remove();
  });

  it('grocery list load error shows retry, not the empty state', async () => {
    mockedGet.mockRejectedValue(new Error('network down'));
    withClient(<GroceryPage />, '/grocery');
    expect(
      await screen.findByText(/grocery lists could not be loaded/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/no grocery lists yet/i)).not.toBeInTheDocument();
    const calls = mockedGet.mock.calls.length;
    await userEvent.setup().click(screen.getAllByRole('button', { name: /retry/i })[0]!);
    await waitFor(() => expect(mockedGet.mock.calls.length).toBeGreaterThan(calls));
  });

  it('registration preserves the return destination', async () => {
    mockedPost.mockResolvedValue({ data: { success: true, user: testUser } });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter
          initialEntries={[{ pathname: '/register', state: { from: '/planner' } }]}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <Routes>
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/planner" element={<div>Planner destination</div>} />
            <Route path="/recipes" element={<div>Recipes destination</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/full name/i), 'Test User');
    await user.type(screen.getByLabelText(/email/i), 't@x.com');
    await user.type(screen.getByLabelText(/^password$/i), 'password123');
    for (const box of screen.getAllByRole('checkbox')) {
      if (!(box as HTMLInputElement).checked) await user.click(box);
    }
    await user.click(screen.getByRole('button', { name: /create account/i }));
    expect(await screen.findByText('Planner destination')).toBeInTheDocument();
  });

  it('guest grocery quantity guard rejects negative amounts', () => {
    const s = useGuestStore.getState();
    const now = new Date().toISOString();
    s.addGroceryList({
      id: 'guest-list',
      user: 'guest',
      mealPlan: 'guest-plan',
      items: [],
      createdAt: now,
      updatedAt: now,
    });
    s.addGroceryItem('guest-list', {
      _id: 'i1',
      ingredient: 'milk',
      quantity: -2,
      category: 'dairy',
      checked: false,
    });
    expect(useGuestStore.getState().groceryLists[0]?.items).toEqual([]);
  });
});
