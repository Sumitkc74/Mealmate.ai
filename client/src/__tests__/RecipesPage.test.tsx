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

  it('keeps secondary toggles behind a More options disclosure', async () => {
    mockedGet.mockResolvedValue({
      data: { success: true, page: 1, limit: 12, total: 0, pages: 1, items: [] },
    });
    renderPage();
    const user = userEvent.setup();

    const more = await screen.findByRole('button', { name: /^more options$/i });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    // Hidden on phones until opened; sm:contents keeps wider screens
    // showing the toggles inline as before.
    expect(document.getElementById('recipe-more-options')).toHaveClass(
      'hidden',
      'sm:contents'
    );

    await user.click(more);
    expect(
      screen.getByRole('button', { name: /^fewer options$/i })
    ).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById('recipe-more-options')).toHaveClass(
      'flex',
      'flex-wrap',
      'gap-2.5'
    );
    expect(
      screen.getByRole('button', { name: /^cookable now$/i })
    ).toBeInTheDocument();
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

  it('shows pantry match on cards and filters to cookable now', async () => {
    const current = useAuthStore.getState().user!;
    useAuthStore.setState({
      user: { ...current, pantry: [{ ingredient: 'salt' }] },
    });
    mockedGet.mockResolvedValue({
      data: {
        success: true,
        page: 1,
        limit: 100,
        total: 2,
        pages: 1,
        items: [
          makeRecipe('a', { title: 'Salt Soup', ingredients: [{ name: 'salt' }] }),
          makeRecipe('b', {
            title: 'Beef Stew',
            ingredients: [{ name: 'beef' }, { name: 'salt' }],
          }),
        ],
      },
    });
    renderPage();
    const user = userEvent.setup();
    expect(await screen.findByText('Salt Soup')).toBeInTheDocument();
    expect(screen.getByText('Beef Stew')).toBeInTheDocument();
    expect(screen.getByText(/pantry match 100%/i)).toBeInTheDocument();
    expect(screen.getByText(/pantry match 50%/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^cookable now$/i }));
    expect(screen.getByText('Salt Soup')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Beef Stew')).not.toBeInTheDocument()
    );
    expect(screen.getByText('1 recipe')).toBeInTheDocument();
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
    const addButtons = await screen.findAllByRole('button', { name: /^new recipe$/i });
    await user.click(addButtons[0]!);

    // Guests can add recipes locally, so the modal opens instead of the
    // login page.
    expect(await screen.findByText('Add a New Recipe')).toBeInTheDocument();
    expect(screen.queryByText('Login page')).not.toBeInTheDocument();
  });

  it('shows the pantry-aware suggestions panel to guests', async () => {
    mockedGet.mockResolvedValue({
      data: { success: true, page: 1, limit: 12, total: 0, pages: 1, items: [] },
    });

    renderPageAsGuest();

    await screen.findByRole('heading', { name: /no recipes yet/i });
    expect(screen.getByLabelText('Suggested for you')).toBeInTheDocument();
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

describe('RecipesPage client filters', () => {
  const items = [
    makeRecipe('a', {
      title: 'Quick Salad',
      cuisine: 'Italian',
      tags: ['lunch', 'vegan'],
      prepTime: 5,
      cookTime: 5,
      ingredients: [{ name: 'lettuce' }],
    }),
    makeRecipe('b', {
      title: 'Slow Peanut Stew',
      cuisine: 'Asian',
      tags: ['dinner'],
      prepTime: 20,
      cookTime: 60,
      ingredients: [{ name: 'peanut butter' }, { name: 'beef' }],
    }),
  ];

  beforeEach(() => {
    mockedGet.mockReset();
    mockedPost.mockReset();
    mockedPost.mockResolvedValue({ data: { success: true, count: 0, results: [] } });
    localStorage.clear();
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
    mockedGet.mockResolvedValue({
      data: { success: true, page: 1, limit: 100, total: 2, pages: 1, items },
    });
  });

  it('filters by cooking time, meal type and dietary over the full library', async () => {
    renderPage();
    const user = userEvent.setup();
    expect(await screen.findByText('Slow Peanut Stew')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^filters/i }));

    await user.selectOptions(screen.getByLabelText(/cooking time/i), '15');
    expect(screen.getByText('Quick Salad')).toBeInTheDocument();
    expect(screen.queryByText('Slow Peanut Stew')).not.toBeInTheDocument();
    expect(screen.getByText('1 recipe')).toBeInTheDocument();
    // Wide fetch so the client filter sees more than one page.
    const last = mockedGet.mock.calls[mockedGet.mock.calls.length - 1];
    expect(last?.[1]?.params?.limit).toBe(100);

    await user.selectOptions(screen.getByLabelText(/cooking time/i), '');
    await user.selectOptions(screen.getByLabelText(/meal type/i), 'dinner');
    expect(await screen.findByText('Slow Peanut Stew')).toBeInTheDocument();
    expect(screen.queryByText('Quick Salad')).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText(/meal type/i), '');
    await user.selectOptions(screen.getByLabelText(/dietary/i), 'vegetarian');
    expect(await screen.findByText('Quick Salad')).toBeInTheDocument();
    expect(screen.queryByText('Slow Peanut Stew')).not.toBeInTheDocument();
  });

  it('hides recipes with saved allergies and offers cuisine/tag dropdowns', async () => {
    const current = useAuthStore.getState().user!;
    useAuthStore.setState({ user: { ...current, allergies: ['peanuts'] } });
    renderPage();
    const user = userEvent.setup();
    expect(await screen.findByText('Slow Peanut Stew')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /hide my allergens/i }));
    expect(screen.getByText('Quick Salad')).toBeInTheDocument();
    expect(screen.queryByText('Slow Peanut Stew')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^filters/i }));
    const cuisineInput = screen.getByLabelText(/cuisine/i);
    expect(cuisineInput).toHaveAttribute('list', 'cuisine-options');
    const cuisineOptions = document.querySelectorAll('#cuisine-options option');
    expect([...cuisineOptions].map((o) => o.getAttribute('value'))).toEqual([
      'Asian',
      'Italian',
    ]);
    const tagOptions = document.querySelectorAll('#tag-options option');
    expect([...tagOptions].map((o) => o.getAttribute('value'))).toContain('vegan');
  });

  it('explains when no allergies are saved yet', async () => {
    renderPage();
    const user = userEvent.setup();
    expect(await screen.findByText('Quick Salad')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /hide my allergens/i }));
    expect(screen.getByText(/no allergies saved yet/i)).toBeInTheDocument();
    expect(screen.getByText('Slow Peanut Stew')).toBeInTheDocument();
  });
});

describe('RecipesPage full-library filtering', () => {
  it('finds a cookable recipe beyond the first 100, then paginates filtered results', async () => {
    localStorage.clear();
    mockedPost.mockResolvedValue({ data: { success: true, count: 0, results: [] } });
    useAuthStore.setState({
      user: {
        id: 'u1', name: 'Test', email: 't@x.com', role: 'user',
        pantry: [{ ingredient: 'salt', quantity: '1', unit: 'tsp' }],
        dietaryPreferences: [], allergies: [],
      },
    });
    const page1 = Array.from({ length: 100 }, (_, i) =>
      makeRecipe(`p1-${i}`, { title: `Beef ${i}`, ingredients: [{ name: 'beef', quantity: 100, unit: 'g' }] })
    );
    const page2 = [
      makeRecipe('deep', { title: 'Deep Salt Soup', ingredients: [{ name: 'salt', quantity: 1, unit: 'tsp' }] }),
      // Partial stock must not count as cookable.
      makeRecipe('partial', { title: 'Partial Salt Soup', ingredients: [{ name: 'salt', quantity: 5, unit: 'tsp' }] }),
    ];
    mockedGet.mockReset();
    mockedGet.mockImplementation((_url: string, opts?: { params?: Record<string, unknown> }) => {
      const page = Number(opts?.params?.page ?? 1);
      const limit = Number(opts?.params?.limit ?? 12);
      if (limit === 100) {
        return Promise.resolve({
          data: { success: true, page, limit, total: 102, pages: 2, items: page === 1 ? page1 : page2 },
        });
      }
      return Promise.resolve({
        data: { success: true, page, limit, total: 102, pages: 9, items: page1.slice(0, limit) },
      });
    });
    renderPage();
    const user = userEvent.setup();
    expect(await screen.findByText('Beef 0')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^cookable now$/i }));
    expect(await screen.findByText('Deep Salt Soup')).toBeInTheDocument();
    expect(screen.queryByText('Partial Salt Soup')).not.toBeInTheDocument();
    expect(screen.getByText('1 recipe')).toBeInTheDocument();
    const pagesFetched = mockedGet.mock.calls
      .filter((c) => c[1]?.params?.limit === 100)
      .map((c) => c[1]?.params?.page);
    expect(pagesFetched).toContain(2);
  });

  it('search by meaning posts the description and shows ranked results', async () => {
    mockedGet.mockResolvedValue({
      data: { success: true, page: 1, limit: 12, total: 1, pages: 1, items: [makeRecipe('a', { title: 'Pancakes' })] },
    });
    mockedPost.mockImplementation((url: string) => {
      if (url === '/ai/recipes/search') {
        return Promise.resolve({
          data: {
            success: true,
            mode: 'meaning',
            query: 'spicy noodle soup',
            count: 1,
            items: [makeRecipe('s', { title: 'Spicy Noodle Soup', searchScore: 0.82 })],
          },
        });
      }
      return Promise.resolve({ data: { success: true, count: 0, results: [] } });
    });
    renderPage();
    const user = userEvent.setup();
    expect(await screen.findByText('Pancakes')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /search by meaning/i }));
    expect(screen.getByText(/match the meaning, not/i)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/search recipes/i), 'spicy noodle soup');
    expect(await screen.findByText('Spicy Noodle Soup')).toBeInTheDocument();
    expect(mockedPost).toHaveBeenCalledWith(
      '/ai/recipes/search',
      expect.objectContaining({ query: 'spicy noodle soup' }),
      expect.objectContaining({ signal: expect.anything() })
    );
  });

  it('shows a plain note when meaning search falls back to keywords', async () => {
    mockedGet.mockResolvedValue({
      data: { success: true, page: 1, limit: 12, total: 0, pages: 1, items: [] },
    });
    mockedPost.mockImplementation((url: string) => {
      if (url === '/ai/recipes/search') {
        return Promise.resolve({
          data: {
            success: true,
            mode: 'keyword-fallback',
            query: 'soup',
            count: 1,
            note: 'Meaning search is unavailable right now, so these are keyword matches.',
            items: [makeRecipe('s', { title: 'Tomato Soup' })],
          },
        });
      }
      return Promise.resolve({ data: { success: true, count: 0, results: [] } });
    });
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /search by meaning/i }));
    await user.type(screen.getByLabelText(/search recipes/i), 'soup');
    expect(await screen.findByText('Tomato Soup')).toBeInTheDocument();
    expect(screen.getByText(/these are keyword/i)).toBeInTheDocument();
  });

  it('clears previous meaning results as soon as the description changes', async () => {
    mockedGet.mockResolvedValue({
      data: { success: true, page: 1, limit: 12, total: 0, pages: 1, items: [] },
    });
    let resolveSecond: (v: unknown) => void = () => {};
    mockedPost.mockImplementation((url: string, body?: { query?: string }) => {
      if (url === '/ai/recipes/search' && body?.query === 'soup') {
        return Promise.resolve({
          data: { success: true, mode: 'meaning', query: 'soup', count: 1, items: [makeRecipe('s', { title: 'Tomato Soup' })] },
        });
      }
      if (url === '/ai/recipes/search') {
        return new Promise((resolve) => { resolveSecond = resolve; });
      }
      return Promise.resolve({ data: { success: true, count: 0, results: [] } });
    });
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /search by meaning/i }));
    await user.type(screen.getByLabelText(/search recipes/i), 'soup');
    expect(await screen.findByText('Tomato Soup')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/search recipes/i), ' salad');
    // Old results must not sit under the new description.
    expect(screen.queryByText('Tomato Soup')).not.toBeInTheDocument();
    expect(screen.getByText(/searching for/i)).toBeInTheDocument();
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith(
        '/ai/recipes/search',
        expect.objectContaining({ query: 'soup salad' }),
        expect.anything()
      )
    );
    resolveSecond({
      data: { success: true, mode: 'meaning', query: 'soup salad', count: 1, items: [makeRecipe('t', { title: 'Garden Salad' })] },
    });
    expect(await screen.findByText('Garden Salad')).toBeInTheDocument();
  });

  it('offers closest alternatives when meaning search finds nothing', async () => {
    mockedGet.mockResolvedValue({
      data: {
        success: true, page: 1, limit: 12, total: 2, pages: 1,
        items: [
          makeRecipe('a', { title: 'Mushroom Risotto', ingredients: [{ name: 'mushroom' }, { name: 'rice' }] }),
          makeRecipe('b', { title: 'Beef Stew', ingredients: [{ name: 'beef' }] }),
        ],
      },
    });
    mockedPost.mockImplementation((url: string) =>
      url === '/ai/recipes/search'
        ? Promise.resolve({ data: { success: true, mode: 'meaning', query: 'creamy mushroom rice', count: 0, items: [] } })
        : Promise.resolve({ data: { success: true, count: 0, results: [] } })
    );
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /search by meaning/i }));
    await user.type(screen.getByLabelText(/search recipes/i), 'creamy mushroom rice');
    expect(await screen.findByText(/no recipes match that description/i)).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: /closest alternatives/i })).toBeInTheDocument();
    expect(screen.getByText('Mushroom Risotto')).toBeInTheDocument();
    // Nothing was relaxed, so it is a partial match, not an alternative.
    expect(screen.getByRole('heading', { name: 'Partial matches' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Alternatives' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /search these words exactly/i })).toBeInTheDocument();
  });

  it('labels which filter a closest alternative relaxed', async () => {
    mockedGet.mockResolvedValue({
      data: {
        success: true, page: 1, limit: 12, total: 1, pages: 1,
        items: [
          makeRecipe('a', {
            title: 'Mushroom Rice Soup',
            cuisine: 'Thai',
            ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
          }),
        ],
      },
    });
    mockedPost.mockImplementation((url: string) =>
      url === '/ai/recipes/search'
        ? Promise.resolve({ data: { success: true, mode: 'meaning', query: 'mushroom rice', count: 0, items: [] } })
        : Promise.resolve({ data: { success: true, count: 0, results: [] } })
    );
    renderPage('/recipes?cuisine=Italian');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /search by meaning/i }));
    await user.type(screen.getByLabelText(/search recipes/i), 'mushroom rice');
    expect(await screen.findByRole('heading', { name: /closest alternatives/i })).toBeInTheDocument();
    expect(screen.getByText('Mushroom Rice Soup')).toBeInTheDocument();
    expect(
      screen.getByText(
        (_content, element) =>
          element?.tagName === 'P' &&
          /Relaxed:.*Not Italian cuisine/i.test(element.textContent ?? '')
      )
    ).toBeInTheDocument();
    expect(screen.getByText(/allergies and dietary rules still apply and are never relaxed/i)).toBeInTheDocument();
    // A filter was relaxed, so it sits under Alternatives.
    expect(screen.getByRole('heading', { name: 'Alternatives' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Partial matches' })).not.toBeInTheDocument();
  });

  it('lets the user choose which constraints may relax, and sends the choice', async () => {
    mockedGet.mockResolvedValue({
      data: { success: true, page: 1, limit: 12, total: 0, pages: 1, items: [] },
    });
    mockedPost.mockImplementation((url: string) =>
      url === '/ai/recipes/search'
        ? Promise.resolve({
            data: {
              success: true, mode: 'meaning', query: 'soup', count: 1,
              items: [makeRecipe('s', { title: 'Tomato Soup' })],
            },
          })
        : Promise.resolve({ data: { success: true, count: 0, results: [] } })
    );
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /search by meaning/i }));
    // Defaults: time and cuisine may relax, the named main ingredient may not.
    expect(screen.getByLabelText(/cooking time limit/i)).toBeChecked();
    expect(screen.getByLabelText(/^cuisine$/i)).toBeChecked();
    expect(screen.getByLabelText(/main ingredient i named/i)).not.toBeChecked();
    expect(
      screen.getByText(/allergies and dietary rules are safety rules — they are never relaxed/i)
    ).toBeInTheDocument();
    await user.click(screen.getByLabelText(/^cuisine$/i));
    await user.type(screen.getByLabelText(/search recipes/i), 'soup');
    expect(await screen.findByText('Tomato Soup')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Exact matches' })).toBeInTheDocument();
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith(
        '/ai/recipes/search',
        expect.objectContaining({ query: 'soup', relax: ['time'] }),
        expect.objectContaining({ params: { relax: 'time' } })
      )
    );
  });

  it('does not offer an alternative that relaxes a constraint the user kept', async () => {
    mockedGet.mockResolvedValue({
      data: {
        success: true, page: 1, limit: 12, total: 1, pages: 1,
        items: [
          makeRecipe('a', {
            title: 'Mushroom Rice Soup',
            cuisine: 'Thai',
            ingredients: [{ name: 'mushroom' }, { name: 'rice' }],
          }),
        ],
      },
    });
    mockedPost.mockImplementation((url: string) =>
      url === '/ai/recipes/search'
        ? Promise.resolve({ data: { success: true, mode: 'meaning', query: 'mushroom rice', count: 0, items: [] } })
        : Promise.resolve({ data: { success: true, count: 0, results: [] } })
    );
    // Cuisine filter picked, and only time may relax.
    renderPage('/recipes?cuisine=Italian&relax=time');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /search by meaning/i }));
    expect(screen.getByLabelText(/^cuisine$/i)).not.toBeChecked();
    await user.type(screen.getByLabelText(/search recipes/i), 'mushroom rice');
    expect(await screen.findByText(/no recipes match that description/i)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Mushroom Rice Soup')).not.toBeInTheDocument()
    );
    expect(screen.queryByRole('heading', { name: /closest alternatives/i })).not.toBeInTheDocument();
  });

  it('never shows a backend-relaxed result as an exact match', async () => {
    mockedGet.mockResolvedValue({
      data: { success: true, page: 1, limit: 12, total: 0, pages: 1, items: [] },
    });
    mockedPost.mockImplementation((url: string) =>
      url === '/ai/recipes/search'
        ? Promise.resolve({
            data: {
              success: true,
              mode: 'meaning',
              query: 'quick chicken dinner',
              count: 2,
              appliedRelax: ['time', 'cuisine'],
              ignoredRelax: [],
              items: [
                makeRecipe('exact', {
                  title: 'Quick Chicken Dinner',
                  relaxed: [],
                  kept: ['has chicken'],
                }),
                makeRecipe('slow', {
                  title: 'Slow Chicken Dinner',
                  relaxed: [
                    {
                      key: 'time',
                      label: 'Takes 35 minutes, over your 20-minute limit',
                      degree: 1.75,
                    },
                  ],
                  kept: ['has chicken'],
                }),
              ],
            },
          })
        : Promise.resolve({ data: { success: true, count: 0, results: [] } })
    );
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /search by meaning/i }));
    await user.type(screen.getByLabelText(/search recipes/i), 'quick chicken dinner');

    const exactHeading = await screen.findByRole('heading', { name: 'Exact matches' });
    const alternativesHeading = screen.getByRole('heading', { name: 'Alternatives' });
    const exactCard = screen.getByText('Quick Chicken Dinner');
    const slowCard = screen.getByText('Slow Chicken Dinner');
    // Exact card sits between the Exact heading and Alternatives;
    // the relaxed card sits after Alternatives, with its label.
    expect(
      exactHeading.compareDocumentPosition(exactCard) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      exactCard.compareDocumentPosition(alternativesHeading) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      alternativesHeading.compareDocumentPosition(slowCard) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      screen.getByText(
        (_content, element) =>
          element?.tagName === 'P' &&
          /Relaxed:.*over your 20-minute limit/i.test(element.textContent ?? '')
      )
    ).toBeInTheDocument();
    expect(screen.getByText(/these are not exact matches/i)).toBeInTheDocument();
  });

  it('shows no Exact matches heading when every result was relaxed', async () => {
    mockedGet.mockResolvedValue({
      data: { success: true, page: 1, limit: 12, total: 0, pages: 1, items: [] },
    });
    mockedPost.mockImplementation((url: string) =>
      url === '/ai/recipes/search'
        ? Promise.resolve({
            data: {
              success: true,
              mode: 'meaning',
              query: 'quick chicken dinner',
              count: 1,
              appliedRelax: ['time'],
              items: [
                makeRecipe('slow', {
                  title: 'Slow Chicken Dinner',
                  relaxed: [
                    { key: 'time', label: 'Takes 35 minutes, over your 20-minute limit' },
                  ],
                  kept: ['has chicken'],
                }),
              ],
            },
          })
        : Promise.resolve({ data: { success: true, count: 0, results: [] } })
    );
    renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /search by meaning/i }));
    await user.type(screen.getByLabelText(/search recipes/i), 'quick chicken dinner');
    expect(
      await screen.findByRole('heading', { name: 'Alternatives' })
    ).toBeInTheDocument();
    expect(screen.getByText('Slow Chicken Dinner')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Exact matches' })
    ).not.toBeInTheDocument();
  });
});
