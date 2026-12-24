import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RecipeFormPage } from '@/pages/RecipeFormPage';
import { useAuthStore } from '@/stores/authStore';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedPost = vi.mocked(api.post);
const mockedGet = vi.mocked(api.get);
const mockedPatch = vi.mocked(api.patch);

const SIGNED_IN_USER = {
  id: 'u1',
  name: 'Chef Test',
  email: 'chef@test.com',
  role: 'user' as const,
  pantry: [],
  dietaryPreferences: [],
  allergies: [],
};

const verifyResponse = {
  data: {
    success: true,
    is_valid: true,
    score: 90,
    verdict: 'verified',
    summary: 'Looks good.',
    issues: [],
    detected_allergens: [],
    suggestions: [],
  },
};

const EXISTING_MOMO = { _id: 'momo1', title: 'Momo', slug: 'momo-xyz' };

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <RecipeFormPage mode="create" />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

/** Fill the required fields and submit, then confirm in the verification modal. */
async function submitNewRecipe(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Title'), 'Momo');
  await user.type(screen.getByLabelText('Ingredient 1 name'), 'flour');
  await user.type(screen.getByLabelText('Step 1'), 'Mix and steam');
  await user.type(screen.getByLabelText('Image URL'), 'https://example.com/momo.jpg');
  await user.click(screen.getByRole('button', { name: /create recipe/i }));
  await user.click(await screen.findByRole('button', { name: /confirm & publish/i }));
}

describe('RecipeFormPage', () => {
  it('associates every visible label with its control', () => {
    renderPage();
    // getByLabelText only finds a control when the <label> is linked to it
    // (htmlFor/id) or the control carries the matching aria-label. Before
    // the a11y fix these threw because Title/Cuisine/etc. had no name/id.
    expect(screen.getByLabelText('Title')).toBeInTheDocument();
    expect(screen.getByLabelText('Cuisine')).toBeInTheDocument();
    expect(screen.getByLabelText('Description')).toBeInTheDocument();
    expect(screen.getByLabelText('Tags (comma-separated)')).toBeInTheDocument();
    expect(screen.getByLabelText('Difficulty')).toBeInTheDocument();
    expect(screen.getByLabelText('Prep time (min)')).toBeInTheDocument();
    expect(screen.getByLabelText('Cook time (min)')).toBeInTheDocument();
    expect(screen.getByLabelText('Servings')).toBeInTheDocument();
    expect(screen.getByLabelText('Image URL')).toBeInTheDocument();
    expect(screen.getByLabelText('Calories (kcal)')).toBeInTheDocument();
    expect(screen.getByLabelText('Protein (g)')).toBeInTheDocument();
    expect(screen.getByLabelText('Carbs (g)')).toBeInTheDocument();
    expect(screen.getByLabelText('Fat (g)')).toBeInTheDocument();
  });

  it('requires an image URL — recipes without images are not accepted', () => {
    renderPage();
    expect(screen.getByLabelText('Image URL')).toBeRequired();
  });
});

describe('RecipeFormPage image credit fields', () => {
  beforeEach(() => {
    mockedPost.mockReset();
    mockedGet.mockReset();
    mockedPatch.mockReset();
    useAuthStore.setState({ user: SIGNED_IN_USER });
  });

  afterEach(() => {
    useAuthStore.setState({ user: null });
  });

  it('shows credit fields once an image URL is present and saves them', async () => {
    mockedPost.mockImplementation(async (url: string) => {
      if (url === '/recipes/verify') return verifyResponse;
      if (url === '/recipes') {
        return { data: { success: true, recipe: { id: 'new1', title: 'Momo' }, warnings: [] } };
      }
      throw new Error(`unexpected POST ${url}`);
    });
    renderPage();
    const user = userEvent.setup();

    expect(screen.queryByLabelText('Image creator (optional)')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Title'), 'Momo');
    await user.type(screen.getByLabelText('Ingredient 1 name'), 'flour');
    await user.type(screen.getByLabelText('Step 1'), 'Mix and steam');
    await user.type(screen.getByLabelText('Image URL'), 'https://example.com/momo.jpg');

    await user.type(screen.getByLabelText('Image creator (optional)'), 'Jane Co');
    await user.type(screen.getByLabelText('Image license (optional)'), 'CC BY 4.0');
    await user.type(
      screen.getByLabelText('Image license URL (optional)'),
      'https://creativecommons.org/licenses/by/4.0/'
    );
    await user.type(
      screen.getByLabelText('Image source URL (optional)'),
      'https://example.com/photos/momo'
    );
    await user.click(screen.getByRole('button', { name: /create recipe/i }));
    await user.click(await screen.findByRole('button', { name: /confirm & publish/i }));

    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith(
        '/recipes',
        expect.objectContaining({
          imageCredit: {
            creator: 'Jane Co',
            license: 'CC BY 4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
            sourceUrl: 'https://example.com/photos/momo',
          },
        })
      )
    );
  });

  it('prefills stored credit on edit and drops it untouched when the image changes', async () => {
    const existingRecipe = {
      id: 'r1',
      title: 'Thukpa',
      description: '',
      cuisine: '',
      tags: [],
      difficulty: 'medium',
      prepTime: 10,
      cookTime: 20,
      servings: 2,
      imageUrl: 'https://example.com/thukpa.jpg',
      imageCredit: {
        title: 'File:Thukpa.jpg',
        creator: 'Jane Co',
        license: 'CC BY 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        sourceUrl: 'https://example.com/photos/thukpa',
      },
      ingredients: [{ name: 'noodles', quantity: 200, unit: 'g' }],
      instructions: ['Boil'],
      nutrition: {},
    };
    mockedGet.mockResolvedValue({ data: { recipe: existingRecipe } });
    mockedPost.mockImplementation(async (url: string) => {
      if (url === '/recipes/verify') return verifyResponse;
      throw new Error(`unexpected POST ${url}`);
    });
    mockedPatch.mockResolvedValue({ data: { success: true, recipe: existingRecipe } });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter
          initialEntries={['/recipes/r1/edit']}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <Routes>
            <Route path="/recipes/:id/edit" element={<RecipeFormPage mode="edit" />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const user = userEvent.setup();

    expect(await screen.findByDisplayValue('Jane Co')).toBeInTheDocument();
    expect(screen.getByLabelText('Image license (optional)')).toHaveValue('CC BY 4.0');

    // Swap the photo without touching the credit: the old credit must
    // not ride onto the new image.
    const imageInput = screen.getByLabelText('Image URL');
    await user.clear(imageInput);
    await user.type(imageInput, 'https://example.com/new-thukpa.jpg');
    await user.click(screen.getByRole('button', { name: /send suggestion/i }));
    await user.click(await screen.findByRole('button', { name: /send to admin/i }));

    await waitFor(() => expect(mockedPatch).toHaveBeenCalled());
    const payload = mockedPatch.mock.calls[0]![1] as { imageCredit?: unknown };
    expect(payload.imageCredit).toBeUndefined();
  });
});

describe('RecipeFormPage duplicate handling (signed in)', () => {
  beforeEach(() => {
    mockedPost.mockReset();
    mockedGet.mockReset();
    mockedPatch.mockReset();
    useAuthStore.setState({ user: SIGNED_IN_USER });
    mockedPost.mockImplementation(async (url: string) => {
      if (url === '/recipes/verify') return verifyResponse;
      throw new Error(`unexpected POST ${url}`);
    });
  });

  afterEach(() => {
    useAuthStore.setState({ user: null });
  });

  it('shows the suggestion note with a link when the title already exists', async () => {
    mockedPost.mockImplementation(async (url: string) => {
      if (url === '/recipes/verify') return verifyResponse;
      if (url === '/recipes') {
        return {
          data: {
            success: true,
            duplicate: true,
            suggestionId: 'sugg1',
            existingRecipe: EXISTING_MOMO,
          },
        };
      }
      throw new Error(`unexpected POST ${url}`);
    });
    renderPage();
    const user = userEvent.setup();
    await submitNewRecipe(user);

    expect(
      await screen.findByText(
        /a recipe with this title already exists — your version was sent to the admin as a suggestion/i
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View Momo' })).toHaveAttribute(
      'href',
      '/recipes/momo1'
    );
    // Still on the form — no navigation to a new recipe.
    expect(
      screen.getByRole('heading', { name: 'New recipe' })
    ).toBeInTheDocument();
  });

  it('shows the near-match warning with links after a save with warnings', async () => {
    mockedPost.mockImplementation(async (url: string) => {
      if (url === '/recipes/verify') return verifyResponse;
      if (url === '/recipes') {
        return {
          data: {
            success: true,
            recipe: { id: 'new1', title: 'Momo Soup' },
            warnings: [EXISTING_MOMO],
          },
        };
      }
      throw new Error(`unexpected POST ${url}`);
    });
    renderPage();
    const user = userEvent.setup();
    await submitNewRecipe(user);

    expect(
      await screen.findByText(/similar recipes already exist/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Momo' })).toHaveAttribute(
      'href',
      '/recipes/momo1'
    );
    expect(screen.getByRole('link', { name: 'View your recipe' })).toHaveAttribute(
      'href',
      '/recipes/new1'
    );
  });

  it('shows the 409 message with a link when an edit collides with another recipe', async () => {
    const existingRecipe = {
      id: 'r1',
      title: 'Thukpa',
      description: '',
      cuisine: '',
      tags: [],
      difficulty: 'medium',
      prepTime: 10,
      cookTime: 20,
      servings: 2,
      imageUrl: 'https://example.com/thukpa.jpg',
      ingredients: [{ name: 'noodles', quantity: 200, unit: 'g' }],
      instructions: ['Boil'],
      nutrition: {},
    };
    mockedGet.mockResolvedValue({ data: { recipe: existingRecipe } });
    mockedPatch.mockRejectedValue({
      isAxiosError: true,
      response: {
        status: 409,
        data: {
          message: 'A recipe with this title already exists: Momo.',
          details: { existingRecipe: EXISTING_MOMO },
        },
      },
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter
          initialEntries={['/recipes/r1/edit']}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <Routes>
            <Route path="/recipes/:id/edit" element={<RecipeFormPage mode="edit" />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const user = userEvent.setup();

    await screen.findByDisplayValue('Thukpa');
    await user.click(screen.getByRole('button', { name: /send suggestion/i }));
    await user.click(await screen.findByRole('button', { name: /send to admin/i }));

    expect(
      await screen.findByText('A recipe with this title already exists: Momo.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View Momo' })).toHaveAttribute(
      'href',
      '/recipes/momo1'
    );
    await waitFor(() => expect(mockedPatch).toHaveBeenCalled());
  });

  it('sends a non-admin edit as a suggestion and confirms it went to the admin', async () => {
    const existingRecipe = {
      id: 'r1',
      title: 'Thukpa',
      description: '',
      cuisine: '',
      tags: [],
      difficulty: 'medium',
      prepTime: 10,
      cookTime: 20,
      servings: 2,
      imageUrl: 'https://example.com/thukpa.jpg',
      ingredients: [{ name: 'noodles', quantity: 200, unit: 'g' }],
      instructions: ['Boil'],
      nutrition: {},
    };
    mockedGet.mockResolvedValue({ data: { recipe: existingRecipe } });
    mockedPatch.mockResolvedValue({
      data: {
        success: true,
        suggestion: true,
        suggestionId: 'sugg9',
        message: 'Your edit was sent to the admin for review.',
        recipe: existingRecipe,
      },
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter
          initialEntries={['/recipes/r1/edit']}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <Routes>
            <Route path="/recipes/:id/edit" element={<RecipeFormPage mode="edit" />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const user = userEvent.setup();

    expect(
      await screen.findByRole('heading', { name: /suggest an edit/i })
    ).toBeInTheDocument();
    await screen.findByDisplayValue('Thukpa');
    await user.click(screen.getByRole('button', { name: /send suggestion/i }));
    await user.click(await screen.findByRole('button', { name: /send to admin/i }));

    expect(
      await screen.findByText(/your edit was sent to the admin for review/i)
    ).toBeInTheDocument();
    expect(mockedPatch).toHaveBeenCalledWith(
      '/recipes/r1',
      expect.objectContaining({ title: 'Thukpa' })
    );
  });
});
