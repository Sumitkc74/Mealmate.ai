import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GroceryDetailPage } from '../pages/GroceryDetailPage';
import {
  duplicateIngredientNames,
  groceryAmountLabel,
  groceryDisplayName,
  groupGroceryItemsByRecipe,
} from '@/lib/groceryGrouping';
import { useAuthStore } from '@/stores/authStore';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return { ...actual, api: { get: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() } };
});

const get = api.get as unknown as ReturnType<typeof vi.fn>;
const patch = api.patch as unknown as ReturnType<typeof vi.fn>;
const post = api.post as unknown as ReturnType<typeof vi.fn>;

function renderAt(id: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter
        initialEntries={[`/grocery/${id}`]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <Routes>
          <Route path="/grocery/:id" element={<GroceryDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('GroceryDetailPage', () => {
  beforeEach(() => {
    localStorage.clear();
    get.mockReset();
    patch.mockReset();
    post.mockReset();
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

  const sampleList = {
    id: 'g1',
    user: 'u1',
    mealPlan: 'p1',
    items: [
      { _id: 'i1', ingredient: 'tomato', category: 'produce', checked: false, quantity: 4 },
      { _id: 'i2', ingredient: 'chicken', category: 'meat', checked: false, quantity: 300, unit: 'g' },
      { _id: 'i3', ingredient: 'milk', category: 'dairy', checked: true, quantity: 1, unit: 'l' },
    ],
  };

  it('shows Sort and Group by without expanding anything, grouped by recipe by default', async () => {
    // A choice saved under the old key (store-section era) must not
    // override the new Recipe default.
    localStorage.setItem('mealmate_grocery_group_mode', 'category');
    get.mockResolvedValueOnce({ data: { list: sampleList } });

    renderAt('g1');
    expect(await screen.findByText('tomato')).toBeInTheDocument();
    // No disclosure to open first.
    expect(screen.queryByText(/display options/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^sort$/i)).toBeVisible();
    const groupSelect = screen.getByLabelText(/group by/i);
    expect(groupSelect).toBeVisible();
    expect(groupSelect).toHaveValue('recipe');
    // Items have no recipe sources, so they sit under "Added by you".
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['Added by you']);
    expect(screen.getByText(/2 items left to buy/i)).toBeInTheDocument();
    expect(screen.getByText(/33%/i)).toBeInTheDocument();
  });

  it('toggles a checkbox and patches the API', async () => {
    get.mockResolvedValue({ data: { list: sampleList } });
    patch.mockResolvedValue({
      data: {
        list: {
          ...sampleList,
          items: sampleList.items.map((i) =>
            i._id === 'i1' ? { ...i, checked: true } : i
          ),
        },
      },
    });

    renderAt('g1');
    const tomato = await screen.findByText('tomato');
    const checkbox = tomato.closest('label')?.querySelector('input[type="checkbox"]');
    expect(checkbox).toBeTruthy();
    await userEvent.setup().click(checkbox!);

    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith(
        '/grocery/g1/items',
        expect.objectContaining({ itemId: 'i1', checked: true })
      );
    });
  });

  it('allows sorting items alphabetically and ungroups categories', async () => {
    get.mockResolvedValueOnce({ data: { list: sampleList } });
    const user = userEvent.setup();

    renderAt('g1');
    expect(await screen.findByText('tomato')).toBeInTheDocument();

    const sortSelect = screen.getByLabelText(/^sort$/i);
    await user.selectOptions(sortSelect, 'name-asc');
    expect(sortSelect).toHaveValue('name-asc');

    const groupSelect = screen.getByLabelText(/group by/i);
    await user.selectOptions(groupSelect, 'none');

    expect(screen.getByText(/All Items \(3\)/i)).toBeInTheDocument();

    const labels = screen.getAllByText(/chicken|milk|tomato/i);
    expect(labels[0]).toHaveTextContent(/chicken/i);
    expect(labels[1]).toHaveTextContent(/milk/i);
    expect(labels[2]).toHaveTextContent(/tomato/i);
  });

  it('groups items by recipe, with manual items under "Added by you" last', async () => {
    const sourcedList = {
      ...sampleList,
      items: [
        { _id: 'i1', ingredient: 'tomato', category: 'produce', checked: false, quantity: 4, sources: [{ recipe: 'r1', title: 'Pasta Night' }] },
        { _id: 'i2', ingredient: 'chicken', category: 'meat', checked: false, quantity: 300, unit: 'g', sources: [{ recipe: 'r2', title: 'Chicken Curry' }, { recipe: 'r1', title: 'Pasta Night' }] },
        { _id: 'i3', ingredient: 'milk', category: 'dairy', checked: true, quantity: 1, unit: 'l' },
        { _id: 'i4', ingredient: 'basil', category: 'produce', checked: false, sources: [{ recipe: 'r1', title: 'Pasta Night' }] },
      ],
    };
    get.mockResolvedValueOnce({ data: { list: sourcedList } });
    const user = userEvent.setup();

    renderAt('g1');
    expect(await screen.findByText('tomato')).toBeInTheDocument();

    // Recipe grouping is the default — no selection needed.
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['Chicken Curry', 'Pasta Night', 'Added by you']);

    // An explicit change still persists for the next visit (versioned key).
    await user.selectOptions(screen.getByLabelText(/group by/i), 'category');
    expect(localStorage.getItem('mealmate_grocery_group_mode_v2')).toBe('category');
    const categoryHeadings = screen
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.textContent?.trim());
    expect(categoryHeadings).toEqual(['Produce', 'Meat', 'Dairy']);
  });

  it('groupGroceryItemsByRecipe handles guest items without sources', () => {
    const groups = groupGroceryItemsByRecipe([
      { _id: 'a', ingredient: 'rice', category: 'pantry', checked: false },
      { _id: 'b', ingredient: 'egg', category: 'dairy', checked: false, sources: [] },
    ] as never);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.title).toBe('Added by you');
    expect(groups[0]!.items).toHaveLength(2);
  });

  it('groceryAmountLabel shows every unit total for merged items', () => {
    expect(
      groceryAmountLabel({
        _id: 'g',
        ingredient: 'garlic',
        category: 'produce',
        checked: false,
        quantity: 5,
        unit: 'ml',
        sources: [
          { title: 'Thukpa', quantity: 4, unit: 'cloves' },
          { title: 'Sauce', quantity: 5, unit: 'ml' },
        ],
      })
    ).toBe('5 ml + 4 cloves');
    expect(
      groceryAmountLabel({
        _id: 'c',
        ingredient: 'chicken',
        category: 'meat',
        checked: false,
        quantity: 300,
        unit: 'g',
        sources: [{ title: 'Curry', quantity: 300, unit: 'g' }],
      })
    ).toBe('300 g');
  });

  it('shows the recipe in brackets when an ingredient repeats across recipes', () => {
    const items = [
      { _id: '1', ingredient: 'chicken', category: 'meat' as const, checked: false, sources: [{ title: 'Thukpa' }] },
      { _id: '2', ingredient: 'chicken', category: 'meat' as const, checked: false, sources: [{ title: 'Momo' }] },
      { _id: '3', ingredient: 'rice', category: 'pantry' as const, checked: false, sources: [{ title: 'Thukpa' }] },
      { _id: '4', ingredient: 'coffee', category: 'beverages' as const, checked: false },
    ];
    const duplicates = duplicateIngredientNames(items);
    expect(items.map((i) => groceryDisplayName(i, duplicates))).toEqual([
      'chicken (Thukpa)',
      'chicken (Momo)',
      'rice',
      'coffee',
    ]);
  });

  it('duplicate manual add prompts with current portions; add another portion scales', async () => {
    const list = {
      ...sampleList,
      items: [
        {
          _id: 'i1',
          ingredient: 'chicken',
          category: 'meat',
          checked: false,
          quantity: 600,
          unit: 'g',
          portions: 2,
          portionAmounts: [{ quantity: 300, unit: 'g' }],
          sources: [{ recipe: 'r1', title: 'Thukpa', quantity: 600, unit: 'g' }],
        },
        {
          _id: 'i2',
          ingredient: 'chicken',
          category: 'meat',
          checked: false,
          quantity: 500,
          unit: 'g',
          portions: 1,
          portionAmounts: [{ quantity: 500, unit: 'g' }],
          sources: [{ recipe: 'r2', title: 'Momo', quantity: 500, unit: 'g' }],
        },
      ],
    };
    get.mockResolvedValue({ data: { list } });
    patch.mockResolvedValue({ data: { list } });
    const user = userEvent.setup();
    renderAt('g1');
    expect(await screen.findByText(/chicken \(Thukpa\)/i)).toBeInTheDocument();
    expect(screen.getByText(/×2 portions/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/new grocery item name/i), 'Chicken');
    await user.click(screen.getByRole('button', { name: /add item/i }));

    expect(
      await screen.findByText(/already in your grocery list\. add another portion\?/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/currently 2 portions/i)).toBeInTheDocument();
    expect(screen.getByText(/currently 1 portion/i)).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();

    const addButtons = screen.getAllByRole('button', { name: /add another portion/i });
    await user.click(addButtons[0]!);
    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith(
        '/grocery/g1/items',
        expect.objectContaining({ itemId: 'i1', portions: 3, quantity: 900 })
      );
    });
  });

  it('keep one portion resets portions to 1', async () => {
    const list = {
      ...sampleList,
      items: [
        {
          _id: 'i1',
          ingredient: 'coffee',
          category: 'beverages',
          checked: false,
          quantity: 600,
          unit: 'g',
          portions: 3,
          portionAmounts: [{ quantity: 200, unit: 'g' }],
        },
      ],
    };
    get.mockResolvedValue({ data: { list } });
    patch.mockResolvedValue({ data: { list } });
    const user = userEvent.setup();
    renderAt('g1');
    expect(await screen.findByText('coffee')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/new grocery item name/i), 'coffee');
    await user.click(screen.getByRole('button', { name: /add item/i }));
    expect(await screen.findByText(/currently 3 portions/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /keep one portion/i }));
    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith(
        '/grocery/g1/items',
        expect.objectContaining({ itemId: 'i1', portions: 1, quantity: 200 })
      );
    });
  });

  it('quantity toggle switches between total and 1-portion amounts', async () => {
    const list = {
      ...sampleList,
      items: [
        {
          _id: 'i1',
          ingredient: 'chicken',
          category: 'meat',
          checked: false,
          quantity: 600,
          unit: 'g',
          portions: 2,
          portionAmounts: [{ quantity: 300, unit: 'g' }],
          sources: [{ recipe: 'r1', title: 'Thukpa', quantity: 600, unit: 'g' }],
        },
        {
          _id: 'i2',
          ingredient: 'rice',
          category: 'pantry',
          checked: false,
          quantity: 200,
          unit: 'g',
          portions: 1,
          portionAmounts: [{ quantity: 200, unit: 'g' }],
          sources: [{ recipe: 'r1', title: 'Thukpa', quantity: 200, unit: 'g' }],
        },
      ],
    };
    get.mockResolvedValue({ data: { list } });
    const user = userEvent.setup();
    renderAt('g1');
    expect(await screen.findByText('600 g')).toBeInTheDocument();
    expect(screen.getByText(/×2 portions/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^1 portion$/i }));
    expect(await screen.findByText('300 g')).toBeInTheDocument();
    expect(screen.queryByText('600 g')).not.toBeInTheDocument();
    // 1-portion items unchanged; portions count still visible.
    expect(screen.getByText('200 g')).toBeInTheDocument();
    expect(screen.getByText(/×2 portions/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /total \(all portions\)/i }));
    expect(await screen.findByText('600 g')).toBeInTheDocument();
  });

  it('groceryAmountLabel scales multi-unit amounts by portion view', () => {
    const garlic = {
      _id: 'g',
      ingredient: 'garlic',
      category: 'produce' as const,
      checked: false,
      quantity: 10,
      unit: 'ml',
      portions: 2,
      portionAmounts: [
        { quantity: 4, unit: 'cloves' },
        { quantity: 5, unit: 'ml' },
      ],
    };
    expect(groceryAmountLabel(garlic, 'total')).toBe('10 ml + 8 cloves');
    expect(groceryAmountLabel(garlic, 'one')).toBe('5 ml + 4 cloves');
  });

  it('select all / deselect all call the bulk endpoint and reflect state', async () => {
    get.mockResolvedValue({ data: { list: sampleList } });
    patch.mockImplementation((_url: string, body: { checked: boolean }) =>
      Promise.resolve({
        data: {
          list: {
            ...sampleList,
            items: sampleList.items.map((i) => ({ ...i, checked: body.checked })),
          },
        },
      })
    );
    const user = userEvent.setup();

    renderAt('g1');
    const selectAll = await screen.findByRole('button', { name: /^select all$/i });
    const deselectAll = screen.getByRole('button', { name: /^deselect all$/i });
    // 1 of 3 checked: both actions available.
    expect(selectAll).toBeEnabled();
    expect(deselectAll).toBeEnabled();

    await user.click(selectAll);
    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith('/grocery/g1/items/bulk', { checked: true });
    });

    await user.click(deselectAll);
    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith('/grocery/g1/items/bulk', { checked: false });
    });
  });

  it('disables select all when everything is checked and deselect all when nothing is', async () => {
    get.mockResolvedValueOnce({
      data: {
        list: {
          ...sampleList,
          items: sampleList.items.map((i) => ({ ...i, checked: true })),
        },
      },
    });
    renderAt('g1');
    expect(await screen.findByRole('button', { name: /^select all$/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^deselect all$/i })).toBeEnabled();
  });

  it('filters grocery items by search query', async () => {
    get.mockResolvedValueOnce({ data: { list: sampleList } });
    const user = userEvent.setup();

    renderAt('g1');
    expect(await screen.findByText('tomato')).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText(/search this list/i);
    await user.type(searchInput, 'tom');

    expect(screen.getByText('tomato')).toBeInTheDocument();
    expect(screen.queryByText('chicken')).not.toBeInTheDocument();
    expect(screen.queryByText('milk')).not.toBeInTheDocument();
  });
});
