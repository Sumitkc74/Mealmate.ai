import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CookedDeductModal } from '@/components/recipes/CookedDeductModal';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';

describe('CookedDeductModal (guest)', () => {
  beforeEach(() => {
    localStorage.clear();
    useGuestStore.getState().clearAll();
    useAuthStore.setState({ user: null });
  });

  it('guest can deduct local pantry quantity-aware, egg does not match eggplant', async () => {
    const s = useGuestStore.getState();
    s.addPantryItem({ ingredient: 'eggplant', quantity: '2', unit: 'pcs' });
    s.addPantryItem({ ingredient: 'eggs', quantity: '12', unit: 'pcs' });
    const onClose = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CookedDeductModal
          isOpen
          onClose={onClose}
          recipeId="guest-r1"
          recipeTitle="Omelette"
          recipeIngredients={[{ name: 'egg', quantity: 3, unit: 'pcs' }]}
        />
      </QueryClientProvider>
    );
    // Only eggs matched, once.
    expect(screen.getByText(/Pantry items you used \(1\)/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.click(
      screen.getByRole('button', { name: /Remove 1 checked item & save/ })
    );
    const pantry = useGuestStore.getState().pantry;
    expect(pantry.find((i) => i.ingredient === 'eggplant')?.quantity).toBe('2');
    expect(pantry.find((i) => i.ingredient === 'eggs')?.quantity).toBe('9');
    expect(useGuestStore.getState().cookingHistory).toEqual([
      expect.objectContaining({ recipeId: 'guest-r1', recipeTitle: 'Omelette' }),
    ]);
    expect(onClose).toHaveBeenCalled();
  });

  it('duplicate recipe lines in incomparable units: comparable line still deducts', async () => {
    const s = useGuestStore.getState();
    s.addPantryItem({ ingredient: 'garlic', quantity: '500', unit: 'g' });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CookedDeductModal
          isOpen
          onClose={vi.fn()}
          recipeId="guest-r2"
          recipeTitle="Garlic Bread"
          recipeIngredients={[
            { name: 'garlic', quantity: 2, unit: 'cloves' },
            { name: 'garlic', quantity: 100, unit: 'g' },
          ]}
        />
      </QueryClientProvider>
    );
    expect(screen.getByText(/uses 2 cloves \+ 100 g of/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.click(
      screen.getByRole('button', { name: /Remove 1 checked item & save/ })
    );
    expect(useGuestStore.getState().pantry[0]?.quantity).toBe('400');
  });
});
