import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SuggestedRecipes } from '@/components/recipes/SuggestedRecipes';
import { HomePage } from '@/pages/HomePage';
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

describe('SuggestedRecipes & HomePage suggestions flow', () => {
  beforeEach(() => {
    mockedPost.mockReset();
    useAuthStore.setState({
      user: {
        id: 'u1',
        name: 'Chef Test',
        email: 'chef@test.com',
        role: 'user',
        pantry: [
          { ingredient: 'garlic', addedAt: new Date().toISOString() },
          { ingredient: 'pasta', addedAt: new Date().toISOString() },
        ],
        dietaryPreferences: ['vegetarian'],
        allergies: [],
      },
    });
  });

  it('displays suggestions from recipes present in the system first with catalog badges', async () => {
    mockedPost.mockResolvedValueOnce({
      data: {
        success: true,
        count: 2,
        strategy: 'hybrid',
        results: [
          {
            _id: 'recipe-123',
            recipe_id: 'garlic-pasta',
            title: 'Garlic Butter Spaghetti',
            score: 0.95,
            matched_ingredients: ['garlic', 'pasta'],
            reason: 'Matches garlic & pasta from your pantry',
            prepTime: 10,
            cookTime: 15,
            servings: 2,
            cuisine: 'italian',
            difficulty: 'easy',
            signals: [
              { name: 'tfidf', score: 0.9 },
              { name: 'lsa', score: 0.92 },
            ],
          },
        ],
      },
    });

    renderWithClient(<SuggestedRecipes />);

    expect(await screen.findByText('Garlic Butter Spaghetti')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: /suggested for you/i })).toBeInTheDocument();
    expect(screen.getByText(/garlic, pasta/i)).toBeInTheDocument();
    expect(screen.getByText('95%')).toBeInTheDocument();
    expect(screen.getByText(/Not finding what you want\?/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create a recipe with ai/i })).toBeInTheDocument();
  });

  it('shows 3 suggestions by default and reveals the rest with Show all', async () => {
    const results = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((t, i) => ({
      recipe_id: `r${i}`,
      title: `Dish ${t}`,
      score: 0.9 - i * 0.01,
      matched_ingredients: [],
      reason: '',
    }));
    mockedPost.mockResolvedValueOnce({
      data: { success: true, count: 6, strategy: 'hybrid', results },
    });

    renderWithClient(<SuggestedRecipes />);
    const user = userEvent.setup();

    expect(await screen.findByText('Dish One')).toBeInTheDocument();
    expect(screen.getByText('Dish Three')).toBeInTheDocument();
    expect(screen.queryByText('Dish Four')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /show all 6 suggestions/i }));
    expect(screen.getByText('Dish Four')).toBeInTheDocument();
    expect(screen.getByText('Dish Six')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /show fewer/i }));
    expect(screen.queryByText('Dish Four')).not.toBeInTheDocument();
  });

  it('allows the user to switch to new AI ideas and explore dishes not in system', async () => {
    mockedPost.mockResolvedValueOnce({
      data: {
        success: true,
        count: 1,
        strategy: 'hybrid',
        results: [
          {
            recipe_id: 'garlic-pasta',
            title: 'Garlic Butter Spaghetti',
            score: 0.9,
            matched_ingredients: [],
            reason: '',
          },
        ],
      },
    });

    renderWithClient(<SuggestedRecipes />);
    const user = userEvent.setup();

    const aiTabBtn = await screen.findByRole('button', { name: /new ai ideas/i });
    await user.click(aiTabBtn);

    expect(await screen.findByText(/new recipe ideas/i)).toBeInTheDocument();
    expect(screen.getByText('Garlic Butter Tuscan Salmon')).toBeInTheDocument();
    expect(screen.getByText('15-Min Thai Basil Chicken')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/enter any custom craving/i)).toBeInTheDocument();
  });

  it('opens AddRecipeModal when user chooses to create a recipe with AI', async () => {
    mockedPost.mockResolvedValueOnce({
      data: {
        success: true,
        count: 1,
        strategy: 'hybrid',
        results: [
          {
            recipe_id: 'garlic-pasta',
            title: 'Garlic Butter Spaghetti',
            score: 0.9,
            matched_ingredients: [],
            reason: '',
          },
        ],
      },
    });

    renderWithClient(<SuggestedRecipes />);
    const user = userEvent.setup();

    const suggestAiBtn = await screen.findByRole('button', { name: /create a recipe with ai/i });
    await user.click(suggestAiBtn);

    expect(await screen.findByText(/suggest recipes not present in the system/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /generate with ai/i })).toBeInTheDocument();
  });

  it('shows real suggestions on HomePage when user is logged out', async () => {
    // Guests see popular recipes, not a sign-in wall.
    useAuthStore.setState({ user: null });
    mockedPost.mockResolvedValueOnce({
      data: {
        success: true,
        count: 1,
        strategy: 'starter',
        results: [
          {
            recipe_id: 'herb-garlic-bread',
            title: 'Herb Garlic Bread',
            score: null,
            matched_ingredients: [],
            reason: 'Popular recipe from your database',
          },
        ],
      },
    });

    renderWithClient(<HomePage />);

    expect(await screen.findByText('Herb Garlic Bread')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: /suggested for you/i })).toBeInTheDocument();
    expect(screen.queryByText(/sign in to view suggestions/i)).not.toBeInTheDocument();
    // No computed match for starters: no percentage badge.
    expect(screen.queryByText(/%$/)).not.toBeInTheDocument();
  });

  it('sends guests to sign in when they try to generate recipes with AI', async () => {
    useAuthStore.setState({ user: null });
    mockedPost.mockResolvedValueOnce({
      data: {
        success: true,
        count: 1,
        strategy: 'starter',
        results: [
          {
            recipe_id: 'herb-garlic-bread',
            title: 'Herb Garlic Bread',
            score: null,
            matched_ingredients: [],
            reason: 'Popular recipe from your database',
          },
        ],
      },
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter
          initialEntries={['/']}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <Routes>
            <Route path="/" element={<SuggestedRecipes />} />
            <Route path="/login" element={<div>Login page</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const user = userEvent.setup();

    const suggestAiBtn = await screen.findByRole('button', { name: /create a recipe with ai/i });
    await user.click(suggestAiBtn);

    expect(await screen.findByText('Login page')).toBeInTheDocument();
  });

  it('shows full suggestions on HomePage when user is logged in', async () => {
    useAuthStore.setState({
      user: {
        id: 'u1',
        name: 'Logged Chef',
        email: 'chef@authed.com',
        role: 'user',
        pantry: [{ ingredient: 'garlic', addedAt: new Date().toISOString() }],
        dietaryPreferences: [],
        allergies: [],
      },
    });

    mockedPost.mockResolvedValueOnce({
      data: {
        success: true,
        count: 1,
        strategy: 'hybrid',
        results: [
          {
            recipe_id: 'herb-garlic-bread',
            title: 'Herb Garlic Bread',
            score: 0.92,
            matched_ingredients: ['garlic'],
            reason: 'Delicious garlic bread',
          },
        ],
      },
    });

    renderWithClient(<HomePage />);

    expect(await screen.findByText('Herb Garlic Bread')).toBeInTheDocument();
    expect(screen.getByText(/Not finding what you want\?/i)).toBeInTheDocument();
  });
});
