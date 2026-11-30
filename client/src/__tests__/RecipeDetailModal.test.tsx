import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { RecipeDetailModal } from '@/components/planner/RecipeDetailModal';
import type { Recipe } from '@/types';

const RECIPE: Recipe = {
  id: 'r1',
  slug: 'tomato-soup',
  title: 'Tomato Soup',
  description: 'A warm classic.',
  ingredients: [
    { name: 'tomatoes', quantity: 4, unit: 'pcs' },
    { name: 'salt', quantity: 1, unit: 'tsp', notes: 'to taste' },
  ],
  instructions: ['Chop the tomatoes.', 'Simmer for 20 minutes.'],
  prepTime: 10,
  cookTime: 20,
  servings: 4,
  tags: [],
  difficulty: 'easy',
  imageUrl: 'https://example.com/tomato-soup.jpg',
};

describe('RecipeDetailModal', () => {
  it('renders title, image, ingredients and steps', () => {
    render(<RecipeDetailModal recipe={RECIPE} onClose={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: /Recipe details: Tomato Soup/i });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Tomato Soup' })).toHaveAttribute(
      'src',
      'https://example.com/tomato-soup.jpg'
    );
    expect(screen.getByText('4 pcs tomatoes')).toBeInTheDocument();
    expect(screen.getByText(/1 tsp salt \(to taste\)/)).toBeInTheDocument();
    expect(screen.getByText('Chop the tomatoes.')).toBeInTheDocument();
    expect(screen.getByText('Simmer for 20 minutes.')).toBeInTheDocument();
    expect(screen.getByText(/30 min · 4 serv/i)).toBeInTheDocument();
  });

  it('renders nothing when no recipe is selected', () => {
    render(<RecipeDetailModal recipe={null} onClose={() => {}} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes via the Close button and via Escape', () => {
    const onClose = vi.fn();
    const { rerender } = render(<RecipeDetailModal recipe={RECIPE} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close recipe details' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<RecipeDetailModal recipe={RECIPE} onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
