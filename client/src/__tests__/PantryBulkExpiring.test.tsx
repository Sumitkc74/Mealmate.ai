import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PantryPage } from '@/pages/PantryPage';
import { parseBulkPantryLines } from '@/components/pantry/PantryInventorySection';
import { suggestPantryCategory } from '@/lib/pantryItems';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;

function renderPantry() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><PantryPage /></MemoryRouter>
    </QueryClientProvider>
  );
}

describe('parseBulkPantryLines', () => {
  it('parses name, quantity and unit in common shapes', () => {
    const items = parseBulkPantryLines(
      ['2 kg rice', '500g pasta', '1/2 cup milk', 'eggs x12', 'milk 1 l',
       'three tomatoes', '- spinach', 'a dozen eggs', 'olive oil', '', '2 cans chopped tomatoes'].join('\n')
    );
    const byName = items.map((i) => [i.ingredient, i.quantity, i.unit]);
    expect(byName).toContainEqual(['rice', '2', 'kg']);
    expect(byName).toContainEqual(['pasta', '500', 'g']);
    expect(byName).toContainEqual(['milk', '0.5', 'cup']);
    expect(byName).toContainEqual(['eggs', '12', undefined]);
    expect(byName).toContainEqual(['milk', '1', 'l']);
    expect(byName).toContainEqual(['tomatoes', '3', undefined]);
    expect(byName).toContainEqual(['spinach', undefined, undefined]);
    expect(byName).toContainEqual(['eggs', '12', 'pcs']);
    expect(byName).toContainEqual(['olive oil', undefined, undefined]);
    expect(byName).toContainEqual(['chopped tomatoes', '2', 'can']);
    expect(items.find((i) => i.ingredient === 'rice')?.category).toBe('pantry');
    expect(items.find((i) => i.ingredient === 'eggs')?.category).toBe('dairy');
  });
});

describe('Pantry bulk add + expiring recipes', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedGet.mockReset();
    useGuestStore.getState().clearAll();
    useAuthStore.setState({ user: null });
  });

  it('guest pastes lines, previews, and adds them all in one go', async () => {
    mockedGet.mockResolvedValue({ data: { items: [], page: 1, limit: 100, total: 0, pages: 0, success: true } });
    const user = userEvent.setup();
    renderPantry();
    await user.click(screen.getByRole('button', { name: /add many at once/i }));
    await user.type(
      screen.getByLabelText(/paste pantry items/i),
      '2 kg rice{enter}eggs x12{enter}spinach'
    );
    const preview = within(screen.getByLabelText(/bulk add preview/i));
    expect(preview.getByText(/rice/i)).toBeInTheDocument();
    expect(preview.getByText(/2 kg/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /add 3 items/i }));
    const pantry = useGuestStore.getState().pantry;
    expect(pantry.map((i) => i.ingredient)).toEqual(['rice', 'eggs', 'spinach']);
    expect(pantry[0]).toMatchObject({ quantity: '2', unit: 'kg' });
    expect(pantry[1]).toMatchObject({ quantity: '12' });
  });

  it('suggests recipes using ingredients expiring within a week', async () => {
    useGuestStore.setState({
      pantry: [{
        ingredient: 'spinach', quantity: '1', unit: 'bunch', category: 'produce',
        expiresAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      }],
    });
    mockedGet.mockResolvedValue({
      data: {
        success: true, page: 1, limit: 100, total: 2, pages: 1,
        items: [
          { id: 'r1', title: 'Spinach Frittata', ingredients: [{ name: 'spinach' }, { name: 'eggs' }], imageUrl: 'https://example.com/f.jpg' },
          { id: 'r2', title: 'Plain Rice', ingredients: [{ name: 'rice' }] },
        ],
      },
    });
    renderPantry();
    const section = await screen.findByRole('region', { name: /use it up before it expires/i });
    const link = within(section).getByRole('link', { name: /spinach frittata/i });
    expect(link).toHaveAttribute('href', '/recipes/r1');
    expect(within(section).getByText(/uses spinach \(2d left\)/i)).toBeInTheDocument();
    expect(within(section).queryByText(/plain rice/i)).not.toBeInTheDocument();
  });
});

describe('pantry category auto-suggest', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedGet.mockReset();
    mockedGet.mockResolvedValue({ data: { items: [], page: 1, limit: 100, total: 0, pages: 0, success: true } });
    useGuestStore.getState().clearAll();
    useAuthStore.setState({ user: null });
  });

  it('suggests a category from the name, null when unrecognised', () => {
    expect(suggestPantryCategory('chicken breast')).toBe('meat');
    expect(suggestPantryCategory('eggs')).toBe('dairy');
    expect(suggestPantryCategory('olive oil')).toBe('pantry');
    expect(suggestPantryCategory('cumin')).toBe('pantry');
    expect(suggestPantryCategory('salmon')).toBe('seafood');
    expect(suggestPantryCategory('sourdough bread')).toBe('bakery');
    expect(suggestPantryCategory('frozen peas')).toBe('frozen');
    expect(suggestPantryCategory('mystery goo')).toBeNull();
    expect(suggestPantryCategory('')).toBeNull();
  });

  it('fills the category as you type, but never overrides a hand-picked one', async () => {
    const user = userEvent.setup();
    renderPantry();
    const name = screen.getByLabelText(/ingredient name/i);
    const category = screen.getByLabelText(/^category$/i) as HTMLSelectElement;
    await user.type(name, 'chicken');
    expect(category.value).toBe('meat');
    expect(screen.getByText(/category suggested from the name/i)).toBeInTheDocument();
    // Hand-pick frozen, then change the name: the choice must stick.
    await user.selectOptions(category, 'frozen');
    await user.clear(name);
    await user.type(name, 'salmon');
    expect(category.value).toBe('frozen');
    expect(screen.queryByText(/category suggested from the name/i)).not.toBeInTheDocument();
    await user.type(name, '{enter}');
    expect(useGuestStore.getState().pantry[0]).toMatchObject({
      ingredient: 'salmon', category: 'frozen',
    });
    // After adding, auto-suggest is back on for the next item.
    await user.type(screen.getByLabelText(/ingredient name/i), 'spinach');
    expect((screen.getByLabelText(/^category$/i) as HTMLSelectElement).value).toBe('produce');
  });
});
