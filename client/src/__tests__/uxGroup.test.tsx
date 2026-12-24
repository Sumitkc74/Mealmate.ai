import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PantryPage } from '@/pages/PantryPage';
import { PantryInventorySection } from '@/components/pantry/PantryInventorySection';
import {
  applyPantryEdit,
  importedPantryItem,
  suggestPantryCategory,
  validatePantryEdit,
} from '@/lib/pantryItems';
import { parseBulkPantryLines } from '@/lib/pantryBulk';
import { categorizeIngredient } from '@/lib/guestPlan';
import { formatConvertedQuantity } from '@/lib/unitConversion';
import { formatGroceryAmount } from '@/lib/groceryGrouping';
import {
  incompleteNutritionLabel,
  missingNutritionFields,
} from '@/lib/nutritionCompleteness';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;

describe('pantry item editing', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedGet.mockReset();
    mockedGet.mockResolvedValue({
      data: { items: [], page: 1, limit: 100, total: 0, pages: 0, success: true },
    });
    useGuestStore.getState().clearAll();
    useAuthStore.setState({ user: null });
  });

  it('guest edits name, quantity, unit, category and expiry', async () => {
    useGuestStore.setState({
      pantry: [
        {
          ingredient: 'tofu',
          quantity: '1',
          unit: 'pack',
          category: 'other',
          addedAt: '2026-12-01T00:00:00.000Z',
          expiresAt: '2026-12-10T00:00:00.000Z',
        },
      ],
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <PantryPage />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /edit tofu/i }));
    const qty = screen.getByLabelText(/edit quantity/i);
    await user.clear(qty);
    await user.type(qty, '2');
    await user.selectOptions(screen.getByLabelText(/edit category/i), 'dairy');
    const expiry = screen.getByLabelText(/edit expiry date/i);
    await user.clear(expiry);
    await user.type(expiry, '2027-01-15');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    const pantry = useGuestStore.getState().pantry;
    expect(pantry).toHaveLength(1);
    expect(pantry[0]).toMatchObject({
      ingredient: 'tofu',
      quantity: '2',
      unit: 'pack',
      category: 'dairy',
      addedAt: '2026-12-01T00:00:00.000Z',
    });
    expect(pantry[0]!.expiresAt).toContain('2027-01-15');
  });

  it('shows a plain message and does not save an invalid quantity', async () => {
    const onUpdate = vi.fn();
    render(
      <MemoryRouter>
        <PantryInventorySection
          items={[{ ingredient: 'rice', quantity: '1', unit: 'kg', category: 'pantry' }]}
          onAdd={vi.fn()}
          onRemove={vi.fn()}
          onUpdate={onUpdate}
        />
      </MemoryRouter>
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /edit rice/i }));
    const qty = screen.getByLabelText(/edit quantity/i);
    await user.clear(qty);
    await user.type(qty, 'lots');
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/quantity must be a number/i);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('validates drafts and applies edits', () => {
    const base = {
      ingredient: 'rice', quantity: '1', unit: 'kg',
      category: 'pantry', expiryDate: '',
    };
    expect(validatePantryEdit(base)).toBeNull();
    expect(validatePantryEdit({ ...base, ingredient: ' ' })).toMatch(/ingredient name/i);
    expect(validatePantryEdit({ ...base, quantity: '0' })).toMatch(/above zero/i);
    expect(validatePantryEdit({ ...base, quantity: '1/2' })).toBeNull();
    expect(validatePantryEdit({ ...base, expiryDate: 'not-a-date' })).toMatch(/expiry date/i);
    const edited = applyPantryEdit(
      { ingredient: 'rice', addedAt: '2026-12-01T00:00:00.000Z' },
      { ...base, ingredient: ' Brown Rice ', expiryDate: '' }
    );
    expect(edited.ingredient).toBe('brown rice');
    expect(edited.expiresAt).toBeUndefined();
    expect(edited.addedAt).toBe('2026-12-01T00:00:00.000Z');
  });
});

describe('automatic ingredient categorization', () => {
  it('categorizes common items in the existing taxonomy', () => {
    // No protein/fridge category exists: tofu/tempeh sit with dairy
    // (refrigerated aisle, fridge shelf life).
    expect(suggestPantryCategory('tofu')).toBe('dairy');
    expect(suggestPantryCategory('tempeh')).toBe('dairy');
    expect(suggestPantryCategory('quinoa')).toBe('pantry');
    expect(suggestPantryCategory('chickpeas')).toBe('pantry');
    expect(suggestPantryCategory('ginger')).toBe('produce');
    expect(suggestPantryCategory('zucchini')).toBe('produce');
    expect(suggestPantryCategory('eggplant')).toBe('produce');
    expect(suggestPantryCategory('frozen peas')).toBe('frozen');
    expect(suggestPantryCategory('ice cream')).toBe('frozen');
    expect(suggestPantryCategory('coconut milk')).toBe('pantry');
    expect(suggestPantryCategory('peanut butter')).toBe('pantry');
    expect(suggestPantryCategory('chili powder')).toBe('pantry');
    expect(suggestPantryCategory('black pepper')).toBe('pantry');
    expect(suggestPantryCategory('bell pepper')).toBe('produce');
    expect(suggestPantryCategory('chicken broth')).toBe('pantry');
    expect(suggestPantryCategory('salmon fillet')).toBe('seafood');
    expect(suggestPantryCategory('sourdough')).toBe('bakery');
    expect(suggestPantryCategory('mystery goo')).toBeNull();
  });

  it('does not match short keywords inside unrelated words', () => {
    expect(categorizeIngredient('champagne')).toBe('beverages'); // not ham/meat
    expect(categorizeIngredient('steak')).toBe('meat'); // not tea/beverages
    expect(categorizeIngredient('donut')).toBe('bakery'); // not nut/snacks
    expect(categorizeIngredient('coconut')).toBe('produce'); // not nut/snacks
    expect(categorizeIngredient('sausage')).toBe('meat'); // not sage/spices
  });

  it('suggests categories on bulk and import paths', () => {
    const bulk = parseBulkPantryLines('1 pack tofu\n500g quinoa\nfrozen peas');
    expect(bulk.map((i) => i.category)).toEqual(['dairy', 'pantry', 'frozen']);
    const imported = importedPantryItem('Tofu', '1', 'Pack');
    expect(imported).toMatchObject({
      ingredient: 'tofu', quantity: '1', unit: 'pack', category: 'dairy',
    });
    expect(imported.expiresAt).toBeTruthy();
  });
});

describe('practical measurement units', () => {
  it('reads dry spoonable ingredients as spoons/cups, never ml', () => {
    expect(formatConvertedQuantity(22.5, 'ml', 'metric', 'sugar')).toBe('1 1/2 tbsp');
    expect(formatConvertedQuantity(3.75, 'ml', 'metric', 'sesame seeds')).toBe('3/4 tsp');
    expect(formatConvertedQuantity(30, 'ml', 'metric', 'sugar')).toBe('2 tbsp');
    expect(formatConvertedQuantity(240, 'ml', 'metric', 'flour')).toBe('1 cup');
    expect(formatConvertedQuantity(480, 'ml', 'metric', 'sugar')).toBe('2 cups');
    expect(formatConvertedQuantity(1, 'tbsp', 'metric', 'sesame seeds')).toBe('1 tbsp');
    expect(formatConvertedQuantity(2, 'tsp', 'metric', 'cumin')).toBe('2 tsp');
  });

  it('keeps liquids in ml in metric mode', () => {
    expect(formatConvertedQuantity(15, 'ml', 'metric', 'olive oil')).toBe('15 ml');
    expect(formatConvertedQuantity(200, 'ml', 'metric', 'milk')).toBe('200 ml');
  });

  it('grocery display agrees for spoonable amounts', () => {
    expect(formatGroceryAmount(22.5, 'ml', 'sugar')).toBe('1.5 tbsp');
    expect(formatGroceryAmount(3.75, 'ml', 'sesame seeds')).toBe('0.75 tsp');
    expect(formatGroceryAmount(480, 'ml', 'milk')).toBe('2 cups');
  });
});

describe('incomplete nutrition handling', () => {
  it('lists missing core fields instead of treating them as zero', () => {
    expect(missingNutritionFields({ calories: 500, protein: 20 })).toEqual([
      'carbs',
      'fat',
    ]);
    expect(missingNutritionFields(undefined)).toEqual([
      'calories',
      'protein',
      'carbs',
      'fat',
    ]);
    expect(
      missingNutritionFields({ calories: 1, protein: 2, carbs: 3, fat: 4 })
    ).toEqual([]);
    // A real zero is a value, not missing.
    expect(
      missingNutritionFields({ calories: 0, protein: 0, carbs: 0, fat: 0 })
    ).toEqual([]);
  });

  it('labels incomplete nutrition in plain words', () => {
    expect(incompleteNutritionLabel({ calories: 500 })).toMatch(
      /incomplete — missing protein, carbs, fat/i
    );
    expect(incompleteNutritionLabel(undefined)).toMatch(/not available yet/i);
    expect(
      incompleteNutritionLabel({ calories: 1, protein: 2, carbs: 3, fat: 4 })
    ).toBeNull();
  });
});
