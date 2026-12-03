import { describe, expect, it } from 'vitest';
import { recipesQueryKey } from '@/hooks/useRecipes';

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
