import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NutritionPage } from '../pages/NutritionPage';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
vi.mock('@/components/nutrition/NutritionCharts', () => ({
  NutritionCharts: () => <div>chart</div>,
}));

const get = api.get as unknown as ReturnType<typeof vi.fn>;

const recipe = (id: string, calories: number) => ({
  id,
  title: id,
  prepTime: 5,
  cookTime: 5,
  servings: 2,
  nutrition: { calories, protein: 10, carbs: 10, fat: 5 },
});

// Today pinned to Wed Dec 23, 2026 (Mon Dec 21 week).
// Per-serving calories x portions cooked (default = servings, 2;
// Mon Dec 21 sets portions 1): Thu Dec 17: 1600, Mon Dec 21: 100,
// Wed Dec 23: 400, Mon Dec 28: 800.
const plans = [
  {
    id: 'prev',
    user: 'u1',
    weekStartDate: '2026-12-14',
    days: [{ day: 'Thursday', dinner: [recipe('old', 800)] }],
  },
  {
    id: 'curr',
    user: 'u1',
    weekStartDate: '2026-12-21',
    days: [
      {
        day: 'Monday',
        dinner: [recipe('mon', 100)],
        portions: { dinner: { mon: 1 } },
      },
      { day: 'Wednesday', dinner: [recipe('wed', 200)] },
    ],
  },
  {
    id: 'next',
    user: 'u1',
    weekStartDate: '2026-12-28',
    days: [{ day: 'Monday', dinner: [recipe('nextmon', 400)] }],
  },
];

function renderNutrition() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <NutritionPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('NutritionPage ranges', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 23, 12, 0, 0)); // Wed Dec 23, 2026 local noon
    get.mockReset();
    get.mockImplementation((url: string) => {
      if (url === '/mealplans') return Promise.resolve({ data: { items: plans } });
      return Promise.resolve({ data: { items: [] } });
    });
    useAuthStore.setState({
      user: {
        id: 'u1',
        name: 'Test',
        email: 't@x.com',
        role: 'user',
        pantry: [],
        dietaryPreferences: [],
        allergies: [],
      },
    });
    useGuestStore.setState({ mealPlans: [] });
  });

  afterEach(() => vi.useRealTimers());

  it('defaults to next 7 days and switches to this week / last 7 days', async () => {
    renderNutrition();
    // Next 7 (Dec 23–29): Wed 400 + next Mon 800.
    expect(await screen.findByText(/Seven-day total: 1200 kcal/)).toBeInTheDocument();
    expect(screen.getByText(/Each meal counts all the servings you plan to cook/)).toBeInTheDocument();
    expect(screen.getByText(/not per\s+person/)).toBeInTheDocument();
    expect(screen.getByText(/Totals are estimates/)).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'This week' }));
    // Mon Dec 21 – Sun Dec 27: 100 (portions 1) + 400.
    expect(await screen.findByText(/Seven-day total: 500 kcal/)).toBeInTheDocument();
    expect(screen.getByText('This week, Monday to Sunday.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Last 7 days' }));
    // Dec 17–23: 1600 + 100 + 400.
    expect(await screen.findByText(/Seven-day total: 2100 kcal/)).toBeInTheDocument();
    expect(screen.getByText('The last seven days, ending today.')).toBeInTheDocument();
  });
  it('names recipes missing nutrition and shows kcal/g units', async () => {
    const incompletePlans = [
      {
        id: 'curr',
        user: 'u1',
        weekStartDate: '2026-12-21',
        days: [
          {
            day: 'Wednesday',
            dinner: [
              {
                id: 'partial',
                title: 'Partial Stew',
                prepTime: 5,
                cookTime: 5,
                servings: 2,
                nutrition: { calories: 300, carbs: 20 },
              },
              {
                id: 'none',
                title: 'Mystery Soup',
                prepTime: 5,
                cookTime: 5,
                servings: 1,
              },
            ],
          },
        ],
      },
    ];
    get.mockImplementation((url: string) => {
      if (url === '/mealplans')
        return Promise.resolve({ data: { items: incompletePlans } });
      return Promise.resolve({ data: { items: [] } });
    });
    renderNutrition();
    expect(
      await screen.findByText(/totals are incomplete/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Partial Stew \(Wednesday dinner\) — missing protein, fat/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Mystery Soup \(Wednesday dinner\) — missing calories, protein, carbs, fat/
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/totals and averages above may be lower/i)
    ).toBeInTheDocument();
    // Units explicit in the daily table headers and cells.
    expect(screen.getByText('Calories (kcal)')).toBeInTheDocument();
    expect(screen.getByText('Protein (g)')).toBeInTheDocument();
    expect(screen.getByText('600 kcal')).toBeInTheDocument();
    expect(screen.getByText(/incomplete — 2 meals missing nutrition/i)).toBeInTheDocument();
  });
});
