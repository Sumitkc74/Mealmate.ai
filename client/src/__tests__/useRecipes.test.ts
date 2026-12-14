import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { recipesQueryKey, useDeleteRecipe } from '@/hooks/useRecipes';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { ...actual.api, delete: vi.fn() },
  };
});

const mockedDelete = vi.mocked(api.delete);

describe('recipesQueryKey', () => {
  it('scopes favorites lists to the signed-in account', () => {
    const params = { favoritesOnly: true, page: 1, limit: 12 };
    expect(recipesQueryKey(params, 'user-a')).not.toEqual(recipesQueryKey(params, 'user-b'));
    expect(recipesQueryKey(params, 'user-a')[1]).toBe('user:user-a');
    expect(recipesQueryKey(params, undefined)[1]).toBe('user:guest');
  });

  it('shares public lists across accounts and keeps the recipes prefix', () => {
    const params = { page: 1, limit: 12 };
    expect(recipesQueryKey(params, 'user-a')).toEqual(recipesQueryKey(params, 'user-b'));
    expect(recipesQueryKey({ favoritesOnly: true }, 'user-a')[0]).toBe('recipes');
    expect(recipesQueryKey(params, undefined)[0]).toBe('recipes');
  });
});

describe('useDeleteRecipe', () => {
  it('removes the deleted detail and invalidates recipe lists', async () => {
    mockedDelete.mockResolvedValue({ data: { success: true } } as never);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const listKey = recipesQueryKey({ page: 1, limit: 12 }, undefined);
    qc.setQueryData(listKey, { total: 31, items: [{ id: 'r1', title: 'Soup' }] });
    qc.setQueryData(['recipe', 'r1'], { id: 'r1', title: 'Soup' });

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    const { result } = renderHook(() => useDeleteRecipe(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync('r1');
    });

    expect(mockedDelete).toHaveBeenCalledWith('/recipes/r1');
    expect(qc.getQueryData(['recipe', 'r1'])).toBeUndefined();
    expect(qc.getQueryState(listKey)?.isInvalidated).toBe(true);
  });
});
