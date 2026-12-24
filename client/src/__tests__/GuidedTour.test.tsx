import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useNavigate } from 'react-router-dom';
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

function NavButtons() {
  const navigate = useNavigate();
  return (
    <>
      {['/recipes', '/planner', '/pantry', '/grocery', '/nutrition'].map((to) => (
        <button key={to} type="button" onClick={() => navigate(to)}>
          go:{to}
        </button>
      ))}
    </>
  );
}

function renderTour(path = '/') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <nav>
          {['/recipes', '/planner', '/pantry', '/grocery', '/nutrition'].map((to) => (
            <a key={to} href={to} data-tour={to}>
              {to}
            </a>
          ))}
        </nav>
        <NavButtons />
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event(TOUR_REPLAY_EVENT))}
        >
          How it works
        </button>
        <GuidedTour />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

/** A new user who already finished the main tour in an earlier visit. */
function presetPageTourEligible() {
  localStorage.setItem('mealmate.tourSeen', '1');
  localStorage.setItem('mealmate.pageTours', '1');
}

describe('GuidedTour', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('mealmate_cookie_consent', JSON.stringify({ essential: true, analytics: false, marketing: false, decidedAt: '2026-12-21' }));
    mockedPatch.mockReset();
    mockedPatch.mockResolvedValue({ data: { user: null } });
    useAuthStore.setState({ user: null });
  });

  it('asks on the homepage, starts from the homepage on accept, walks sections, then stays hidden', async () => {
    const user = userEvent.setup();
    const { unmount } = renderTour();
    // Homepage asks first (non-modal); no tour dialog yet, and going
    // to the planner without accepting does not auto-open it.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: /guided tour offer/i })
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'go:/planner' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The offer follows a first-time user to any landing page.
    expect(
      screen.getByRole('region', { name: /guided tour offer/i })
    ).toBeInTheDocument();
    unmount();
    const second = renderTour();
    await user.click(
      screen.getByRole('button', { name: /start guided tour/i })
    );

    expect(screen.getByRole('dialog', { name: /how mealmate works/i })).toBeInTheDocument();
    // Workflow order: pantry first, then recipes, planner, grocery.
    expect(screen.getByRole('heading', { name: 'Pantry' })).toBeInTheDocument();
    expect(screen.getByText(/1 of 5/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^next$/i }));
    expect(screen.getByRole('heading', { name: 'Recipes' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^next$/i }));
    expect(screen.getByRole('heading', { name: 'Planner' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^next$/i }));
    expect(screen.getByRole('heading', { name: 'Grocery' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^back$/i }));
    expect(screen.getByRole('heading', { name: 'Planner' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^next$/i }));

    for (let i = 0; i < 1; i++) {
      await user.click(screen.getByRole('button', { name: /^next$/i }));
    }
    expect(screen.getByRole('heading', { name: 'Nutrition' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^done$/i }));
    // Tour ran from the homepage; the Recipes page card shows on
    // first visit to Recipes.
    await user.click(screen.getByRole('button', { name: 'go:/recipes' }));
    await user.click(screen.getByRole('button', { name: /got it/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem('mealmate.tourSeen')).toBe('1');

    second.unmount();
    renderTour();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: /guided tour offer/i })
    ).not.toBeInTheDocument();
  });

  it('asks on any landing page and guides to the homepage', async () => {
    const user = userEvent.setup();
    renderTour('/planner');
    expect(
      screen.getByRole('region', { name: /guided tour offer/i })
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: /start guided tour/i })
    );
    expect(screen.getByRole('dialog', { name: /how mealmate works/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Pantry' })).toBeInTheDocument();
  });

  it('declining on the homepage is remembered and gives no page cards', async () => {
    const user = userEvent.setup();
    const { unmount } = renderTour();
    await user.click(screen.getByRole('button', { name: /no thanks/i }));
    expect(
      screen.queryByRole('region', { name: /guided tour offer/i })
    ).not.toBeInTheDocument();
    expect(localStorage.getItem('mealmate.tourSeen')).toBe('1');

    await user.click(screen.getByRole('button', { name: 'go:/recipes' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    unmount();
    renderTour();
    expect(
      screen.queryByRole('region', { name: /guided tour offer/i })
    ).not.toBeInTheDocument();
  });

  it('existing users get no homepage prompt', () => {
    localStorage.setItem('mealmate.tourSeen', '1');
    renderTour();
    expect(
      screen.queryByRole('region', { name: /guided tour offer/i })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('skip hides it and marks it seen', async () => {
    const user = userEvent.setup();
    renderTour();
    await user.click(screen.getByRole('button', { name: /start guided tour/i }));
    await user.click(screen.getByRole('button', { name: /^skip$/i }));
    expect(localStorage.getItem('mealmate.tourSeen')).toBe('1');
    await user.click(screen.getByRole('button', { name: 'go:/recipes' }));
    await user.click(screen.getByRole('button', { name: /got it/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('replays from How it works even after being seen', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mealmate.tourSeen', '1');
    renderTour();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /how it works/i }));
    expect(screen.getByRole('heading', { name: 'Pantry' })).toBeInTheDocument();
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
    expect(
      screen.queryByRole('region', { name: /guided tour offer/i })
    ).not.toBeInTheDocument();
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
    await user.click(screen.getByRole('button', { name: /start guided tour/i }));
    await user.click(screen.getByRole('button', { name: /^skip$/i }));
    expect(mockedPatch).toHaveBeenCalledWith('/auth/me', {
      dismissedHints: ['guided-tour'],
    });
  });

  it('shows a page card on first visit to a page after the main tour, once', async () => {
    const user = userEvent.setup();
    const { unmount } = renderTour();
    await user.click(screen.getByRole('button', { name: /start guided tour/i }));
    await user.click(screen.getByRole('button', { name: 'go:/planner' }));

    // Main tour first; the page card follows it.
    await user.click(screen.getByRole('button', { name: /^skip$/i }));
    expect(
      screen.getByRole('dialog', { name: /about the planner page/i })
    ).toBeInTheDocument();
    expect(screen.getByText(/fill with AI/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /got it/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem('mealmate.pageTourSeen.planner')).toBe('1');

    // Another page still gets its own first-visit card.
    await user.click(screen.getByRole('button', { name: 'go:/pantry' }));
    expect(
      screen.getByRole('dialog', { name: /about the pantry page/i })
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /got it/i }));

    unmount();
    renderTour('/planner');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('does not give page cards to a user who saw the main tour before they existed', () => {
    localStorage.setItem('mealmate.tourSeen', '1');
    renderTour('/recipes');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem('mealmate.pageTours')).toBe('legacy');
  });

  it('skip all turns off every page card', async () => {
    const user = userEvent.setup();
    renderTour();
    await user.click(screen.getByRole('button', { name: /start guided tour/i }));
    await user.click(screen.getByRole('button', { name: 'go:/planner' }));
    await user.click(screen.getByRole('button', { name: /^skip$/i }));
    expect(
      screen.getByRole('dialog', { name: /about the planner page/i })
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /skip all/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem('mealmate.pageTourSeen.nutrition')).toBe('1');

    await user.click(screen.getByRole('button', { name: 'go:/planner' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the recipe card on a recipe page, not on the new-recipe form', () => {
    presetPageTourEligible();
    const { unmount } = renderTour('/recipes/abc123');
    expect(
      screen.getByRole('dialog', { name: /about the recipe page/i })
    ).toBeInTheDocument();
    unmount();
    renderTour('/recipes/new');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('records a page-card dismissal on the account when signed in', async () => {
    const user = userEvent.setup();
    presetPageTourEligible();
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
    renderTour('/pantry');
    await user.click(screen.getByRole('button', { name: /got it/i }));
    expect(mockedPatch).toHaveBeenCalledWith('/auth/me', {
      dismissedHints: ['page-tour:pantry'],
    });
  });

  it('page cards dismissed on the account stay hidden, others still show', async () => {
    const user = userEvent.setup();
    presetPageTourEligible();
    useAuthStore.setState({
      user: {
        id: 'u1',
        name: 'Test',
        email: 't@x.com',
        role: 'user',
        pantry: [],
        dietaryPreferences: [],
        allergies: [],
        dismissedHints: ['guided-tour', 'page-tour:recipes'],
      },
    });
    renderTour('/recipes');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'go:/planner' }));
    expect(
      screen.getByRole('dialog', { name: /about the planner page/i })
    ).toBeInTheDocument();
  });
  it('account switch: a new account gets the homepage offer even if the previous dismissed it', () => {
    const base = {
      name: 'Test', email: 't@x.com', role: 'user' as const,
      pantry: [], dietaryPreferences: [], allergies: [],
    };
    useAuthStore.setState({
      user: { ...base, id: 'u1', dismissedHints: ['guided-tour'] },
    });
    renderTour();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: /guided tour offer/i })
    ).not.toBeInTheDocument();
    act(() => {
      useAuthStore.setState({ user: null });
    });
    act(() => {
      useAuthStore.setState({
        user: { ...base, id: 'u2', email: 'new@x.com', dismissedHints: [] },
      });
    });
    // The new account is asked on the homepage like a new visitor.
    expect(
      screen.getByRole('region', { name: /guided tour offer/i })
    ).toBeInTheDocument();
  });


  it('traps focus in the card and Escape closes it', async () => {
    const user = userEvent.setup();
    renderTour();
    await user.click(screen.getByRole('button', { name: /start guided tour/i }));
    const dialog = screen.getByRole('dialog', { name: /how mealmate works/i });
    // Focus lands inside the dialog (primary action).
    expect(dialog.contains(document.activeElement)).toBe(true);
    // Tab from the last button wraps to the first inside the dialog.
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    expect(localStorage.getItem('mealmate.tourSeen')).toBe('1');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem('mealmate.tourSeen')).toBe('1');
  });
});

describe('GuidedTour cookie-banner signal', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedPatch.mockReset();
    mockedPatch.mockResolvedValue({ data: { user: null } });
    useAuthStore.setState({ user: null });
  });

  it('announces the offer prompt so the cookie banner stays hidden', async () => {
    const seen: boolean[] = [];
    const listener = (e: Event) =>
      seen.push(Boolean((e as CustomEvent).detail));
    window.addEventListener('mealmate:tour-open', listener);
    try {
      const user = userEvent.setup();
      renderTour();
      expect(
        screen.getByRole('region', { name: /guided tour offer/i })
      ).toBeInTheDocument();
      // Banner hides while the offer is up...
      expect(seen[seen.length - 1]).toBe(true);
      await user.click(screen.getByRole('button', { name: /no thanks/i }));
      // ...and may show again once the offer is answered.
      expect(seen[seen.length - 1]).toBe(false);
    } finally {
      window.removeEventListener('mealmate:tour-open', listener);
    }
  });
});
