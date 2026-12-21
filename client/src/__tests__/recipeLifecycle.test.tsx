import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RecipeCard } from '@/components/recipes/RecipeCard';
import { UserNotices } from '@/components/ui/UserNotices';
import { recipeLifecycleNotice } from '@/lib/recipeLifecycleNotice';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { Recipe, User } from '@/types';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;
const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;

const recipe: Recipe = {
  id: 'r1',
  slug: 'soup',
  title: 'Soup',
  ingredients: [{ name: 'water' }],
  instructions: ['Boil'],
  prepTime: 5,
  cookTime: 5,
  servings: 2,
  tags: [],
  difficulty: 'easy',
};

describe('recipe lifecycle UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      user: { id: 'u1', name: 'Fan', email: 'f@x.com', role: 'user', pantry: [], dietaryPreferences: [], allergies: [] } as User,
    });
  });

  it('notice text for archived and scheduled', () => {
    expect(recipeLifecycleNotice({ archivedAt: '2026-12-20' })).toMatch(/archived/i);
    expect(
      recipeLifecycleNotice({ deletionScheduledAt: '2027-01-19T00:00:00.000Z' })
    ).toMatch(/will be deleted on/i);
    expect(recipeLifecycleNotice({})).toBeNull();
  });

  it('card shows scheduled-deletion notice', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <RecipeCard recipe={{ ...recipe, deletionScheduledAt: '2027-01-19T00:00:00.000Z' }} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(screen.getByText(/will be deleted on/i)).toBeInTheDocument();
  });

  it('server notice renders and dismiss marks read', async () => {
    mockedGet.mockResolvedValue({
      data: { notices: [{ id: 'n1', type: 'recipe-archived', message: '"Soup" was archived.' }] },
    });
    mockedPost.mockResolvedValue({ data: { success: true } });
    render(<UserNotices />);
    expect(await screen.findByText(/was archived/i)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: /dismiss notice/i }));
    expect(screen.queryByText(/was archived/i)).not.toBeInTheDocument();
    expect(mockedPost).toHaveBeenCalledWith('/notices/n1/read');
  });
});
