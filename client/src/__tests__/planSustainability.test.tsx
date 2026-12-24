import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  usePlanSustainability,
  type PlannedMealFootprintInput,
} from '@/hooks/useAiPlanner';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

const post = api.post as unknown as ReturnType<typeof vi.fn>;

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

const meal = (portions: number): PlannedMealFootprintInput => ({
  day: 'Monday',
  recipeId: 'r1',
  title: 'Stew',
  ingredients: [
    { name: 'beef', quantity: 500, unit: 'g' },
    { name: 'sugar', quantity: 1, unit: 'tbsp' },
    { name: 'salt' },
  ],
  servings: 4,
  portions,
});

describe('usePlanSustainability', () => {
  beforeEach(() => {
    post.mockReset();
  });

  it('scores the same recipe separately at different portions', async () => {
    post.mockImplementation((_url: string, body: { recipes: { portions: number }[] }) =>
      Promise.resolve({
        data: {
          footprints: body.recipes.map((r) => ({
            recipe_id: 'r1',
            title: 'Stew',
            co2_kg: r.portions,
            cost_usd: r.portions / 2,
            eco_score: r.portions === 1 ? 1 : 0,
            categories: [],
            breakdown: [],
            servings: 4,
            portions: r.portions,
            ingredient_count: 3,
            fallback_ingredient_count: 1,
            matched_ingredient_count: 2,
            known_quantity_count: 2,
            density_estimated_count: 1,
          })),
        },
      })
    );
    const { result } = renderHook(
      () => usePlanSustainability([meal(1), meal(4), meal(4)]),
      { wrapper }
    );
    await waitFor(() => expect(result.current.data).toBeTruthy());
    // Two variants sent (1 and 4 portions), quantities carried through.
    expect(post).toHaveBeenCalledTimes(1);
    const sent = post.mock.calls[0]![1].recipes;
    expect(sent).toHaveLength(2);
    expect(sent[0].ingredients).toEqual([
      { name: 'beef', quantity: 500, unit: 'g' },
      { name: 'sugar', quantity: 1, unit: 'tbsp' },
      { name: 'salt' },
    ]);
    expect(sent.map((r: { portions: number }) => r.portions).sort()).toEqual([1, 4]);
    // Occurrences: 1 + 4 + 4 portions of footprint.
    expect(result.current.data?.summary.co2_kg).toBe(9);
    expect(result.current.data?.summary.meals).toBe(3);
    expect(result.current.data?.summary.ingredient_count).toBe(9);
    expect(result.current.data?.summary.fallback_ingredient_count).toBe(3);
    // Matched/known split summed per occurrence: 2 of 3 matched each time.
    expect(result.current.data?.summary.matched_ingredient_count).toBe(6);
    expect(result.current.data?.summary.matched_percent).toBe(66.7);
    expect(result.current.data?.summary.known_quantity_count).toBe(6);
    expect(result.current.data?.summary.estimated_quantity_count).toBe(3);
    expect(result.current.data?.summary.density_estimated_count).toBe(3);
    // Eco weighted by portions: (1*1 + 0*4 + 0*4) / 9.
    expect(result.current.data?.summary.eco_score).toBeCloseTo(1 / 9);
  });

  it('chunks batches at the endpoint limit of 21', async () => {
    post.mockImplementation((_url: string, body: { recipes: unknown[] }) =>
      Promise.resolve({
        data: {
          footprints: body.recipes.map(() => ({
            recipe_id: 'r1',
            title: 'Stew',
            co2_kg: 1,
            cost_usd: 1,
            eco_score: 0.5,
            categories: [],
            breakdown: [],
            ingredient_count: 3,
            fallback_ingredient_count: 1,
          })),
        },
      })
    );
    const meals = Array.from({ length: 22 }, (_, i) => ({
      ...meal(1),
      recipeId: `r${i}`,
    }));
    const { result } = renderHook(() => usePlanSustainability(meals), { wrapper });
    await waitFor(() => expect(result.current.data?.summary.meals).toBe(22));
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0]![1].recipes).toHaveLength(21);
    expect(post.mock.calls[1]![1].recipes).toHaveLength(1);
  });
});
