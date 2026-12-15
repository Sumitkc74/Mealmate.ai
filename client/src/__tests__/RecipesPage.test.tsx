import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RecipesPage } from '../pages/RecipesPage';
import { useAuthStore } from '@/stores/authStore';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
  };
});

const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;
const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;
const mockedDelete = api.delete as unknown as ReturnType<typeof vi.fn>;

function makeRecipe(id: string, overrides: Record<string, unknown> = {}) {
  return {
    _id: id,
    slug: `slug-${id}`,
    title: `Recipe ${id}`,
    description: `Tasty ${id}`,
    ingredients: [{ name: 'salt' }],
    instructions: ['cook'],
    prepTime: 5,
    cookTime: 10,
    servings: 2,
    tags: ['quick'],
    difficulty: 'easy',
    ...overrides,
  };
}

function renderPage(initial = '/recipes') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter
        initialEntries={[initial]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <Routes>
          <Route path="/recipes" element={<RecipesPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('RecipesPage', () => {
  beforeEach(() => {
    mockedGet.mockReset();
    mockedPost.mockReset();
    mockedDelete.mockReset();
    localStorage.clear();
    // SuggestedRecipes calls POST /ai/recipes/recommend; resolve to empty so the
    // panel renders quietly without affecting other assertions.
    mockedPost.mockResolvedValue({ data: { success: true, count: 0, results: [] } });
    useAuthStore.setState({
      user: {
        id: 'u1',
        name: 'Test',
        email: 't@x.com',
        role: 'user',
        pantry: [],
        dietaryPreferences: [],
        allergies: [],
      },
    });
  });

  it('renders recipe cards from the API', async () => {
    mockedGet.mockResolvedValueOnce({
      data: {
        success: true,
        page: 1,
        limit: 12,
        total: 2,
        pages: 1,
        items: [makeRecipe('a', { title: 'Pancakes' }), makeRecipe('b', { title: 'Spaghetti' })],
      },
    });

    renderPage();

    expect(await screen.findByText('Pancakes')).toBeInTheDocument();
    expect(screen.getByText('Spaghetti')).toBeInTheDocument();
    expect(screen.getByText('2 recipes')).toBeInTheDocument();
  });

  it('shows an empty state when no recipes', async () => {
    mockedGet.mockResolvedValueOnce({
      data: { success: true, page: 1, limit: 12, total: 0, pages: 1, items: [] },
    });

    renderPage();
    expect(await screen.findByRole('heading', { name: /no recipes yet/i })).toBeInTheDocument();
  });

  it('passes search query to the API after debounce', async () => {
    mockedGet.mockResolvedValue({
      data: { success: true, page: 1, limit: 12, total: 0, pages: 1, items: [] },
    });

    renderPage();
    const user = userEvent.setup();
    const searchBox = await screen.findByLabelText(/search recipes/i);
    await user.type(searchBox, 'chicken');

    await waitFor(
      () => {
        const calls = mockedGet.mock.calls;
        const last = calls[calls.length - 1];
        expect(last?.[1]?.params?.q).toBe('chicken');
      },
      { timeout: 2000 }
    );
  });
  it('saves a favorite with the heart toggle and filters to favorites only', async () => {
    // The server filters favorites before pagination: honor the param.
    mockedGet.mockImplementation((_url: string, config?: { params?: { favoritesOnly?: boolean } }) => {
      const items = config?.params?.favoritesOnly
        ? [makeRecipe('a', { title: 'Pancakes' })]
        : [makeRecipe('a', { title: 'Pancakes' }), makeRecipe('b', { title: 'Spaghetti' })];
      return Promise.resolve({
        data: { success: true, page: 1, limit: 12, total: items.length, pages: 1, items },
      });
    });
    mockedPost.mockImplementation((url: string) =>
      url === '/recipes/a/favorite'
        ? Promise.resolve({ data: { success: true, favoriteRecipes: ['a'] } })
        : Promise.resolve({ data: { success: true, count: 0, results: [] } })
    );
    renderPage();
    const user = userEvent.setup();

    const heart = await screen.findByRole('button', {
      name: /save pancakes to favorites/i,
    });
    expect(heart).toHaveAttribute('aria-pressed', 'false');
    await user.click(heart);
    expect(mockedPost).toHaveBeenCalledWith('/recipes/a/favorite');
    expect(
      await screen.findByRole('button', {
        name: /remove pancakes from favorites/i,
      })
    ).toHaveAttribute('aria-pressed', 'true');
    expect(useAuthStore.getState().user?.favoriteRecipes).toEqual(['a']);

    await user.click(screen.getByRole('button', { name: /^favorites$/i }));
    expect(await screen.findByText('Pancakes')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Spaghetti')).not.toBeInTheDocument()
    );
    const lastCall = mockedGet.mock.calls[mockedGet.mock.calls.length - 1];
    expect(lastCall?.[1]?.params?.favoritesOnly).toBe(true);
  });

});

describe('RecipesPage guest browsing', () => {
  function renderPageAsGuest() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useAuthStore.setState({ user: null });
    return render(
      <QueryClientProvider client={qc}>
        <MemoryRouter
          initialEntries={['/recipes']}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <Routes>
            <Route path="/recipes" element={<RecipesPage />} />
            <Route path="/login" element={<div>Login page</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
  }

  it('lets guests browse recipes without signing in', async () => {
    mockedGet.mockResolvedValueOnce({
      data: {
        success: true,
        page: 1,
        limit: 12,
        total: 1,
        pages: 1,
        items: [makeRecipe('a', { title: 'Pancakes' })],
      },
    });

    renderPageAsGuest();

    expect(await screen.findByText('Pancakes')).toBeInTheDocument();
  });

  it('lets guests open the add-recipe modal instead of sending them to sign in', async () => {
    mockedGet.mockResolvedValue({
      data: { success: true, page: 1, limit: 12, total: 0, pages: 1, items: [] },
    });

    renderPageAsGuest();
    const user = userEvent.setup();
    const addButtons = await screen.findAllByRole('button', { name: /\+ new recipe/i });
    await user.click(addButtons[0]!);

    // Guests can add recipes locally, so the modal opens instead of the
    // login page.
    expect(await screen.findByText('Add a New Recipe')).toBeInTheDocument();
    expect(screen.queryByText('Login page')).not.toBeInTheDocument();
  });

  it('hides the pantry-aware suggestions panel from guests', async () => {
    mockedGet.mockResolvedValue({
      data: { success: true, page: 1, limit: 12, total: 0, pages: 1, items: [] },
    });

    renderPageAsGuest();

    await screen.findByRole('heading', { name: /no recipes yet/i });
    expect(screen.queryByLabelText('Suggested for you')).not.toBeInTheDocument();
  });

  it('lets guests save favorites locally without an account', async () => {
    localStorage.clear();
    mockedPost.mockClear();
    mockedGet.mockResolvedValue({
      data: {
        success: true,
        page: 1,
        limit: 12,
        total: 1,
        pages: 1,
        items: [makeRecipe('a', { title: 'Pancakes' })],
      },
    });
    renderPageAsGuest();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: /save pancakes to favorites/i })
    );
    expect(
      await screen.findByRole('button', {
        name: /remove pancakes from favorites/i,
      })
    ).toHaveAttribute('aria-pressed', 'true');
    expect(JSON.parse(localStorage.getItem('mealmate.guestFavorites') ?? '[]')).toEqual(['a']);
    expect(mockedPost).not.toHaveBeenCalledWith('/recipes/a/favorite');
  });

  it('shows guests the Favorites only control and filters to local favorites', async () => {
    localStorage.clear();
    localStorage.setItem('mealmate.guestFavorites', JSON.stringify(['a']));
    mockedGet.mockResolvedValue({
      data: {
        success: true,
        page: 1,
        limit: 100,
        total: 2,
        pages: 1,
        items: [
          makeRecipe('a', { title: 'Pancakes' }),
          makeRecipe('b', { title: 'Waffles' }),
        ],
      },
    });
    renderPageAsGuest();
    const user = userEvent.setup();
    expect(await screen.findByText('Waffles')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^favorites$/i }));
    expect(screen.getByText('Pancakes')).toBeInTheDocument();
    expect(screen.queryByText('Waffles')).not.toBeInTheDocument();
    expect(screen.getByText('1 recipe')).toBeInTheDocument();
    expect(screen.queryByText(/page 1 of/i)).not.toBeInTheDocument();
  });
});
