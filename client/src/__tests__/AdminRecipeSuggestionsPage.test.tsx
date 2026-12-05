import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AdminRecipeSuggestionsPage } from '@/pages/AdminRecipeSuggestionsPage';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedGet = vi.mocked(api.get);
const mockedPost = vi.mocked(api.post);

/** The signed-in admin. */
const ADMIN_USER = {
  id: 'admin1',
  name: 'MealMate',
  email: 'admin@example.com',
  role: 'admin' as const,
  pantry: [],
  dietaryPreferences: [],
  allergies: [],
};

const REGULAR_USER = { ...ADMIN_USER, id: 'user1', role: 'user' as const };

const SUGGESTIONS = [
  {
    id: 'sugg1',
    status: 'pending',
    createdAt: '2026-11-29T12:00:00.000Z',
    updatedAt: '2026-11-29T12:00:00.000Z',
    targetRecipe: { _id: 'momo1', title: 'Momo', slug: 'momo-xyz' },
    targetDeleted: false,
    stale: false,
    suggestedBy: { email: 'chef@example.com', name: 'Chef Test' },
    suggestion: {
      title: 'Momo',
      description: 'A better momo.',
      ingredients: [
        { name: 'flour', quantity: 200, unit: 'g' },
        { name: 'cabbage', quantity: 100, unit: 'g' },
      ],
      instructions: ['Make dough', 'Fill and steam'],
      cuisine: 'nepali',
      tags: ['dumpling'],
      prepTime: 20,
      cookTime: 15,
      servings: 4,
      imageUrl: 'https://example.com/images/momo.jpg',
      difficulty: 'medium',
    },
  },
  {
    id: 'sugg2',
    status: 'applied',
    createdAt: '2026-11-28T12:00:00.000Z',
    updatedAt: '2026-11-29T12:00:00.000Z',
    targetRecipe: { _id: 'thukpa1', title: 'Thukpa', slug: 'thukpa-xyz' },
    targetDeleted: false,
    suggestedBy: { email: 'chef@example.com', name: 'Chef Test' },
    suggestion: {
      title: 'Thukpa',
      description: '',
      ingredients: [{ name: 'noodles', quantity: 200, unit: 'g' }],
      instructions: ['Boil'],
      cuisine: '',
      tags: [],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      imageUrl: 'https://example.com/images/thukpa.jpg',
      difficulty: 'easy',
    },
  },
];

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AdminRecipeSuggestionsPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('AdminRecipeSuggestionsPage', () => {
  let suggestions: typeof SUGGESTIONS;

  beforeEach(() => {
    mockedGet.mockReset();
    mockedPost.mockReset();
    suggestions = [...SUGGESTIONS];
    mockedGet.mockImplementation(async (url: string) => {
      if (url === '/admin/recipe-suggestions') {
        return { data: { suggestions } };
      }
      if (url.startsWith('/admin/recipe-suggestions?status=')) {
        const status = url.split('=')[1];
        return {
          data: { suggestions: suggestions.filter((s) => s.status === status) },
        };
      }
      throw new Error(`unexpected GET ${url}`);
    });
    mockedPost.mockImplementation(async (url: string) => {
      if (url === '/admin/recipe-suggestions/sugg1/apply') {
        suggestions = suggestions.map((s) =>
          s.id === 'sugg1' ? { ...s, status: 'applied' } : s
        );
        return {
          data: {
            suggestion: { id: 'sugg1', status: 'applied' },
            recipe: { _id: 'momo1', title: 'Momo', slug: 'momo-xyz' },
          },
        };
      }
      if (url === '/admin/recipe-suggestions/sugg1/discard') {
        suggestions = suggestions.map((s) =>
          s.id === 'sugg1' ? { ...s, status: 'discarded' } : s
        );
        return { data: { suggestion: { id: 'sugg1', status: 'discarded' } } };
      }
      throw new Error(`unexpected POST ${url}`);
    });
    useAuthStore.setState({ user: { ...ADMIN_USER } });
  });

  afterEach(() => {
    useAuthStore.setState({ user: null });
  });

  it('lists pending suggestions with the target linked and the content shown', async () => {
    renderPage();
    const user = userEvent.setup();

    // Default filter is pending: only sugg1 shows.
    expect(
      await screen.findByRole('link', { name: 'Momo' })
    ).toHaveAttribute('href', '/recipes/momo1');
    expect(screen.getByText('A better momo.')).toBeInTheDocument();
    expect(screen.getByText(/flour/)).toBeInTheDocument();
    expect(screen.getByText(/Make dough/)).toBeInTheDocument();
    expect(screen.queryByText('Thukpa')).not.toBeInTheDocument();

    // Switching the filter to applied shows the other one.
    await user.selectOptions(screen.getByLabelText('Status'), 'applied');
    expect(
      await screen.findByRole('link', { name: 'Thukpa' })
    ).toBeInTheDocument();
  });

  it('applies a pending suggestion after a confirm step', async () => {
    renderPage();
    const user = userEvent.setup();

    await screen.findByRole('link', { name: 'Momo' });
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(
      screen.getByText(/apply this version onto momo/i)
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm apply' }));

    expect(
      await screen.findByText(/applied — "momo" now carries the suggested content/i)
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith(
        '/admin/recipe-suggestions/sugg1/apply',
        {}
      )
    );
  });

  it('discards a pending suggestion after a confirm step', async () => {
    renderPage();
    const user = userEvent.setup();

    await screen.findByRole('link', { name: 'Momo' });
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByText(/discard this suggestion/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm discard' }));

    expect(
      await screen.findByText(/discarded the suggestion for "momo"/i)
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith(
        '/admin/recipe-suggestions/sugg1/discard',
        {}
      )
    );
  });

  it('warns on a stale suggestion and offers no Apply', async () => {
    suggestions = suggestions.map((s) =>
      s.id === 'sugg1' ? { ...s, stale: true } : s
    );
    renderPage();

    expect(await screen.findByText(/stale — the recipe has changed/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
  });

  it('tells a signed-in non-admin the page needs the admin account', async () => {
    useAuthStore.setState({ user: { ...REGULAR_USER } });
    renderPage();
    expect(
      await screen.findByText(/needs the admin account/i)
    ).toBeInTheDocument();
    expect(mockedGet).not.toHaveBeenCalled();
  });
});
