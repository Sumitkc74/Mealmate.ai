import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HomePage } from '@/pages/HomePage';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
vi.mock('@/components/recipes/SuggestedRecipes', () => ({
  SuggestedRecipes: () => <div>Suggested stub</div>,
}));

const mockedPatch = api.patch as unknown as ReturnType<typeof vi.fn>;
const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;

function renderHome() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/pantry" element={<div>Pantry page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('HomePage pantry preview', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedPatch.mockReset();
    useAuthStore.setState({ user: null });
    useGuestStore.setState({ pantry: [{ ingredient: 'Garlic' }] });
  });

  it('labels the sample, states In pantry copy, and carries selections to guest pantry without duplicates', async () => {
    const user = userEvent.setup();
    renderHome();
    expect(screen.getByText(/sample — try it/i)).toBeInTheDocument();
    expect(screen.getByText(/labelled “in pantry”/i)).toBeInTheDocument();
    expect(screen.queryByText(/removed before you shop/i)).not.toBeInTheDocument();

    // Butter is required for Garlic Butter Spaghetti and selectable.
    expect(screen.getByRole('button', { name: /^butter$/i })).toBeInTheDocument();
    // Sample starts from the real pantry (Garlic only); pick the rest.
    for (const name of [/^eggs$/i, /^olive oil$/i, /^canned tomatoes$/i]) {
      await user.click(screen.getByRole('button', { name }));
    }
    expect(screen.getByText('Spaghetti, Butter, Parmesan')).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: /use these ingredients in my pantry/i })
    );
    // Confirmation lists exactly what will be added (Garlic already there),
    // and keyboard focus moves to its heading.
    expect(
      await screen.findByRole('heading', { name: /add these to your pantry/i })
    ).toHaveFocus();
    expect(screen.getByText(/exactly these 3 ingredients will be added/i)).toBeInTheDocument();
    expect(screen.getByText(/already in your pantry \(not added again\): garlic/i)).toBeInTheDocument();
    expect(screen.queryByText('Pantry page')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /add 3 to my pantry/i }));
    expect(await screen.findByText('Pantry page')).toBeInTheDocument();
    const names = useGuestStore.getState().pantry.map((i) => i.ingredient);
    expect(names).toEqual(['Garlic', 'Eggs', 'Olive Oil', 'Canned Tomatoes']);
  });

  it('carries selections to the signed-in account pantry', async () => {
    useAuthStore.setState({
      user: {
        id: 'u1', name: 'Test', email: 't@x.com', role: 'user',
        pantry: [{ ingredient: 'Eggs' }], dietaryPreferences: [], allergies: [],
      },
    });
    mockedPatch.mockResolvedValue({
      data: { user: { id: 'u1', pantry: [] } },
    });
    const user = userEvent.setup();
    renderHome();
    for (const name of [/^garlic$/i, /^olive oil$/i, /^canned tomatoes$/i]) {
      await user.click(screen.getByRole('button', { name }));
    }
    await user.click(
      screen.getByRole('button', { name: /use these ingredients in my pantry/i })
    );
    expect(await screen.findByText(/exactly these 3 ingredients will be added/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /add 3 to my pantry/i }));
    expect(await screen.findByText('Pantry page')).toBeInTheDocument();
    expect(mockedPatch).toHaveBeenCalledWith(
      '/auth/me',
      expect.objectContaining({
        pantry: expect.arrayContaining([
          expect.objectContaining({ ingredient: 'Garlic' }),
          expect.objectContaining({ ingredient: 'Olive Oil' }),
        ]),
      })
    );
    const sent = mockedPatch.mock.calls[0]![1].pantry.map(
      (i: { ingredient: string }) => i.ingredient
    );
    expect(sent.filter((n: string) => n === 'Eggs')).toHaveLength(1);
  });

  it('cancelling the handoff confirmation adds nothing', async () => {
    const user = userEvent.setup();
    renderHome();
    await user.click(
      screen.getByRole('button', { name: /use these ingredients in my pantry/i })
    );
    await user.click(await screen.findByRole('button', { name: /^cancel$/i }));
    expect(screen.queryByText(/add these to your pantry/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /use these ingredients in my pantry/i })
    ).toHaveFocus();
    expect(useGuestStore.getState().pantry.map((i) => i.ingredient)).toEqual(['Garlic']);
  });

  it('hero collage uses library recipe images and AI features come before the demo', async () => {
    mockedGet.mockResolvedValue({
      data: {
        success: true, page: 1, limit: 8, total: 2, pages: 1,
        items: [
          { id: 'r1', title: 'Tomato Pasta', imageUrl: 'https://example.com/pasta.jpg', ingredients: [] },
          { id: 'r2', title: 'No Photo Soup', ingredients: [] },
          { id: 'r3', title: 'Spinach Pie', imageUrl: 'https://example.com/pie.jpg', ingredients: [] },
        ],
      },
    });
    renderHome();
    const collageLink = await screen.findByRole('link', { name: /tomato pasta/i });
    expect(collageLink).toHaveAttribute('href', '/recipes/r1');
    expect(screen.getByRole('img', { name: /spinach pie/i })).toHaveAttribute('src', 'https://example.com/pie.jpg');
    expect(screen.queryByRole('link', { name: /no photo soup/i })).not.toBeInTheDocument();
    const ai = screen.getByRole('heading', { name: /let ai do the planning legwork/i });
    const demo = screen.getByText(/sample — try it/i);
    expect(ai.compareDocumentPosition(demo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('link', { name: /fill my week for me/i })).toHaveAttribute('href', '/planner');
  });
});
