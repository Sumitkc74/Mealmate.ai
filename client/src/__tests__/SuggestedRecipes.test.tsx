import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SuggestedRecipes } from '@/components/recipes/SuggestedRecipes';
import { HomePage } from '@/pages/HomePage';
import { useAuthStore } from '@/stores/authStore';
import { api } from '@/lib/api';
import { useGuestStore } from '@/stores/guestStore';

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
    localStorage.clear();
    useGuestStore.setState({ pantry: [], allergies: [], dietaryPreferences: [] });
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
            relevance_score: 0.95,
            availability_score: 0.5,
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
    expect(screen.getByText(/why this:/i)).toBeInTheDocument();
    expect(screen.getByText(/matches garlic & pasta from your pantry/i)).toBeInTheDocument();
    expect(screen.getByText('Match 95%')).toBeInTheDocument();
    expect(screen.getByText('In pantry 50%')).toBeInTheDocument();
    expect(screen.getByText(/Not finding what you want\?/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create a recipe with ai/i })).toBeInTheDocument();
  });

  it('excludes 0%-availability recipes from From your pantry', async () => {
    mockedPost.mockResolvedValueOnce({
      data: {
        success: true,
        count: 2,
        strategy: 'database',
        results: [
          {
            recipe_id: 'garlic-pasta',
            title: 'Garlic Pasta',
            score: 0.5,
            availability_score: 0.5,
            matched_ingredients: ['garlic'],
            reason: '',
          },
          {
            recipe_id: 'beef-stew',
            title: 'Beef Stew',
            score: 0,
            availability_score: 0,
            coverage: 0,
            matched_ingredients: [],
            reason: 'None of its ingredients are in your pantry yet',
          },
        ],
      },
    });
    renderWithClient(<SuggestedRecipes />);
    expect(await screen.findByText('Garlic Pasta')).toBeInTheDocument();
    expect(screen.queryByText('Beef Stew')).not.toBeInTheDocument();
    expect(screen.queryByText('In pantry 0%')).not.toBeInTheDocument();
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
    // Default user is vegetarian: salmon/chicken idea chips are hidden.
    expect(screen.queryByText('Garlic Butter Tuscan Salmon')).not.toBeInTheDocument();
    expect(screen.queryByText('15-Min Thai Basil Chicken')).not.toBeInTheDocument();
    expect(screen.getByText('Creamy Lemon Ricotta Pasta')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/type what you feel like eating/i)).toBeInTheDocument();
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

    expect(await screen.findByText(/create a new recipe with ai/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /generate with ai/i })).toBeInTheDocument();
  });

  it('guest with empty local pantry: shows AI ideas prompt, no starter cards', async () => {
    useAuthStore.setState({ user: null });
    renderWithClient(<HomePage />);

    expect(
      await screen.findByText('Your pantry is empty. Would you like to see AI ideas?')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /see ai ideas/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /add pantry items/i })).toHaveAttribute('href', '/pantry');
    expect(screen.getAllByRole('link', { name: /browse recipes/i }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/sample/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Herb Garlic Bread')).not.toBeInTheDocument();
    expect(screen.queryByText(/starter picks/i)).not.toBeInTheDocument();
  });

  it('sends guests to sign in when they look into AI ideas', async () => {
    useAuthStore.setState({ user: null });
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

    const btn = await screen.findByRole('button', { name: /see ai ideas/i });
    await user.click(btn);

    expect(await screen.findByText('Login page')).toBeInTheDocument();
  });

  it('signed-in empty pantry: AI ideas prompt, button opens AI ideas, no starter cards', async () => {
    useAuthStore.setState({
      user: {
        id: 'u1', name: 'Chef Test', email: 'chef@test.com', role: 'user',
        pantry: [], dietaryPreferences: [], allergies: [],
      },
    });
    mockedPost.mockResolvedValue({
      data: { success: true, count: 0, strategy: 'hybrid', results: [] },
    });
    renderWithClient(<SuggestedRecipes />);
    const user = userEvent.setup();

    expect(
      await screen.findByText('Your pantry is empty. Would you like to see AI ideas?')
    ).toBeInTheDocument();
    expect(screen.queryByText(/starter picks/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /from your pantry/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /see ai ideas/i }));
    expect(await screen.findByText(/new recipe ideas/i)).toBeInTheDocument();
  });

  it('guest sends local pantry to the recommender', async () => {
    useAuthStore.setState({ user: null });
    useGuestStore.setState({
      pantry: [{ ingredient: 'tomato' } as never],
      allergies: ['dairy'],
    });
    mockedPost.mockResolvedValueOnce({
      data: { success: true, count: 0, strategy: 'database', results: [] },
    });
    renderWithClient(<SuggestedRecipes />);
    expect(await screen.findByText(/no recipes match/i)).toBeInTheDocument();
    expect(mockedPost).toHaveBeenCalledWith(
      '/ai/recipes/recommend',
      expect.objectContaining({
        scope: 'database',
        ingredients: ['tomato'],
        allergies: ['dairy'],
      })
    );
  });

  it('guest with pantry is sent to sign in for New AI ideas', async () => {
    useAuthStore.setState({ user: null });
    useGuestStore.setState({ pantry: [{ ingredient: 'tomato' } as never] });
    mockedPost.mockResolvedValue({
      data: { success: true, count: 0, strategy: 'database', results: [] },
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
    await user.click(await screen.findByRole('button', { name: /new ai ideas/i }));
    expect(await screen.findByText('Login page')).toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalledWith(
      '/ai/recipes/recommend',
      expect.objectContaining({ scope: 'ai' })
    );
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

  it('applies saved dietary rules to suggestions and sends them to the server', async () => {
    // Default user is vegetarian.
    mockedPost.mockResolvedValueOnce({
      data: {
        success: true, count: 2, strategy: 'database',
        results: [
          { recipe_id: 'beef', title: 'Beef Stew', score: 0.9, availability_score: 0.5, matched_ingredients: ['garlic'], missing_ingredients: ['beef'], reason: '' },
          { recipe_id: 'pasta', title: 'Garlic Pasta', score: 0.8, availability_score: 0.5, matched_ingredients: ['garlic', 'pasta'], reason: '' },
        ],
      },
    });
    renderWithClient(<SuggestedRecipes />);
    expect(await screen.findByText('Garlic Pasta')).toBeInTheDocument();
    expect(screen.queryByText('Beef Stew')).not.toBeInTheDocument();
    expect(screen.getByText(/hide recipes that clash/i)).toBeInTheDocument();
    expect(mockedPost).toHaveBeenCalledWith(
      '/ai/recipes/recommend',
      expect.objectContaining({ dietary_preferences: ['vegetarian'] })
    );
  });
});
