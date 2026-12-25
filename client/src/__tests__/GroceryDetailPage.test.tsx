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
    ).toBe('1 tsp + 4 cloves');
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
      await screen.findByText(/already in your grocery list\./i)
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

  it('keep planned portions leaves the line untouched (no reset)', async () => {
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
          plannedPortions: 3,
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
    await user.click(screen.getByRole('button', { name: /keep planned portions/i }));
    expect(screen.queryByText(/currently 3 portions/i)).not.toBeInTheDocument();
    expect(patch).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('duplicate add honours the entered quantity as its own item', async () => {
    const list = {
      ...sampleList,
      items: [
        {
          _id: 'i1',
          ingredient: 'coffee',
          category: 'beverages',
          checked: true,
          quantity: 600,
          unit: 'g',
          portions: 3,
          plannedPortions: 3,
          portionAmounts: [{ quantity: 200, unit: 'g' }],
        },
      ],
    };
    get.mockResolvedValue({ data: { list } });
    post.mockResolvedValue({ data: { list } });
    const user = userEvent.setup();
    renderAt('g1');
    expect(await screen.findByText('coffee')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/new grocery item name/i), 'coffee');
    await user.type(screen.getByLabelText(/new grocery item quantity/i), '350');
    await user.type(screen.getByLabelText(/new grocery item unit/i), 'g');
    await user.click(screen.getByRole('button', { name: /add item/i }));
    await user.click(
      await screen.findByRole('button', { name: /add 350 g as its own item/i })
    );
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith(
        '/grocery/g1/items',
        expect.objectContaining({ ingredient: 'coffee', quantity: 350, unit: 'g' })
      );
    });
  });

  it('adding a portion to a checked line unchecks it', async () => {
    const list = {
      ...sampleList,
      items: [
        {
          _id: 'i1',
          ingredient: 'chicken',
          category: 'meat',
          checked: true,
          quantity: 600,
          unit: 'g',
          portions: 2,
          plannedPortions: 2,
          portionAmounts: [{ quantity: 300, unit: 'g' }],
          sources: [{ recipe: 'r1', title: 'Thukpa', quantity: 600, unit: 'g' }],
        },
      ],
    };
    get.mockResolvedValue({ data: { list } });
    patch.mockResolvedValue({ data: { list } });
    const user = userEvent.setup();
    renderAt('g1');
    expect(await screen.findByText('chicken')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/new grocery item name/i), 'chicken');
    await user.click(screen.getByRole('button', { name: /add item/i }));
    await user.click(await screen.findByRole('button', { name: /add another portion/i }));
    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith(
        '/grocery/g1/items',
        expect.objectContaining({ itemId: 'i1', portions: 3, quantity: 900, checked: false })
      );
    });
  });

  it('in-pantry lines are excluded from left-to-buy and badged by status', async () => {
    useAuthStore.setState({
      user: {
        id: 'u1',
        name: 'Test',
        email: 't@x.com',
        role: 'user',
        pantry: [
          { ingredient: 'milk', quantity: '2', unit: 'l' },
          { ingredient: 'egg', quantity: '2', unit: 'pcs' },
        ],
        dietaryPreferences: [],
        allergies: [],
      },
    });
    const list = {
      ...sampleList,
      items: [
        { _id: 'i1', ingredient: 'tomato', category: 'produce', checked: false, quantity: 4 },
        { _id: 'i2', ingredient: 'milk', category: 'dairy', checked: false, quantity: 1, unit: 'l' },
        { _id: 'i3', ingredient: 'egg', category: 'dairy', checked: false, quantity: 6, unit: 'pcs' },
      ],
    };
    get.mockResolvedValue({ data: { list } });
    renderAt('g1');
    expect(await screen.findByText('tomato')).toBeInTheDocument();
    // Milk is covered (excluded); tomato + not-enough egg remain.
    expect(screen.getByText(/2 items left to buy/i)).toBeInTheDocument();
    expect(screen.getByText('In pantry')).toBeInTheDocument();
    expect(screen.getAllByText('Pantry: not enough').length).toBeGreaterThan(0);
  });

  it('Still to buy view hides In pantry and checked items', async () => {
    useAuthStore.setState({
      user: {
        id: 'u1', name: 'Test', email: 't@x.com', role: 'user',
        pantry: [{ ingredient: 'milk', quantity: '2', unit: 'l' }],
        dietaryPreferences: [], allergies: [],
      },
    });
    const list = {
      ...sampleList,
      items: [
        { _id: 'i1', ingredient: 'tomato', category: 'produce', checked: false, quantity: 4 },
        { _id: 'i2', ingredient: 'milk', category: 'dairy', checked: false, quantity: 1, unit: 'l' },
        { _id: 'i3', ingredient: 'rice', category: 'pantry', checked: true, quantity: 1 },
      ],
    };
    get.mockResolvedValue({ data: { list } });
    const user = userEvent.setup();
    renderAt('g1');
    expect(await screen.findByText('tomato')).toBeInTheDocument();
    expect(screen.getByText('milk')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /still to buy/i }));
    expect(screen.getByText('tomato')).toBeInTheDocument();
    expect(screen.queryByText('milk')).not.toBeInTheDocument();
    expect(screen.queryByText('rice')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /all items/i }));
    expect(screen.getByText('milk')).toBeInTheDocument();
  });

  it('Still to buy shows completion state when everything is checked, even with a search active', async () => {
    const list = {
      ...sampleList,
      items: [
        { _id: 'i1', ingredient: 'tomato', category: 'produce', checked: true, quantity: 4 },
        { _id: 'i2', ingredient: 'rice', category: 'pantry', checked: true, quantity: 1 },
      ],
    };
    get.mockResolvedValue({ data: { list } });
    const user = userEvent.setup();
    renderAt('g1');
    expect(await screen.findByText('tomato')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/search grocery items/i), 'tomato');
    await user.click(screen.getByRole('button', { name: /still to buy/i }));
    expect(screen.getByText('Everything is checked off')).toBeInTheDocument();
    expect(screen.queryByText(/no items match/i)).not.toBeInTheDocument();
  });

  it('search with no results shows the filter message', async () => {
    get.mockResolvedValue({ data: { list: sampleList } });
    const user = userEvent.setup();
    renderAt('g1');
    expect(await screen.findByText('tomato')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/search grocery items/i), 'zzz-no-match');
    expect(await screen.findByText(/no items match your active filters/i)).toBeInTheDocument();
    expect(screen.queryByText('Everything is checked off')).not.toBeInTheDocument();
  });

  it('deleting a list purges its queued offline edits', async () => {
    localStorage.setItem(
      'mealmate_offline_grocery_queue',
      JSON.stringify([
        { id: 'q1', listId: 'g1', itemId: 'i1', patch: { checked: true }, timestamp: 1 },
        { id: 'q2', listId: 'other', itemId: 'i9', patch: { checked: true }, timestamp: 2 },
      ])
    );
    get.mockResolvedValue({ data: { list: sampleList } });
    const delMock = (await import('@/lib/api')).api.delete as unknown as ReturnType<typeof vi.fn>;
    delMock.mockResolvedValue({ data: { success: true } });
    const user = userEvent.setup();
    renderAt('g1');
    expect(await screen.findByText('tomato')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^delete$/i }));
    const deleteButtons = await screen.findAllByRole('button', { name: /^delete$/i });
    // Confirm dialog renders before the header, so its Delete is first.
    await user.click(deleteButtons[0]!);
    await waitFor(() => {
      const queue = JSON.parse(
        localStorage.getItem('mealmate_offline_grocery_queue') ?? '[]'
      ) as Array<{ listId: string }>;
      expect(queue.map((q) => q.listId)).toEqual(['other']);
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
    expect(groceryAmountLabel(garlic, 'total')).toBe('2 tsp + 8 cloves');
    expect(groceryAmountLabel(garlic, 'one')).toBe('1 tsp + 4 cloves');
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

  it('shows partial pantry amounts and manual prices with section subtotals', async () => {
    useAuthStore.setState({
      user: {
        id: 'u1',
        name: 'Test',
        email: 't@x.com',
        role: 'user',
        pantry: [{ ingredient: 'chicken', quantity: '100', unit: 'g' }],
        dietaryPreferences: [],
        allergies: [],
      },
    });
    get.mockResolvedValue({ data: { list: sampleList } });
    const user = userEvent.setup();

    renderAt('g1');
    expect(await screen.findByText('chicken')).toBeInTheDocument();
    // 300 g needed, 100 g in the pantry, 200 g still to buy.
    expect(screen.getByText('Need 300 g · In pantry 100 g · Buy 200 g')).toBeInTheDocument();
    expect(screen.getByText(/total \$0\.00/i)).toBeInTheDocument();

    const chickenPrice = screen.getByLabelText(/price for chicken/i);
    await user.type(chickenPrice, '6.50');
    await user.tab();
    const tomatoPrice = screen.getByLabelText(/price for tomato/i);
    await user.type(tomatoPrice, '2.25');
    await user.tab();

    expect(await screen.findByText(/total \$8\.75/i)).toBeInTheDocument();
    expect(screen.getByText(/2 of 3 priced/i)).toBeInTheDocument();
    expect(screen.getByText(/meat: \$6\.50/i)).toBeInTheDocument();
    expect(screen.getByText(/produce: \$2\.25/i)).toBeInTheDocument();
    // Each price is stored with the currency it was entered in.
    expect(JSON.parse(localStorage.getItem('mealmate_grocery_prices_v1:g1') ?? '{}')).toEqual({
      i2: { amount: 6.5, currency: 'USD' },
      i1: { amount: 2.25, currency: 'USD' },
    });

    // Clearing a price removes it from storage and the total.
    await user.clear(screen.getByLabelText(/price for tomato/i));
    await user.tab();
    expect(await screen.findByText(/total \$6\.50/i)).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('mealmate_grocery_prices_v1:g1') ?? '{}')).toEqual({
      i2: { amount: 6.5, currency: 'USD' },
    });
  });
  it('shows the conversion rate, source and effective date for a non-USD currency', async () => {
    get.mockResolvedValue({ data: { list: sampleList } });
    const user = userEvent.setup();
    renderAt('g1');
    expect(await screen.findByText('chicken')).toBeInTheDocument();
    // All-USD: no rate line.
    expect(screen.queryByText(/1 USD ≈/)).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(/currency for entered prices/i), 'NPR');
    expect(
      await screen.findByText(/Converted at 1 USD ≈ 133 NPR/)
    ).toBeInTheDocument();
    expect(screen.getByText(/built-in approximate rate/)).toBeInTheDocument();
    expect(screen.getByText(/from 24 Dec 2026/)).toBeInTheDocument();
    expect(screen.getAllByText(/not a live exchange rate/).length).toBeGreaterThan(0);
  });

  it('shows BLS reference prices with source label and a use-price action', async () => {
    get.mockResolvedValue({ data: { list: sampleList } });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        referencePrices: {
          available: true,
          currency: 'USD',
          source: 'U.S. Bureau of Labor Statistics',
          sourceUrl: 'https://www.bls.gov/cpi/',
          retrievedAt: '2026-12-23T12:00:00.000Z',
          prices: [
            {
              key: 'milk',
              label: 'Milk',
              price: 4.0,
              unit: 'gallon',
              currency: 'USD',
              period: '2026-11',
              seriesId: 'APU0000709112',
            },
          ],
        },
      }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderAt('g1');
      // Milk line is 1 l, so the estimate is about $1.06 at $4.00/gallon.
      expect(
        await screen.findByText(/Online reference prices for items on this list/i)
      ).toBeInTheDocument();
      expect(screen.getByText(/about \$1\.06 \(\$4\.00 per gallon\)/i)).toBeInTheDocument();
      expect(
        screen.getByText(/Source: U\.S\. Bureau of Labor Statistics/)
      ).toBeInTheDocument();
      expect(screen.getByText(/November 2026 prices/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Use this price' })).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/grocery/reference-prices?currency=USD'),
        expect.objectContaining({ credentials: 'include' })
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('falls back plainly when reference prices cannot load', async () => {
    get.mockResolvedValue({ data: { list: sampleList } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      })
    );
    try {
      renderAt('g1');
      expect(
        await screen.findByText(
          /Online reference prices are not available right now\. You can still enter your own prices\./i
        )
      ).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

});
