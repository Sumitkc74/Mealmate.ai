import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { RecipeDrawer } from '@/components/planner/RecipeDrawer';
import { RecipePickerModal } from '@/components/planner/RecipePickerModal';

const state = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock('@/hooks/useRecipes', () => ({
  useRecipes: () => state.current,
  useGenerateRecipe: () => ({
    isPending: false,
    reset: vi.fn(),
    mutateAsync: vi.fn(),
  }),
}));

describe('planner recipe search loading', () => {
  it('drawer says Searching and does not flash no-results while fetching', () => {
    state.current = {
      data: { items: [] },
      isLoading: false,
      isFetching: true,
    };
    render(<RecipeDrawer />);
    expect(screen.getByText('Searching…')).toBeInTheDocument();
    expect(
      screen.queryByText('No recipes match your search.')
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('recipe-library-list')).toHaveAttribute(
      'aria-busy',
      'true'
    );
  });

  it('picker says Searching and does not flash no-results while fetching', () => {
    state.current = {
      data: { items: [] },
      isLoading: false,
      isFetching: true,
    };
    render(
      <MemoryRouter>
        <RecipePickerModal
          open
          title="Add dinner"
          onClose={vi.fn()}
          onPick={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(screen.getByText('Searching…')).toBeInTheDocument();
    expect(
      screen.queryByText(/No recipes in your library match/)
    ).not.toBeInTheDocument();
  });
});
