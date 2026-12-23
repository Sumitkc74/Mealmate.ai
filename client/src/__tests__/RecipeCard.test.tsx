import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { MemoryRouter } from 'react-router-dom';
import { RecipeCard } from '@/components/recipes/RecipeCard';
import { resolveImageUrl } from '@/lib/api';
import type { Recipe } from '@/types';

const RENDER_API = 'https://mealmate-server-utnx.onrender.com/api';

function biryani(imageUrl?: string): Recipe {
  return {
    id: '6a29c8d0d2c5aa3d4148c341',
    slug: 'chicken-biryani',
    title: 'Chicken Biryani',
    ingredients: [{ name: 'chicken', quantity: 500, unit: 'g' }],
    instructions: ['Cook the rice.'],
    prepTime: 20,
    cookTime: 30,
    servings: 4,
    cuisine: 'indian',
    tags: [],
    difficulty: 'hard',
    imageUrl,
  };
}

describe('resolveImageUrl', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_API_URL', RENDER_API);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('resolves a server-relative image path against the API origin', () => {
    expect(resolveImageUrl('/static/recipe-images/5eca4d3496935b96a97668e7.jpg')).toBe(
      'https://mealmate-server-utnx.onrender.com/static/recipe-images/5eca4d3496935b96a97668e7.jpg',
    );
  });

  it('leaves absolute image URLs unchanged', () => {
    const remote = 'https://images.unsplash.com/photo-1645112411341-6c4fd023714a';
    expect(resolveImageUrl(remote)).toBe(remote);
  });

  it('returns undefined for a missing image URL', () => {
    expect(resolveImageUrl(undefined)).toBeUndefined();
    expect(resolveImageUrl(null)).toBeUndefined();
    expect(resolveImageUrl('')).toBeUndefined();
  });
});

describe('RecipeCard images', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_API_URL', RENDER_API);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('renders a server-hosted image from the API origin, not the site origin', () => {
    render(
      <MemoryRouter>
        <RecipeCard recipe={biryani('/static/recipe-images/5eca4d3496935b96a97668e7.jpg')} />
      </MemoryRouter>,
    );
    const img = screen.getByRole('img', { name: 'Chicken Biryani' });
    expect(img.getAttribute('src')).toBe(
      'https://mealmate-server-utnx.onrender.com/static/recipe-images/5eca4d3496935b96a97668e7.jpg',
    );
  });

  it('renders a remote image URL as-is', () => {
    render(
      <MemoryRouter>
        <RecipeCard recipe={biryani('https://images.unsplash.com/photo-1645112411341-6c4fd023714a')} />
      </MemoryRouter>,
    );
    const img = screen.getByRole('img', { name: 'Chicken Biryani' });
    expect(img.getAttribute('src')).toBe('https://images.unsplash.com/photo-1645112411341-6c4fd023714a');
  });

  it('shows the placeholder when the recipe has no image', () => {
    render(
      <MemoryRouter>
        <RecipeCard recipe={biryani(undefined)} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('img', { name: 'Chicken Biryani' })).not.toBeInTheDocument();
    expect(screen.getByText('Recipe preview')).toBeInTheDocument();
  });

  it('shows Wikimedia attribution for a recorded Wikimedia source', () => {
    render(
      <MemoryRouter>
        <RecipeCard recipe={{ ...biryani('/static/recipe-images/abc.jpg'), imageSource: 'wikimedia' }} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/Wikimedia Commons/)).toBeInTheDocument();
  });

  it('shows Pollinations attribution derived from the image URL', () => {
    render(
      <MemoryRouter>
        <RecipeCard recipe={biryani('https://image.pollinations.ai/prompt/a%20bowl%20of%20soup')} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/Pollinations\.AI/)).toBeInTheDocument();
  });

  it('shows no attribution for a user-provided image', () => {
    render(
      <MemoryRouter>
        <RecipeCard recipe={biryani('https://images.unsplash.com/photo-1645112411341-6c4fd023714a')} />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/Wikimedia|Pollinations|cached by MealMate/)).not.toBeInTheDocument();
  });
});

describe('RecipeCard tags, pantry match and add to meal plan', () => {
  it('hides a tag that just repeats the cuisine', () => {
    render(
      <MemoryRouter>
        <RecipeCard
          recipe={{ ...biryani(undefined), tags: ['Indian', 'spicy'] }}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByText('Indian')).not.toBeInTheDocument();
    expect(screen.getByText('spicy')).toBeInTheDocument();
    // The cuisine itself still shows once, in the meta line.
    expect(screen.getByText('indian')).toBeInTheDocument();
  });

  it('shows the pantry match percent and cookable state', () => {
    const recipe = {
      ...biryani(undefined),
      ingredients: [
        { name: 'chicken', quantity: 500, unit: 'g' },
        { name: 'rice', quantity: 300, unit: 'g' },
      ],
    };
    const { rerender } = render(
      <MemoryRouter>
        <RecipeCard recipe={recipe} pantry={[{ ingredient: 'chicken' }]} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/pantry match 50%/i)).toBeInTheDocument();
    expect(screen.queryByText(/cookable now/i)).not.toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <RecipeCard
          recipe={recipe}
          pantry={[{ ingredient: 'chicken' }, { ingredient: 'rice' }]}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/pantry match 100%/i)).toBeInTheDocument();
    expect(screen.getByText(/cookable now/i)).toBeInTheDocument();
  });

  it('adds the recipe to the guest meal plan from the card', async () => {
    useAuthStore.setState({ user: null });
    useGuestStore.setState({ mealPlans: [], allergies: [] });
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <RecipeCard recipe={biryani(undefined)} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.click(
      screen.getByRole('button', { name: /add chicken biryani to meal plan/i })
    );
    expect(
      screen.getByRole('dialog', { name: /add chicken biryani to meal plan/i })
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^add to plan$/i }));
    expect(await screen.findByText(/added to .* dinner/i)).toBeInTheDocument();
    const plans = useGuestStore.getState().mealPlans;
    expect(plans).toHaveLength(1);
    const titles = plans[0]!.days.flatMap((d) =>
      d.dinner.map((item) =>
        typeof item === 'string' ? item : item.title
      )
    );
    expect(titles).toEqual(['Chicken Biryani']);
  });
});
