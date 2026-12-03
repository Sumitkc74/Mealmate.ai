import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GuidedTour, TOUR_REPLAY_EVENT } from '@/components/ui/GuidedTour';
import { useAuthStore } from '@/stores/authStore';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedPatch = api.patch as unknown as ReturnType<typeof vi.fn>;

function renderTour() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <nav>
        {['/recipes', '/planner', '/pantry', '/grocery', '/nutrition'].map((to) => (
          <a key={to} href={to} data-tour={to}>
            {to}
          </a>
        ))}
      </nav>
      <button
        type="button"
        onClick={() => window.dispatchEvent(new Event(TOUR_REPLAY_EVENT))}
      >
        How it works
      </button>
      <GuidedTour />
    </QueryClientProvider>
  );
}

describe('GuidedTour', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedPatch.mockReset();
    mockedPatch.mockResolvedValue({ data: { user: null } });
    useAuthStore.setState({ user: null });
  });

  it('shows on first visit, walks the sections in order, then stays hidden', async () => {
    const user = userEvent.setup();
    const { unmount } = renderTour();

    expect(screen.getByRole('dialog', { name: /how mealmate works/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Recipes' })).toBeInTheDocument();
    expect(screen.getByText(/1 of 5/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^next$/i }));
    expect(screen.getByRole('heading', { name: 'Planner' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^back$/i }));
    expect(screen.getByRole('heading', { name: 'Recipes' })).toBeInTheDocument();

    for (let i = 0; i < 4; i++) {
      await user.click(screen.getByRole('button', { name: /^next$/i }));
    }
    expect(screen.getByRole('heading', { name: 'Nutrition' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^done$/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem('mealmate.tourSeen')).toBe('1');

    unmount();
    renderTour();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('skip hides it and marks it seen', async () => {
    const user = userEvent.setup();
    renderTour();
    await user.click(screen.getByRole('button', { name: /^skip$/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem('mealmate.tourSeen')).toBe('1');
  });

  it('replays from How it works even after being seen', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mealmate.tourSeen', '1');
    renderTour();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /how it works/i }));
    expect(screen.getByRole('heading', { name: 'Recipes' })).toBeInTheDocument();
  });

  it('does not show when the account already dismissed it', () => {
    useAuthStore.setState({
      user: {
        id: 'u1',
        name: 'Test',
        email: 't@x.com',
        role: 'user',
        pantry: [],
        dietaryPreferences: [],
        allergies: [],
        dismissedHints: ['guided-tour'],
      },
    });
    renderTour();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('records dismissal on the account when signed in', async () => {
    const user = userEvent.setup();
    useAuthStore.setState({
      user: {
        id: 'u1',
        name: 'Test',
        email: 't@x.com',
        role: 'user',
        pantry: [],
        dietaryPreferences: [],
        allergies: [],
        dismissedHints: [],
      },
    });
    renderTour();
    await user.click(screen.getByRole('button', { name: /^skip$/i }));
    expect(mockedPatch).toHaveBeenCalledWith('/auth/me', {
      dismissedHints: ['guided-tour'],
    });
  });
});
