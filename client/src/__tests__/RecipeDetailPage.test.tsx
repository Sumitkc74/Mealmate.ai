import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RecipeDetailPage } from '@/pages/RecipeDetailPage';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;
const mockedPatch = api.patch as unknown as ReturnType<typeof vi.fn>;
const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;

const mockRecipe = {
  id: 'r1',
  title: 'Garlic Butter Pasta',
  description: 'Classic rich garlic pasta.',
  prepTime: 10,
  cookTime: 15,
  servings: 2,
  difficulty: 'easy',
  cuisine: 'Italian',
  ingredients: [
    { name: 'Pasta', quantity: 200, unit: 'g' },
    { name: 'Garlic cloves', quantity: 4, unit: 'pcs' },
    { name: 'Butter', quantity: 50, unit: 'g' },
  ],
  instructions: [
    'Boil salted water and cook pasta for 10 minutes until al dente.',
    'Melt butter in a pan and sauté garlic for 3 mins.',
    'Toss pasta with garlic butter and serve.',
  ],
  nutrition: {
    calories: 450,
    protein: 12,
    carbs: 60,
    fat: 18,
  },
};

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/recipes/r1']}>
        <Routes>
          <Route path="/recipes/:id" element={<RecipeDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('RecipeDetailPage Enhancements', () => {
  beforeEach(() => {
    mockedGet.mockReset();
    mockedPatch.mockReset();
    mockedGet.mockResolvedValue({ data: { recipe: mockRecipe } });

    useAuthStore.setState({
      user: {
        id: 'u1',
        name: 'Chef Tester',
        email: 'tester@example.com',
        role: 'user',
        pantry: [
          { ingredient: 'garlic cloves', quantity: '10', unit: 'pcs' },
          { ingredient: 'butter', quantity: '200', unit: 'g' },
          { ingredient: 'soy sauce' },
        ],
        cookingHistory: [
          {
            recipeId: 'r1',
            recipeTitle: 'Garlic Butter Pasta',
            cookedAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
            servingsCooked: 2,
            rating: 5,
            notes: 'Turned out amazing with extra garlic!',
          },
        ],
        dietaryPreferences: [],
        allergies: [],
      },
    });
  });

  it('renders recipe details, servings, and scaled ingredients', async () => {
    renderPage();

    expect(await screen.findByText('Garlic Butter Pasta')).toBeInTheDocument();
    expect(screen.getAllByText(/2 servings/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('200 g')).toBeInTheDocument();
    expect(screen.getByText('4 pcs')).toBeInTheDocument();
  });

  it('displays user cooking history badge and chef notes', async () => {
    renderPage();

    await screen.findByText('Garlic Butter Pasta');

    // Header badge
    expect(screen.getByText(/Cooked 1x/i)).toBeInTheDocument();

    // History card and personal notes
    expect(screen.getByText(/You've cooked this 1 time!/i)).toBeInTheDocument();
    expect(screen.getByText(/Turned out amazing with extra garlic!/i)).toBeInTheDocument();
  });

  it('dynamically scales ingredients when adjusting the servings stepper', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Garlic Butter Pasta');

    // Default is 2 servings. Increase to 3 servings (ratio 1.5x)
    const plusBtn = screen.getByRole('button', { name: /increase servings/i });
    await user.click(plusBtn);

    // 200g * 1.5 = 300g, 4 * 1.5 = 6 pcs
    expect(screen.getByText('300 g')).toBeInTheDocument();
    expect(screen.getByText('6 pcs')).toBeInTheDocument();

    // Reset button should be visible
    const resetBtn = screen.getByText(/Reset \(2\)/i);
    await user.click(resetBtn);
    expect(screen.getByText('200 g')).toBeInTheDocument();
  });

  it('renders interactive in-instruction timer chips and starts timer widget', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Garlic Butter Pasta');

    // Check timer button generated from "cook pasta for 10 minutes"
    const timerBtn = screen.getByRole('button', { name: /Start 10 minutes timer/i });
    expect(timerBtn).toBeInTheDocument();

    await user.click(timerBtn);

    // Floating active timer widget should now appear
    expect(screen.getByText(/Step 1 \(10 minutes\)/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pause/i })).toBeInTheDocument();
  });

  it('opens Kitchen Mode modal when clicking Kitchen Mode button', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Garlic Butter Pasta');

    const kitchenBtn = screen.getByRole('button', { name: /Kitchen Mode/i });
    await user.click(kitchenBtn);

    // Check modal appears
    expect(screen.getByRole('dialog', { name: /Kitchen Cooking Mode/i })).toBeInTheDocument();
  });

  it('opens "Mark as cooked" modal and saves history and removes pantry items', async () => {
    const user = userEvent.setup();
    mockedPatch.mockResolvedValue({
      data: {
        user: {
          id: 'u1',
          name: 'Chef Tester',
          email: 'tester@example.com',
          role: 'user',
          pantry: [{ ingredient: 'soy sauce' }],
          cookingHistory: [],
          dietaryPreferences: [],
          allergies: [],
        },
      },
    });

    renderPage();

    await screen.findByText('Garlic Butter Pasta');

    const cookedBtn = screen.getByRole('button', { name: /mark as cooked/i });
    await user.click(cookedBtn);

    // Check modal opened
    const dialog = screen.getByRole('dialog', { name: /mark as cooked/i });
    expect(dialog).toBeInTheDocument();

    // Check detected matching pantry items inside modal
    expect(within(dialog).getByText(/garlic cloves/i)).toBeInTheDocument();
    expect(within(dialog).getByText('butter')).toBeInTheDocument();

    // Nothing is pre-checked: removal is opt-in, and the safe
    // "keep pantry" choice is the default focus.
    const boxes = within(dialog).getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);
    boxes.forEach((box) => expect(box).not.toBeChecked());
    expect(
      within(dialog).getByRole('button', { name: /keep pantry as is/i })
    ).toHaveFocus();
    expect(
      within(dialog).getByRole('button', { name: /remove ticked items & save/i })
    ).toBeDisabled();

    // Enter personal notes
    const notesInput = within(dialog).getByPlaceholderText(/Added extra garlic/i);
    await user.type(notesInput, 'Added extra parmesan on top');

    // Explicitly tick both items to remove them.
    for (const box of boxes) await user.click(box);
    const deductBtn = within(dialog).getByRole('button', { name: /remove 2 ticked items & save/i });
    await user.click(deductBtn);

    expect(mockedPatch).toHaveBeenCalledWith(
      '/auth/me',
      expect.objectContaining({
        // Quantity-aware: only the recipe amounts come off
        // (garlic 10-4 pcs, butter 200-50 g); soy sauce untouched.
        pantry: [
          { ingredient: 'garlic cloves', quantity: '6', unit: 'pcs' },
          { ingredient: 'butter', quantity: '150', unit: 'g' },
          { ingredient: 'soy sauce' },
        ],
        cookingHistory: expect.arrayContaining([
          expect.objectContaining({
            recipeId: 'r1',
            recipeTitle: 'Garlic Butter Pasta',
            notes: 'Added extra parmesan on top',
          }),
        ]),
      })
    );
  });

  it('"Keep pantry as is" saves history without removing pantry items', async () => {
    const user = userEvent.setup();
    mockedPatch.mockResolvedValue({
      data: {
        user: {
          id: 'u1',
          name: 'Chef Tester',
          email: 'tester@example.com',
          role: 'user',
          pantry: [],
          cookingHistory: [],
          dietaryPreferences: [],
          allergies: [],
        },
      },
    });

    renderPage();
    await screen.findByText('Garlic Butter Pasta');
    await user.click(screen.getByRole('button', { name: /mark as cooked/i }));
    const dialog = screen.getByRole('dialog', { name: /mark as cooked/i });

    // Even with an item ticked, the keep choice removes nothing.
    await user.click(within(dialog).getAllByRole('checkbox')[0]!);
    await user.click(
      within(dialog).getByRole('button', { name: /keep pantry as is/i })
    );

    expect(mockedPatch).toHaveBeenCalledWith(
      '/auth/me',
      expect.objectContaining({
        pantry: [
          { ingredient: 'garlic cloves', quantity: '10', unit: 'pcs' },
          { ingredient: 'butter', quantity: '200', unit: 'g' },
          { ingredient: 'soy sauce' },
        ],
        cookingHistory: expect.arrayContaining([
          expect.objectContaining({ recipeId: 'r1' }),
        ]),
      })
    );
  });

  it('cancel and Escape close the popup without saving', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Garlic Butter Pasta');

    await user.click(screen.getByRole('button', { name: /mark as cooked/i }));
    let dialog = screen.getByRole('dialog', { name: /mark as cooked/i });
    await user.click(within(dialog).getByRole('button', { name: /^cancel$/i }));
    expect(screen.queryByRole('dialog', { name: /mark as cooked/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /mark as cooked/i }));
    dialog = screen.getByRole('dialog', { name: /mark as cooked/i });
    expect(dialog).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: /mark as cooked/i })).not.toBeInTheDocument();

    expect(mockedPatch).not.toHaveBeenCalled();
  });

  it('adds selected ingredients to pantry, skipping ones already there', async () => {
    const user = userEvent.setup();
    mockedPatch.mockResolvedValue({
      data: {
        user: {
          id: 'u1',
          name: 'Chef Tester',
          email: 'tester@example.com',
          role: 'user',
          pantry: [],
          cookingHistory: [],
          dietaryPreferences: [],
          allergies: [],
        },
      },
    });

    renderPage();
    await screen.findByText('Garlic Butter Pasta');

    await user.click(screen.getByRole('button', { name: /add ingredients to pantry/i }));
    const dialog = screen.getByRole('dialog', { name: /add ingredients to pantry/i });

    // Garlic cloves + butter are already in the pantry: marked + disabled.
    expect(within(dialog).getAllByText(/already in pantry/i)).toHaveLength(2);
    const pastaBox = within(dialog).getByRole('checkbox', { name: /pasta/i });
    expect(pastaBox).toBeChecked();

    await user.click(within(dialog).getByRole('button', { name: /add 1 to pantry/i }));

    await waitFor(() => expect(mockedPatch).toHaveBeenCalled());
    const body = mockedPatch.mock.calls[0]![1];
    expect(body.pantry).toHaveLength(4);
    expect(body.pantry[3]).toEqual(
      expect.objectContaining({ ingredient: 'Pasta', quantity: '200', unit: 'g', category: 'pantry' })
    );
    expect(await within(dialog).findByText(/added 1 item to your pantry/i)).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: /view pantry/i })).toHaveAttribute('href', '/pantry');
  });

  it('guest adds ingredients to the local pantry', async () => {
    const user = userEvent.setup();
    useAuthStore.setState({ user: null });
    useGuestStore.setState({ pantry: [{ ingredient: 'butter', quantity: '1', unit: 'block' }] });

    renderPage();
    await screen.findByText('Garlic Butter Pasta');

    await user.click(screen.getByRole('button', { name: /add ingredients to pantry/i }));
    const dialog = screen.getByRole('dialog', { name: /add ingredients to pantry/i });
    expect(within(dialog).getAllByText(/already in pantry/i)).toHaveLength(1);

    await user.click(within(dialog).getByRole('button', { name: /add 2 to pantry/i }));

    expect(await within(dialog).findByText(/added 2 items to your pantry/i)).toBeInTheDocument();
    const names = useGuestStore.getState().pantry.map((i) => i.ingredient);
    expect(names).toEqual(['butter', 'Pasta', 'Garlic cloves']);
    expect(mockedPatch).not.toHaveBeenCalled();
  });
});

describe('RecipeDetailPage edit/delete permissions', () => {
  beforeEach(() => {
    mockedGet.mockReset();
    mockedGet.mockResolvedValue({
      data: { recipe: { ...mockRecipe, createdBy: 'u1' } },
    });
    useAuthStore.setState({
      user: {
        id: 'u1',
        name: 'Chef Tester',
        email: 'tester@example.com',
        role: 'user',
        pantry: [],
        cookingHistory: [],
        dietaryPreferences: [],
        allergies: [],
      },
    });
  });

  it('shows a back arrow to all recipes', async () => {
    renderPage();
    const back = await screen.findByRole('link', { name: /← all recipes/i });
    expect(back).toHaveAttribute('href', '/recipes');
  });

  it('offers a regular user (even the owner) Suggest an edit, not Edit/Delete', async () => {
    renderPage();
    expect(
      await screen.findByRole('button', { name: /suggest an edit/i })
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^edit$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^delete$/i })).not.toBeInTheDocument();
  });

  it('offers the admin direct Edit and Delete', async () => {
    useAuthStore.setState({
      user: {
        id: 'admin1',
        name: 'Admin',
        email: 'admin@example.com',
        role: 'admin',
        pantry: [],
        cookingHistory: [],
        dietaryPreferences: [],
        allergies: [],
      },
    });
    renderPage();
    expect(await screen.findByRole('button', { name: /^edit$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^delete now$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^archive$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /schedule deletion/i })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /suggest an edit/i })
    ).not.toBeInTheDocument();
  });
});

describe('RecipeDetailPage guest browsing', () => {
  function renderPageAsGuest() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useAuthStore.setState({ user: null });
    return render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/recipes/r1']}>
          <Routes>
            <Route path="/recipes/:id" element={<RecipeDetailPage />} />
            <Route path="/login" element={<div>Login page</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
  }

  beforeEach(() => {
    mockedGet.mockReset();
    mockedPatch.mockReset();
    mockedGet.mockImplementation((url: string) => {
      if (typeof url === 'string' && url.includes('/ai/knowledge/substitutes')) {
        return Promise.resolve({
          data: {
            success: true,
            ingredient: 'Butter',
            substitutions: [
              {
                target: 'Butter',
                substitute: 'Olive oil',
                ratio: '1:1',
                context: 'savory',
                notes: 'Works in most savory dishes.',
              },
            ],
          },
        });
      }
      return Promise.resolve({ data: { recipe: mockRecipe } });
    });
  });

  it('opens the swaps modal for guests instead of sending them to sign in', async () => {
    renderPageAsGuest();
    const user = userEvent.setup();
    const swapButtons = await screen.findAllByRole('button', { name: /swap\?/i });
    await user.click(swapButtons[0]!);

    expect(await screen.findByRole('heading', { name: /culinary substitutions/i })).toBeInTheDocument();
    expect(await screen.findByText('Olive oil')).toBeInTheDocument();
    expect(screen.queryByText('Login page')).not.toBeInTheDocument();
  });

  it('opens the swaps modal from the Ingredient Swaps button for guests', async () => {
    renderPageAsGuest();
    const user = userEvent.setup();
    const swapsButton = await screen.findByRole('button', { name: /ingredient swaps/i });
    await user.click(swapsButton);

    expect(await screen.findByRole('heading', { name: /culinary substitutions/i })).toBeInTheDocument();
    expect(screen.queryByText('Login page')).not.toBeInTheDocument();
  });
});


describe('RecipeDetailPage image attribution', () => {
  it('shows Wikimedia attribution for a recorded Wikimedia source', async () => {
    mockedGet.mockReset();
    mockedGet.mockResolvedValue({
      data: {
        recipe: {
          ...mockRecipe,
          imageUrl: '/static/recipe-images/abc.jpg',
          imageSource: 'wikimedia',
        },
      },
    });
    renderPage();
    expect(await screen.findByText(/Wikimedia Commons/)).toBeInTheDocument();
  });

  it('shows no attribution for a user-provided image', async () => {
    mockedGet.mockReset();
    mockedGet.mockResolvedValue({
      data: {
        recipe: {
          ...mockRecipe,
          imageUrl: 'https://example.com/dish.jpg',
          imageSource: 'user',
        },
      },
    });
    renderPage();
    await screen.findByRole('img', { name: 'Garlic Butter Pasta' });
    expect(screen.queryByText(/Wikimedia|Pollinations|cached by MealMate/)).not.toBeInTheDocument();
  });

});

describe('RecipeDetailPage pantry, allergens and checklist', () => {
  it('hides a tag that repeats the cuisine and shows detected allergens', async () => {
    mockedGet.mockReset();
    mockedGet.mockResolvedValue({
      data: { recipe: { ...mockRecipe, tags: ['Italian', 'quick'] } },
    });
    renderPage();
    expect(await screen.findByText('#quick')).toBeInTheDocument();
    expect(screen.queryByText('#Italian')).not.toBeInTheDocument();
    // Butter -> dairy, pasta -> wheat/gluten, garlic -> alliums.
    expect(screen.getByText(/contains:/i)).toBeInTheDocument();
    expect(screen.getByText(/dairy, wheat \/ gluten, alliums/i)).toBeInTheDocument();
  });

  it('offers add to meal plan and an ingredient checklist', async () => {
    renderPage();
    const user = userEvent.setup();
    expect(
      await screen.findByRole('button', {
        name: /add garlic butter pasta to meal plan/i,
      })
    ).toBeInTheDocument();
    const tick = screen.getByRole('checkbox', { name: /mark pasta as ready/i });
    expect(tick).not.toBeChecked();
    await user.click(tick);
    expect(tick).toBeChecked();
  });

  it('adds missing ingredients to the newest grocery list', async () => {
    // Signed-in pantry has garlic + butter; pasta is missing.
    useAuthStore.setState({
      user: {
        id: 'u1',
        name: 'Chef Tester',
        email: 'tester@example.com',
        role: 'user',
        pantry: [
          { ingredient: 'garlic cloves', quantity: '10', unit: 'pcs' },
          { ingredient: 'butter', quantity: '200', unit: 'g' },
        ],
        cookingHistory: [],
        dietaryPreferences: [],
        allergies: [],
      },
    });
    mockedGet.mockReset();
    mockedGet.mockImplementation((url: string) =>
      url === '/grocery'
        ? Promise.resolve({
            data: {
              items: [
                {
                  id: 'g1',
                  user: 'u1',
                  mealPlan: 'p1',
                  items: [],
                  createdAt: '2026-12-20T00:00:00.000Z',
                },
              ],
            },
          })
        : Promise.resolve({ data: { recipe: mockRecipe } })
    );
    mockedPost.mockReset();
    mockedPost.mockResolvedValue({
      data: { list: { id: 'g1', user: 'u1', mealPlan: 'p1', items: [] } },
    });
    renderPage();
    const user = userEvent.setup();
    const button = await screen.findByRole('button', {
      name: /add missing to grocery list \(1\)/i,
    });
    expect(screen.getByText(/missing: pasta/i)).toBeInTheDocument();
    await user.click(button);
    expect(
      await screen.findByText(/added 1 missing ingredient to your grocery list/i)
    ).toBeInTheDocument();
    expect(mockedPost).toHaveBeenCalledWith('/grocery/g1/items', {
      ingredient: 'Pasta',
      quantity: 200,
      unit: 'g',
    });
  });
});

describe('RecipeDetailPage units, print and notes', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedGet.mockReset();
    mockedGet.mockResolvedValue({ data: { recipe: mockRecipe } });
    useAuthStore.setState({
      user: {
        id: 'u1',
        name: 'Chef Tester',
        email: 'tester@example.com',
        role: 'user',
        pantry: [],
        cookingHistory: [],
        dietaryPreferences: [],
        allergies: [],
      },
    });
  });

  it('toggles ingredient units between metric and imperial and remembers it', async () => {
    renderPage();
    const user = userEvent.setup();
    expect(await screen.findByText('200 g')).toBeInTheDocument();
    expect(screen.getByText('50 g')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^imperial$/i }));
    expect(screen.getByText('7.1 oz')).toBeInTheDocument();
    expect(screen.getByText('1 3/4 oz')).toBeInTheDocument();
    // Counts stay as written.
    expect(screen.getByText('4 pcs')).toBeInTheDocument();
    expect(localStorage.getItem('mealmate.unitSystem')).toBe('imperial');

    await user.click(screen.getByRole('button', { name: /^metric$/i }));
    expect(screen.getByText('200 g')).toBeInTheDocument();
  });

  it('prints from the Print button', async () => {
    const printSpy = vi.fn();
    window.print = printSpy;
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^print$/i }));
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it('saves a personal note per recipe in this browser', async () => {
    const { unmount } = renderPage();
    const user = userEvent.setup();
    const box = await screen.findByLabelText(/your notes for this recipe/i);
    await user.type(box, 'Extra garlic next time');
    expect(JSON.parse(localStorage.getItem('mealmate.recipeNotes') ?? '{}')).toEqual({
      r1: 'Extra garlic next time',
    });
    unmount();

    renderPage();
    expect(await screen.findByLabelText(/your notes for this recipe/i)).toHaveValue(
      'Extra garlic next time'
    );
  });
});
