import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PlannerPage } from '../pages/PlannerPage';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { api } from '@/lib/api';
import type { Recipe } from '@/types';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

// Pinned "today" (Mon Dec 21, 2026) and its stored week. Describe-level
// fixtures are evaluated at collection time, before beforeEach installs
// fake timers, so deriving the week from the real clock made them drift
// to the next week in CI (UTC) while today stayed pinned — 10 failures.
const PINNED_WEEK_ISO = '2026-12-21';

const get = api.get as unknown as ReturnType<typeof vi.fn>;
const post = api.post as unknown as ReturnType<typeof vi.fn>;
const patch = api.patch as unknown as ReturnType<typeof vi.fn>;

function renderPlanner() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter
        initialEntries={['/planner']}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <Routes>
          <Route path="/planner" element={<PlannerPage />} />
          <Route path="/grocery/:id" element={<div>Grocery page</div>} />
          <Route path="/login" element={<div>Login page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('PlannerPage', () => {
  beforeEach(() => {
    // Pin "today" to a Monday: these tests add/remove in Monday boxes, and
    // past days are view-only, so on Tue–Sun (or Monday evening UTC in CI)
    // the + Add / remove buttons correctly disappear and the tests fail.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 21, 12, 0, 0)); // Mon Dec 21, 2026, local noon
    localStorage.clear();
    get.mockReset();
    post.mockReset();
    patch.mockReset();
    patch.mockResolvedValue({ data: { plan: { id: 'p1', days: [] } } });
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
    useGuestStore.setState({ recipes: [], mealPlans: [], pantry: [], groceryLists: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows empty slots when there is no plan for the current week', async () => {
    get.mockImplementation((url: string) => {
      if (url === '/mealplans') return Promise.resolve({ data: { items: [] } });
      return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 12 } });
    });

    renderPlanner();
    // Boxes are always visible; no plan means all 28 are empty (7 days × 4 boxes)
    const slots = await screen.findAllByTestId(/^slot-/);
    expect(slots).toHaveLength(28);
    // No "Create week plan" button should appear
    expect(screen.queryByRole('heading', { name: /no plan for this week yet/i })).not.toBeInTheDocument();
  });

  it('shows a short first-time hint under the planner heading', async () => {
    get.mockImplementation((url: string) => {
      if (url === '/mealplans') return Promise.resolve({ data: { items: [] } });
      return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 12 } });
    });

    renderPlanner();

    expect(
      await screen.findByText(/start with one meal/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/make your grocery list from the meals you picked/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /dismiss hint/i })
    ).toBeInTheDocument();
  });

  it('renders 7 days × 4 box grid when a plan exists', async () => {
    const weekIso = PINNED_WEEK_ISO;
    const plan = {
      id: 'p1',
      user: 'u1',
      weekStartDate: weekIso,
      days: [
        { day: 'Monday', breakfast: { id: 'r1', title: 'Pancakes', prepTime: 5, cookTime: 5, servings: 2 } },
        { day: 'Tuesday' },
        { day: 'Wednesday' },
        { day: 'Thursday' },
        { day: 'Friday' },
        { day: 'Saturday' },
        { day: 'Sunday' },
      ],
    };
    get.mockImplementation((url: string) => {
      if (url === '/mealplans') return Promise.resolve({ data: { items: [plan] } });
      if (url.startsWith('/mealplans/')) return Promise.resolve({ data: { plan } });
      return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
    });

    renderPlanner();
    expect(await screen.findByText('Pancakes')).toBeInTheDocument();
    // 28 boxes (7 days × breakfast/lunch/dinner/snacks; no drinks box)
    const slots = await screen.findAllByTestId(/^slot-/);
    expect(slots).toHaveLength(28);
    expect(screen.queryByTestId('slot-Monday-drinks')).not.toBeInTheDocument();
    expect(screen.getByTestId('slot-Monday-snacks')).toBeInTheDocument();
  });

  it('removes one recipe from a box when its × is clicked, keeping the other', async () => {
    const weekIso = PINNED_WEEK_ISO;
    const plan = {
      id: 'p1',
      user: 'u1',
      weekStartDate: weekIso,
      days: [
        {
          day: 'Monday',
          dinner: [
            { id: 'r1', title: 'Pasta', prepTime: 5, cookTime: 10, servings: 2 },
            { id: 'r2', title: 'Salad', prepTime: 5, cookTime: 0, servings: 2 },
          ],
        },
      ],
    };
    get.mockImplementation((url: string) => {
      if (url === '/mealplans') return Promise.resolve({ data: { items: [plan] } });
      if (url.startsWith('/mealplans/')) return Promise.resolve({ data: { plan } });
      return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
    });
    patch.mockResolvedValue({
      data: { plan: { ...plan, days: [{ day: 'Monday', dinner: ['r2'] }] } },
    });

    renderPlanner();
    expect(await screen.findByText('Pasta')).toBeInTheDocument();
    expect(screen.getByText('Salad')).toBeInTheDocument();
    const removeBtn = await screen.findByRole('button', {
      name: /remove pasta from dinner on monday/i,
    });
    await userEvent.setup().click(removeBtn);

    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith(
        '/mealplans/p1',
        {
          days: expect.arrayContaining([
            expect.objectContaining({ day: 'Monday', dinner: ['r2'] }),
          ]),
        },
        undefined
      );
    });
  });

  it('stepper sets servings to cook and saves portions with the days', async () => {
    const weekIso = PINNED_WEEK_ISO;
    const plan = {
      id: 'p1',
      user: 'u1',
      weekStartDate: weekIso,
      version: 3,
      days: [
        {
          day: 'Monday',
          dinner: [{ id: 'r1', title: 'Pasta', prepTime: 5, cookTime: 10, servings: 2 }],
        },
      ],
    };
    get.mockImplementation((url: string) => {
      if (url === '/mealplans') return Promise.resolve({ data: { items: [plan] } });
      if (url.startsWith('/mealplans/')) return Promise.resolve({ data: { plan } });
      return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
    });
    renderPlanner();
    // Default = recipe servings.
    expect(await screen.findByText('2 servings')).toBeInTheDocument();
    await userEvent.setup().click(
      screen.getByRole('button', { name: /cook more servings of pasta/i })
    );
    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith(
        '/mealplans/p1',
        {
          days: expect.arrayContaining([
            expect.objectContaining({
              day: 'Monday',
              dinner: ['r1'],
              portions: { dinner: { r1: 3 } },
            }),
          ]),
        },
        { headers: { 'If-Match': '3' } }
      );
    });
  });

  it('guest stepper stores portions in the local plan', async () => {
    useAuthStore.setState({ user: null });
    const weekIso = PINNED_WEEK_ISO;
    const recipe = {
      id: 'guest-r1',
      slug: 'stew',
      title: 'Stew',
      ingredients: [],
      instructions: [],
      prepTime: 5,
      cookTime: 10,
      servings: 4,
      tags: [],
      difficulty: 'easy',
    } as unknown as Recipe;
    useGuestStore.setState({
      recipes: [recipe],
      mealPlans: [
        {
          id: 'guest-p1',
          user: 'guest',
          weekStartDate: weekIso,
          days: [{ day: 'Monday', breakfast: [], lunch: [], dinner: [recipe], drinks: [], snacks: [] }],
        },
      ] as never,
      pantry: [],
      groceryLists: [],
    });
    get.mockImplementation(() =>
      Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } })
    );
    renderPlanner();
    expect(await screen.findByText('4 servings')).toBeInTheDocument();
    await userEvent.setup().click(
      screen.getByRole('button', { name: /cook fewer servings of stew/i })
    );
    await waitFor(() => {
      const monday = useGuestStore
        .getState()
        .mealPlans[0]?.days.find((d) => d.day === 'Monday');
      expect(monday?.portions).toEqual({ dinner: { 'guest-r1': 3 } });
    });
    expect(await screen.findByText('3 servings')).toBeInTheDocument();
  });

  it('lets guests browse the grid and sends them to sign in to generate a week', async () => {
    useAuthStore.setState({ user: null });
    get.mockImplementation((url: string) => {
      if (url === '/ai/capabilities') {
        return Promise.resolve({
          data: {
            success: true,
            llm: { provider: 'gemini', model: 'gemini-1.5-flash', available: true },
            features: {
              recommend: true,
              similar: true,
              plan_week: true,
              chat: true,
              pantry_parse: true,
            },
          },
        });
      }
      return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 12 } });
    });

    renderPlanner();
    expect(await screen.findByText(/trying MealMate as a guest/i)).toBeInTheDocument();
    const slots = await screen.findAllByTestId(/^slot-/);
    expect(slots).toHaveLength(28);
    expect(get).not.toHaveBeenCalledWith('/mealplans', expect.anything());

    const generateBtn = await screen.findByRole('button', { name: /generate plan/i });
    await userEvent.setup().click(generateBtn);
    expect(await screen.findByText('Login page')).toBeInTheDocument();
  });

  it('still shows guests the Generate button when the AI service is offline', async () => {
    useAuthStore.setState({ user: null });
    get.mockImplementation((url: string) => {
      if (url === '/ai/capabilities') {
        return Promise.reject(new Error('service down'));
      }
      return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 12 } });
    });

    renderPlanner();
    expect(await screen.findByText(/trying MealMate as a guest/i)).toBeInTheDocument();
    // A guest click only ever navigates to login, so the button must render
    // even though the AI service is unreachable (no "AI planner offline" wall).
    const generateBtn = await screen.findByRole('button', { name: /generate plan/i });
    await userEvent.setup().click(generateBtn);
    expect(await screen.findByText('Login page')).toBeInTheDocument();
  });

  it('groups planner controls into Fill with AI and Use this plan', async () => {
    get.mockImplementation((url: string) => {
      if (url === '/ai/capabilities') {
        return Promise.resolve({
          data: {
            success: true,
            llm: { provider: 'gemini', model: 'gemini-1.5-flash', available: true },
            features: {
              recommend: true,
              similar: true,
              plan_week: true,
              chat: true,
              pantry_parse: true,
            },
          },
        });
      }
      if (url === '/mealplans') return Promise.resolve({ data: { items: [] } });
      return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
    });

    renderPlanner();

    const fillGroup = await screen.findByRole('group', { name: /fill with AI/i });
    expect(within(fillGroup).getByLabelText(/priority/i)).toBeInTheDocument();
    expect(
      within(fillGroup).queryByLabelText(/ai picks the meals/i)
    ).not.toBeInTheDocument();
    expect(
      await within(fillGroup).findByRole('button', { name: /generate plan/i })
    ).toBeInTheDocument();
    expect(
      within(fillGroup).queryByRole('button', { name: /generate grocery list/i })
    ).not.toBeInTheDocument();

    const useGroup = screen.getByRole('group', { name: /use this plan/i });
    expect(
      within(useGroup).getByRole('button', { name: /generate grocery list/i })
    ).toBeInTheDocument();
    expect(
      within(useGroup).getByRole('button', { name: /download weekly meal plan as pdf/i })
    ).toBeInTheDocument();

    // Use this plan sits below the week calendar, not in the top controls card.
    const topCard = screen.getByLabelText(/week progress and actions/i);
    expect(topCard.contains(useGroup)).toBe(false);
    const weekHeading = screen.getByRole('heading', { name: /7 days:/i });
    expect(
      weekHeading.compareDocumentPosition(useGroup) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    // Week navigation stays only at the top of the calendar card.
    expect(screen.getAllByRole('button', { name: /previous 7 days/i })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /next 7 days/i })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /^today$/i })).toHaveLength(1);
    expect(
      within(useGroup).queryByRole('button', { name: /next 7 days/i })
    ).not.toBeInTheDocument();

    // Grocery/PDF pills sit bottom-right of the planner card.
    const pillRow = within(useGroup)
      .getByRole('button', { name: /generate grocery list/i })
      .closest('div');
    expect(pillRow?.className).toContain('ml-auto');
    expect(pillRow?.className).toContain('justify-end');
    expect(
      within(useGroup).getByRole('button', { name: /generate grocery list/i })
        .className
    ).toContain('rounded-full');
    expect(
      within(useGroup).getByRole('button', {
        name: /download weekly meal plan as pdf/i,
      }).className
    ).toContain('rounded-full');
  });

  describe('sustainability panel', () => {
    const weekIso = PINNED_WEEK_ISO;
    const pancakes = {
      id: 'r1',
      slug: 'pancakes',
      title: 'Pancakes',
      ingredients: [{ name: 'flour' }, { name: 'milk' }, { name: 'egg' }],
      prepTime: 5,
      cookTime: 5,
      servings: 2,
    };
    const pasta = {
      id: 'r2',
      slug: 'pasta',
      title: 'Pasta',
      ingredients: [{ name: 'pasta' }, { name: 'tomato' }],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
    };
    const footprints = {
      data: {
        success: true,
        footprints: [
          { recipe_id: 'r1', title: 'Pancakes', co2_kg: 1.0, cost_usd: 2.5, eco_score: 0.8, categories: [], breakdown: [] },
          { recipe_id: 'r2', title: 'Pasta', co2_kg: 2.0, cost_usd: 4.0, eco_score: 0.6, categories: [], breakdown: [] },
        ],
      },
    };

    function mockGets(plan: unknown) {
      get.mockImplementation((url: string) => {
        if (url === '/ai/capabilities') {
          return Promise.resolve({
            data: {
              success: true,
              llm: { provider: 'gemini', model: 'gemini-1.5-flash', available: true },
              features: { recommend: true, similar: true, plan_week: true, chat: true, pantry_parse: true },
            },
          });
        }
        if (url === '/mealplans') {
          return Promise.resolve({ data: { items: plan ? [plan] : [] } });
        }
        if (url.startsWith('/mealplans/')) return Promise.resolve({ data: { plan } });
        return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
      });
    }

    it('always shows, with an empty state when nothing is planned', async () => {
      mockGets(null);
      renderPlanner();
      expect(
        await screen.findByRole('heading', { name: /sustainability/i })
      ).toBeInTheDocument();
      expect(
        await screen.findByText(/nothing planned yet\. add meals to see the estimated climate impact/i)
      ).toBeInTheDocument();
      expect(post).not.toHaveBeenCalledWith(
        '/ai/recipes/footprint/batch',
        expect.anything(),
        expect.anything()
      );
    });

    it('shows values from the saved plan without a Generate response', async () => {
      const plan = {
        id: 'p1',
        user: 'u1',
        weekStartDate: weekIso,
        days: [
          { day: 'Monday', breakfast: pancakes, dinner: pasta },
          { day: 'Tuesday', dinner: pancakes },
          { day: 'Wednesday' },
          { day: 'Thursday' },
          { day: 'Friday' },
          { day: 'Saturday' },
          { day: 'Sunday' },
        ],
      };
      mockGets(plan);
      post.mockImplementation((url: string) => {
        if (url === '/ai/recipes/footprint/batch') return Promise.resolve(footprints);
        return Promise.resolve({ data: {} });
      });

      renderPlanner();
      // Pancakes twice + pasta once: 1+2+1 kg, $2.50+$4+$2.50, eco avg 73%.
      expect(await screen.findByText('4.0 kg')).toBeInTheDocument();
      expect(screen.getByText('$9.00')).toBeInTheDocument();
      expect(screen.getByText('73%')).toBeInTheDocument();
      expect(screen.getByText('3 meals')).toBeInTheDocument();
      // Daily breakdown: Monday 3.0 kg / $6.50, Tuesday 1.0 kg / $2.50.
      expect(screen.getByText(/3\.0 kg CO₂ · \$6\.50/)).toBeInTheDocument();
      expect(screen.getByText(/1\.0 kg CO₂ · \$2\.50/)).toBeInTheDocument();
      // One batch request with each unique recipe's ingredient amounts
      // (none written here) plus servings/portions for scaling.
      expect(post).toHaveBeenCalledWith(
        '/ai/recipes/footprint/batch',
        {
          recipes: [
            {
              recipe_id: 'r1',
              title: 'Pancakes',
              ingredients: [{ name: 'flour' }, { name: 'milk' }, { name: 'egg' }],
              servings: 2,
              portions: 2,
            },
            {
              recipe_id: 'r2',
              title: 'Pasta',
              ingredients: [{ name: 'pasta' }, { name: 'tomato' }],
              servings: 2,
              portions: 2,
            },
          ],
        },
        expect.anything()
      );
    });

    it('keys sustainability history by the displayed range start, not Monday', async () => {
      // Wednesday Dec 23, 2026: the planner shows Dec 23-29, so the
      // history snapshot is labelled from Dec 23, not Monday Dec 21.
      vi.setSystemTime(new Date(2026, 11, 23, 12, 0, 0));
      localStorage.clear();
      const plan = {
        id: 'p1',
        user: 'u1',
        weekStartDate: weekIso,
        days: [
          { day: 'Monday' },
          { day: 'Tuesday' },
          { day: 'Wednesday', dinner: pancakes },
          { day: 'Thursday' },
          { day: 'Friday' },
          { day: 'Saturday' },
          { day: 'Sunday' },
        ],
      };
      mockGets(plan);
      post.mockImplementation((url: string) => {
        if (url === '/ai/recipes/footprint/batch') return Promise.resolve(footprints);
        return Promise.resolve({ data: {} });
      });
      renderPlanner();
      expect(await screen.findByText(/From Dec 23/)).toBeInTheDocument();
      expect(screen.getByText(/· shown/)).toBeInTheDocument();
      const history = JSON.parse(
        localStorage.getItem('mealmate.sustainabilityHistory.v1') ?? '[]'
      ) as { week: string }[];
      expect(history.map((h) => h.week)).toEqual(['2026-12-23']);
    });

    it('shows values for a guest plan too', async () => {
      useAuthStore.setState({ user: null });
      useGuestStore.setState({
        recipes: [],
        pantry: [],
        groceryLists: [],
        mealPlans: [
          {
            id: 'g1',
            user: 'guest',
            weekStartDate: weekIso,
            days: [
              {
                day: 'Monday' as const,
                breakfast: [pancakes as unknown as Recipe],
                lunch: [],
                dinner: [],
                drinks: [],
                snacks: [],
              },
              ...(['Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const).map(
                (day) => ({ day, breakfast: [], lunch: [], dinner: [], drinks: [], snacks: [] })
              ),
            ],
          },
        ],
      });
      mockGets(null);
      post.mockImplementation((url: string) => {
        if (url === '/ai/recipes/footprint/batch') return Promise.resolve(footprints);
        return Promise.resolve({ data: {} });
      });

      renderPlanner();
      expect(await screen.findByText('1.0 kg')).toBeInTheDocument();
      expect(screen.getByText('$2.50')).toBeInTheDocument();
      expect(screen.getByText('1 meal')).toBeInTheDocument();
    });

    it('still shows after Generate plan fills the plan', async () => {
      const emptyPlan = {
        id: 'p1',
        user: 'u1',
        weekStartDate: weekIso,
        days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(
          (day) => ({ day })
        ),
      };
      const filledPlan = {
        ...emptyPlan,
        days: emptyPlan.days.map((d) =>
          d.day === 'Monday' ? { day: 'Monday', dinner: pancakes } : d
        ),
      };
      let currentPlan: unknown = emptyPlan;
      get.mockImplementation((url: string) => {
        if (url === '/ai/capabilities') {
          return Promise.resolve({
            data: {
              success: true,
              llm: { provider: 'gemini', model: 'gemini-1.5-flash', available: true },
              features: { recommend: true, similar: true, plan_week: true, chat: true, pantry_parse: true },
            },
          });
        }
        if (url === '/mealplans') return Promise.resolve({ data: { items: [currentPlan] } });
        if (url.startsWith('/mealplans/')) {
          return Promise.resolve({ data: { plan: currentPlan } });
        }
        return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
      });
      post.mockImplementation((url: string) => {
        if (url === '/ai/plan/week') {
          return Promise.resolve({
            data: {
              success: true,
              strategy: 'heuristic',
              objective: 'balanced',
              days: [
                {
                  // AI service sends lowercase day names.
                  day: 'monday',
                  meals: [
                    { slot: 'dinner', recipe_id: 'pancakes', title: 'Pancakes', tags: [], _id: 'r1' },
                  ],
                },
              ],
              sustainability: { co2_kg: 1.0, cost_usd: 2.5, eco_score: 0.8, meals: 1 },
            },
          });
        }
        if (url === '/ai/recipes/footprint/batch') return Promise.resolve(footprints);
        return Promise.resolve({ data: {} });
      });
      patch.mockImplementation((url: string) => {
        if (url === '/mealplans/p1') {
          currentPlan = filledPlan;
          return Promise.resolve({ data: { plan: filledPlan } });
        }
        return Promise.resolve({ data: {} });
      });

      renderPlanner();
      expect(
        await screen.findByText(/nothing planned yet/i)
      ).toBeInTheDocument();
      const user = userEvent.setup();
      await user.click(
        await screen.findByRole('button', { name: /generate plan/i })
      );
      // Picks are previewed first; nothing is saved until applied.
      expect(await screen.findByText(/check these picks first/i)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /add these meals/i }));
      expect(await screen.findByText(/filled 1 meal\b/i)).toBeInTheDocument();
      expect(await screen.findByText('1.0 kg')).toBeInTheDocument();
      expect(screen.getByText('$2.50')).toBeInTheDocument();
      expect(screen.queryByText(/nothing planned yet/i)).not.toBeInTheDocument();
    });
  });

  describe('manual add allergy warn-and-confirm', () => {
    const weekIso = PINNED_WEEK_ISO;
    const emptyPlan = {
      id: 'p1',
      user: 'u1',
      weekStartDate: weekIso,
      days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(
        (day) => ({ day })
      ),
    };
    const pancakes = {
      id: 'r1',
      title: 'Fluffy Pancakes',
      slug: 'fluffy-pancakes',
      ingredients: [
        { name: 'flour' },
        { name: 'milk' },
        { name: 'egg' },
        { name: 'butter' },
        { name: 'sugar' },
      ],
      instructions: ['Mix and cook.'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      tags: [],
      difficulty: 'easy',
    };
    const stirFry = {
      id: 'r2',
      title: 'Veggie Stir Fry',
      slug: 'veggie-stir-fry',
      ingredients: [{ name: 'rice' }, { name: 'tomato' }, { name: 'garlic' }],
      instructions: ['Stir and fry.'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      tags: [],
      difficulty: 'easy',
    };

    function mockPlannerGets(picked: typeof pancakes | typeof stirFry) {
      get.mockImplementation((url: string) => {
        if (url === '/mealplans') return Promise.resolve({ data: { items: [emptyPlan] } });
        if (url.startsWith('/mealplans/')) return Promise.resolve({ data: { plan: emptyPlan } });
        if (url === `/recipes/${picked.id}`) return Promise.resolve({ data: { recipe: picked } });
        if (url === '/recipes') {
          return Promise.resolve({
            data: { items: [picked], total: 1, pages: 1, page: 1, limit: 20 },
          });
        }
        return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
      });
      patch.mockResolvedValue({ data: { plan: emptyPlan } });
    }

    function setAllergies(allergies: string[]) {
      useAuthStore.setState({
        user: {
          id: 'u1',
          name: 'Test',
          email: 't@x.com',
          role: 'user',
          pantry: [],
          dietaryPreferences: [],
          allergies,
        },
      });
    }

    async function pickRecipeFromSlot(title: RegExp) {
      const user = userEvent.setup();
      renderPlanner();
      await screen.findAllByTestId(/^slot-/);
      const slot = screen.getByTestId('slot-Monday-breakfast');
      await user.click(within(slot).getByRole('button', { name: '+ Add' }));
      // Scope to the picker dialog: the recipe drawer also has a button
      // named after the recipe (the details popup), so a page-wide query
      // would match two buttons.
      const picker = screen.getByRole('dialog', { name: /pick a recipe/i });
      const pickBtn = await within(picker).findByRole('button', { name: title });
      await user.click(pickBtn);
      return user;
    }

    it('shows the allergy warning and does NOT add the recipe when cancelled', async () => {
      setAllergies(['dairy']);
      mockPlannerGets(pancakes);
      const user = await pickRecipeFromSlot(/fluffy pancakes/i);

      const dialog = await screen.findByRole('dialog', { name: /allergy warning/i });
      expect(dialog).toHaveTextContent(/contains milk/i);
      expect(dialog).toHaveTextContent(/dairy allergy/i);
      // Nothing has been written to the plan yet.
      expect(patch).not.toHaveBeenCalled();

      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: /allergy warning/i })).not.toBeInTheDocument();
      });
      // Cancelling leaves the box untouched — no save call at all.
      expect(patch).not.toHaveBeenCalled();
    });

    it('adds the recipe when the warning is confirmed', async () => {
      setAllergies(['dairy']);
      mockPlannerGets(pancakes);
      const user = await pickRecipeFromSlot(/fluffy pancakes/i);

      const dialog = await screen.findByRole('dialog', { name: /allergy warning/i });
      await user.click(within(dialog).getByRole('button', { name: 'Add anyway' }));

      await waitFor(() => {
        expect(patch).toHaveBeenCalledWith(
          '/mealplans/p1',
          {
            days: expect.arrayContaining([
              expect.objectContaining({ day: 'Monday', breakfast: ['r1'] }),
            ]),
          },
          undefined
        );
      });
    });

    it('adds a safe recipe with no warning', async () => {
      setAllergies(['dairy']);
      mockPlannerGets(stirFry);
      await pickRecipeFromSlot(/veggie stir fry/i);

      await waitFor(() => {
        expect(patch).toHaveBeenCalledWith(
          '/mealplans/p1',
          {
            days: expect.arrayContaining([
              expect.objectContaining({ day: 'Monday', breakfast: ['r2'] }),
            ]),
          },
          undefined
        );
      });
      expect(screen.queryByRole('dialog', { name: /allergy warning/i })).not.toBeInTheDocument();
    });
  });

  describe('planner layout and recipe details', () => {
    const weekIso = PINNED_WEEK_ISO;
    const emptyPlan = {
      id: 'p1',
      user: 'u1',
      weekStartDate: weekIso,
      days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(
        (day) => ({ day })
      ),
    };
    const tomatoSoup = {
      id: 'r9',
      title: 'Tomato Soup',
      slug: 'tomato-soup',
      description: 'A warm classic.',
      ingredients: [{ name: 'tomatoes', quantity: 4, unit: 'pcs' }],
      instructions: ['Chop the tomatoes.', 'Simmer for 20 minutes.'],
      prepTime: 10,
      cookTime: 20,
      servings: 4,
      tags: [],
      difficulty: 'easy',
    };

    function mockLayoutGets() {
      get.mockImplementation((url: string) => {
        if (url === '/mealplans') return Promise.resolve({ data: { items: [emptyPlan] } });
        if (url.startsWith('/mealplans/')) return Promise.resolve({ data: { plan: emptyPlan } });
        if (url === '/recipes') {
          return Promise.resolve({
            data: { items: [tomatoSoup], total: 1, pages: 1, page: 1, limit: 25 },
          });
        }
        return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
      });
    }

    it('shows the week date on top of the calendar, above the day grid', async () => {
      mockLayoutGets();
      renderPlanner();
      const heading = await screen.findByRole('heading', { name: /7 days:/i });
      // The slots render once the plan loads — wait for them first.
      await screen.findAllByTestId(/^slot-/);
      const firstSlot = screen.getByTestId('slot-Monday-breakfast');
      // The date heading comes before the calendar grid in the document.
      expect(
        heading.compareDocumentPosition(firstSlot) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      // The week navigation lives with the date, not in the page header.
      expect(
        screen.getAllByRole('button', { name: /previous 7 days/i })[0]
      ).toBeInTheDocument();
      expect(
        screen.getAllByRole('button', { name: /next 7 days/i })[0]
      ).toBeInTheDocument();
    });

    it('keeps the recipe list scrollable inside a same-height sidebar beside the planner', async () => {
      mockLayoutGets();
      renderPlanner();
      const list = await screen.findByTestId('recipe-library-list');
      expect(list).toHaveClass('overflow-y-auto');
      // The list flexes and scrolls inside the sidebar card. The card
      // stretches to the planner card's height (h-full in the stretched
      // grid row), so Sunday stays reachable while dragging.
      expect(list).toHaveClass('min-h-0');
      expect(list).toHaveClass('flex-1');
      const card = list.closest('aside');
      expect(card).toHaveClass('h-full');
      expect(card).toHaveClass('min-h-0');
    });

    it('fits all 4 meal columns in the card on desktop without horizontal scroll', async () => {
      mockLayoutGets();
      const { container } = renderPlanner();
      await screen.findByTestId('slot-Monday-breakfast');
      const grid = container.querySelector(
        '.lg\\:grid-cols-\\[88px_repeat\\(4\\,minmax\\(0\\,1fr\\)\\)\\]'
      );
      expect(grid).not.toBeNull();
      expect(grid).toHaveClass('lg:min-w-0');
      // Phones fit all 4 meal columns without horizontal scroll
      // (narrow day column); the 640px minimum only applies from sm up.
      expect(grid).toHaveClass('grid-cols-2');
      expect(grid).toHaveClass('sm:min-w-[640px]');
      expect(grid).not.toHaveClass('min-w-[640px]');
      expect(grid?.parentElement).toHaveClass('lg:overflow-visible');
    });

    it('opens a recipe in a details popup when clicked, and closes it', async () => {
      mockLayoutGets();
      const user = userEvent.setup();
      renderPlanner();
      const viewBtn = await screen.findByRole('button', {
        name: /View details for Tomato Soup/i,
      });
      await user.click(viewBtn);
      const dialog = await screen.findByRole('dialog', {
        name: /Recipe details: Tomato Soup/i,
      });
      expect(dialog).toHaveTextContent('Chop the tomatoes.');
      expect(dialog).toHaveTextContent('4 pcs tomatoes');
      await user.click(
        within(dialog).getByRole('button', { name: 'Close recipe details' })
      );
      await waitFor(() => {
        expect(
          screen.queryByRole('dialog', { name: /Recipe details: Tomato Soup/i })
        ).not.toBeInTheDocument();
      });
    });
  });

  describe('guest manual add allergy warn-and-confirm', () => {
    const pancakes: Recipe = {
      id: 'r1',
      slug: 'fluffy-pancakes',
      title: 'Fluffy Pancakes',
      ingredients: [
        { name: 'flour' },
        { name: 'milk' },
        { name: 'egg' },
        { name: 'butter' },
        { name: 'sugar' },
      ],
      instructions: ['Mix and cook.'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      tags: [],
      difficulty: 'easy',
    };
    const stirFry: Recipe = {
      id: 'r2',
      slug: 'veggie-stir-fry',
      title: 'Veggie Stir Fry',
      ingredients: [{ name: 'rice' }, { name: 'tomato' }, { name: 'garlic' }],
      instructions: ['Stir and fry.'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      tags: [],
      difficulty: 'easy',
    };

    function seedGuest(allergies: string[], recipes: Recipe[]) {
      useAuthStore.setState({ user: null });
      useGuestStore.setState({
        allergies,
        recipes,
        mealPlans: [],
        pantry: [],
        groceryLists: [],
      });
      get.mockImplementation((url: string) => {
        if (url === '/ai/capabilities') {
          return Promise.resolve({
            data: {
              success: true,
              llm: { provider: 'gemini', model: 'gemini-1.5-flash', available: true },
              features: { recommend: true, similar: true, plan_week: true, chat: true, pantry_parse: true },
            },
          });
        }
        return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
      });
    }

    async function pickGuestRecipe(title: RegExp) {
      const user = userEvent.setup();
      renderPlanner();
      await screen.findAllByTestId(/^slot-/);
      const slot = screen.getByTestId('slot-Monday-breakfast');
      await user.click(within(slot).getByRole('button', { name: '+ Add' }));
      // Scope to the picker dialog — see pickRecipeFromSlot above.
      const picker = screen.getByRole('dialog', { name: /pick a recipe/i });
      const pickBtn = await within(picker).findByRole('button', { name: title });
      await user.click(pickBtn);
      return user;
    }

    function guestMondayBreakfast() {
      const plans = useGuestStore.getState().mealPlans;
      const monday = plans[0]?.days.find((d) => d.day === 'Monday');
      const first = monday?.breakfast[0];
      return first && typeof first === 'object' ? first.title : undefined;
    }

    it('warns a guest with a dairy allergy and does NOT add the recipe when cancelled', async () => {
      seedGuest(['dairy'], [pancakes]);
      const user = await pickGuestRecipe(/fluffy pancakes/i);

      const dialog = await screen.findByRole('dialog', { name: /allergy warning/i });
      expect(dialog).toHaveTextContent(/contains milk/i);
      expect(dialog).toHaveTextContent(/dairy allergy/i);

      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: /allergy warning/i })).not.toBeInTheDocument();
      });
      // Cancelling leaves the guest plan untouched — no plan was created.
      expect(useGuestStore.getState().mealPlans).toHaveLength(0);
      expect(post).not.toHaveBeenCalled();
    });

    it('adds the recipe to the guest plan when the warning is confirmed', async () => {
      seedGuest(['dairy'], [pancakes]);
      const user = await pickGuestRecipe(/fluffy pancakes/i);

      const dialog = await screen.findByRole('dialog', { name: /allergy warning/i });
      await user.click(within(dialog).getByRole('button', { name: 'Add anyway' }));

      await waitFor(() => {
        expect(guestMondayBreakfast()).toBe('Fluffy Pancakes');
      });
      // No plan write hits the API (footprint scoring aside).
      expect(
        post.mock.calls.every(([url]) => url === '/ai/recipes/footprint/batch')
      ).toBe(true);
    });

    it('adds a safe recipe to the guest plan with no warning', async () => {
      seedGuest(['dairy'], [stirFry]);
      await pickGuestRecipe(/veggie stir fry/i);

      await waitFor(() => {
        expect(guestMondayBreakfast()).toBe('Veggie Stir Fry');
      });
      expect(screen.queryByRole('dialog', { name: /allergy warning/i })).not.toBeInTheDocument();
      expect(
        post.mock.calls.every(([url]) => url === '/ai/recipes/footprint/batch')
      ).toBe(true);
    });
  });

  describe('multi-item boxes', () => {
    const weekIso = PINNED_WEEK_ISO;
    const pasta = {
      id: 'r1',
      title: 'Pasta',
      slug: 'pasta',
      ingredients: [{ name: 'pasta' }],
      instructions: ['Cook.'],
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      tags: [],
      difficulty: 'easy',
    };

    function mockPlanGets(plan: unknown, picked: unknown = pasta) {
      get.mockImplementation((url: string) => {
        if (url === '/mealplans') return Promise.resolve({ data: { items: [plan] } });
        if (url.startsWith('/mealplans/')) return Promise.resolve({ data: { plan } });
        if (url === '/recipes') {
          return Promise.resolve({
            data: { items: [picked], total: 1, pages: 1, page: 1, limit: 25 },
          });
        }
        return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
      });
    }

    it('shows a plain message and does not save when the recipe is already in the box', async () => {
      const plan = {
        id: 'p1',
        user: 'u1',
        weekStartDate: weekIso,
        days: [{ day: 'Monday', dinner: [pasta] }],
      };
      mockPlanGets(plan);
      const user = userEvent.setup();
      renderPlanner();
      const slot = await screen.findByTestId('slot-Monday-dinner');
      await user.click(within(slot).getByRole('button', { name: '+ Add' }));
      const picker = screen.getByRole('dialog', { name: /pick a recipe/i });
      await user.click(await within(picker).findByRole('button', { name: /pasta/i }));
      expect(
        await screen.findByText('That recipe is already in this box.')
      ).toBeInTheDocument();
      expect(patch).not.toHaveBeenCalled();
    });

    it('shows a plain message when the box already has 6 recipes', async () => {
      const six = Array.from({ length: 6 }, (_, i) => ({
        ...pasta,
        id: `r${i}`,
        title: `Dish ${i}`,
      }));
      const plan = {
        id: 'p1',
        user: 'u1',
        weekStartDate: weekIso,
        days: [{ day: 'Monday', dinner: six }],
      };
      mockPlanGets(plan);
      const user = userEvent.setup();
      renderPlanner();
      const slot = await screen.findByTestId('slot-Monday-dinner');
      expect(within(slot).getByText('Dish 0')).toBeInTheDocument();
      expect(within(slot).getByText('Dish 5')).toBeInTheDocument();
      await user.click(within(slot).getByRole('button', { name: '+ Add' }));
      expect(
        await screen.findByText(/this box is full\. you can add up to 6 recipes/i)
      ).toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: /pick a recipe/i })).not.toBeInTheDocument();
    });

    it('adds a drink recipe to a meal box for a guest (no drinks box)', async () => {
      useAuthStore.setState({ user: null });
      const smoothie: Recipe = {
        id: 'r9',
        slug: 'smoothie',
        title: 'Berry Smoothie',
        ingredients: [{ name: 'berries' }],
        instructions: ['Blend.'],
        prepTime: 5,
        cookTime: 0,
        servings: 1,
        tags: [],
        difficulty: 'easy',
      };
      useGuestStore.setState({
        allergies: [],
        recipes: [smoothie],
        mealPlans: [],
        pantry: [],
        groceryLists: [],
      });
      get.mockImplementation(() =>
        Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } })
      );
      const user = userEvent.setup();
      renderPlanner();
      expect(screen.queryByTestId('slot-Monday-drinks')).not.toBeInTheDocument();
      const slot = await screen.findByTestId('slot-Monday-dinner');
      await user.click(within(slot).getByRole('button', { name: '+ Add' }));
      const picker = screen.getByRole('dialog', { name: /pick a recipe/i });
      await user.click(
        await within(picker).findByRole('button', { name: /berry smoothie/i })
      );
      await waitFor(() => {
        const monday = useGuestStore
          .getState()
          .mealPlans[0]?.days.find((d) => d.day === 'Monday');
        expect(monday?.dinner).toHaveLength(1);
        expect(monday?.drinks).toHaveLength(0);
        const first = monday?.dinner[0];
        expect(first && typeof first !== 'string' ? first.title : undefined).toBe(
          'Berry Smoothie'
        );
      });
    });

    it('has no Day/Week toggle; AI duration defaults to 7 days and is customizable', async () => {
      const plan = {
        id: 'p1',
        user: 'u1',
        weekStartDate: weekIso,
        days: [{ day: 'Monday', dinner: [pasta] }],
      };
      mockPlanGets(plan);
      renderPlanner();
      expect(await screen.findAllByTestId(/^slot-/)).toHaveLength(28);
      expect(screen.queryByRole('group', { name: /planner view/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^day$/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^week$/i })).not.toBeInTheDocument();
      // Default: full displayed week, 7 days, one calendar picker.
      expect(screen.getByText('7 days')).toBeInTheDocument();
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: /–/ }));
      const cal = screen.getByRole('dialog', { name: /pick start and end/i });
      // Any shorter span: start Monday, end two days later = 3 days.
      const end3 = new Date(Date.parse(`${weekIso}T00:00:00Z`) + 2 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      await user.click(within(cal).getByRole('button', { name: weekIso }));
      await user.click(within(cal).getByRole('button', { name: end3 }));
      expect(await screen.findByText('3 days')).toBeInTheDocument();
    });

    it('AI fill crossing Sunday writes into both week plans', async () => {
      const plan = {
        id: 'p1',
        user: 'u1',
        weekStartDate: weekIso,
        days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(
          (day) => ({ day })
        ),
      };
      const sunday = new Date(Date.parse(`${weekIso}T00:00:00Z`) + 6 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const nextMonday = new Date(Date.parse(`${weekIso}T00:00:00Z`) + 7 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const nextPlan = { ...plan, id: 'p2', weekStartDate: nextMonday };
      get.mockImplementation((url: string) => {
        if (url === '/ai/capabilities') {
          return Promise.resolve({
            data: {
              success: true,
              llm: { provider: 'gemini', model: 'x', available: true },
              features: { recommend: true, similar: true, plan_week: true, chat: true, pantry_parse: true },
            },
          });
        }
        if (url === '/mealplans') return Promise.resolve({ data: { items: [plan] } });
        if (url.startsWith('/mealplans/')) return Promise.resolve({ data: { plan } });
        return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
      });
      post.mockImplementation((url: string) => {
        if (url === '/ai/plan/week') {
          return Promise.resolve({
            data: {
              success: true,
              strategy: 'heuristic',
              days: [
                { day: 'sunday', date: sunday, meals: [{ slot: 'dinner', recipe_id: 'pasta', title: 'Pasta', tags: [], _id: 'r1' }] },
                { day: 'monday', date: nextMonday, meals: [{ slot: 'dinner', recipe_id: 'pasta', title: 'Pasta', tags: [], _id: 'r1' }] },
              ],
            },
          });
        }
        if (url === '/mealplans') return Promise.resolve({ data: { plan: nextPlan } });
        return Promise.resolve({ data: {} });
      });
      const user = userEvent.setup();
      renderPlanner();
      await screen.findByRole('button', { name: /generate plan/i });
      await user.click(screen.getByRole('button', { name: /–/ }));
      const cal = screen.getByRole('dialog', { name: /pick start and end/i });
      await user.click(within(cal).getByRole('button', { name: sunday }));
      await user.click(within(cal).getByRole('button', { name: nextMonday }));
      expect(await screen.findByText('2 days')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /generate plan/i }));
      await user.click(await screen.findByRole('button', { name: /add these meals/i }));
      expect(await screen.findByText(/filled 2 meals/i)).toBeInTheDocument();
      expect(post).toHaveBeenCalledWith(
        '/ai/plan/week',
        expect.objectContaining({ duration_days: 2, start_date: sunday })
      );
      expect(post).toHaveBeenCalledWith(
        '/mealplans',
        expect.objectContaining({ weekStartDate: nextMonday })
      );
      const patched = patch.mock.calls.map((c: unknown[]) => c[0]);
      expect(patched).toContain('/mealplans/p1');
      expect(patched).toContain('/mealplans/p2');
    });

    it('AI replace keeps passed meals and opted-out snacks', async () => {
      const plan = {
        id: 'p1',
        user: 'u1',
        weekStartDate: weekIso,
        days: [
          { day: 'Monday', breakfast: ['old-b'], snacks: ['old-s'], dinner: ['old-d'] },
          ...['Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(
            (day) => ({ day })
          ),
        ],
      };
      get.mockImplementation((url: string) => {
        if (url === '/ai/capabilities') {
          return Promise.resolve({
            data: {
              success: true,
              llm: { provider: 'gemini', model: 'x', available: true },
              features: { recommend: true, similar: true, plan_week: true, chat: true, pantry_parse: true },
            },
          });
        }
        if (url === '/mealplans') return Promise.resolve({ data: { items: [plan] } });
        if (url.startsWith('/mealplans/')) return Promise.resolve({ data: { plan } });
        return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
      });
      post.mockImplementation((url: string) => {
        if (url === '/ai/plan/week') {
          return Promise.resolve({
            data: {
              success: true,
              strategy: 'heuristic',
              days: [
                {
                  day: 'monday',
                  date: weekIso,
                  meals: [
                    { slot: 'breakfast', recipe_id: 'new-b', title: 'New B', tags: [], _id: 'new-b' },
                    { slot: 'snacks', recipe_id: 'new-s', title: 'New S', tags: ['snack'], _id: 'new-s' },
                    { slot: 'dinner', recipe_id: 'new-d', title: 'New D', tags: [], _id: 'new-d' },
                  ],
                },
              ],
            },
          });
        }
        return Promise.resolve({ data: {} });
      });
      const user = userEvent.setup();
      renderPlanner();
      await user.click(await screen.findByRole('button', { name: /generate plan/i }));
      await user.click(await screen.findByRole('button', { name: /^replace$/i }));
      await user.click(await screen.findByRole('button', { name: /add these meals/i }));
      expect(await screen.findByText(/filled 1 meal\b/i)).toBeInTheDocument();
      const body = patch.mock.calls.find((c: unknown[]) => c[0] === '/mealplans/p1')![1] as {
        days: Array<Record<string, unknown>>;
      };
      const monday = body.days.find((d) => d.day === 'Monday')!;
      // Noon: breakfast already passed, snacks not opted in — both kept.
      expect(monday.breakfast).toEqual(['old-b']);
      expect(monday.snacks).toEqual(['old-s']);
      expect(monday.dinner).toEqual(['new-d']);
    });
  });

  describe('snack full-meal warning and AI opt-ins', () => {
    const heavy: Recipe = {
      id: 'heavy1', slug: 'biryani', title: 'Chicken Biryani',
      ingredients: [{ name: 'rice' }], instructions: ['Cook.'],
      prepTime: 10, cookTime: 30, servings: 2, tags: ['dinner'],
      difficulty: 'easy', nutrition: { calories: 720 },
    };
    function setupGuest() {
      useAuthStore.setState({ user: null });
      useGuestStore.setState({ allergies: [], recipes: [heavy], mealPlans: [], pantry: [], groceryLists: [] });
      get.mockImplementation(() =>
        Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } })
      );
    }
    it('warns, cancel leaves snacks empty, confirm adds', async () => {
      setupGuest();
      const user = userEvent.setup();
      renderPlanner();
      const slot = await screen.findByTestId('slot-Monday-snacks');
      await user.click(within(slot).getByRole('button', { name: '+ Add' }));
      const picker = screen.getByRole('dialog', { name: /pick a recipe/i });
      await user.click(await within(picker).findByRole('button', { name: /chicken biryani/i }));
      const dialog = await screen.findByRole('dialog', { name: /snack warning/i });
      expect(dialog).toHaveTextContent(/looks like a full meal/i);
      await user.click(within(dialog).getByRole('button', { name: /cancel/i }));
      expect(useGuestStore.getState().mealPlans[0]?.days[0]?.snacks ?? []).toHaveLength(0);
      await user.click(within(slot).getByRole('button', { name: '+ Add' }));
      const picker2 = screen.getByRole('dialog', { name: /pick a recipe/i });
      await user.click(await within(picker2).findByRole('button', { name: /chicken biryani/i }));
      const dialog2 = await screen.findByRole('dialog', { name: /snack warning/i });
      await user.click(within(dialog2).getByRole('button', { name: /add anyway/i }));
      await waitFor(() => {
        const monday = useGuestStore.getState().mealPlans[0]?.days.find((d) => d.day === 'Monday');
        expect(monday?.snacks).toHaveLength(1);
      });
    });
    it('AI snacks/drinks checkboxes default off', async () => {
      setupGuest();
      renderPlanner();
      expect(await screen.findByLabelText(/^add snacks$/i)).not.toBeChecked();
      expect(screen.getByLabelText(/^add drinks$/i)).not.toBeChecked();
    });
  });


  describe('rolling 7-day range across stored weeks', () => {
    const soup = {
      id: 'r1',
      title: 'Soup',
      prepTime: 5,
      cookTime: 5,
      servings: 2,
      ingredients: [{ name: 'water', quantity: 1 }],
      tags: [],
    };
    const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const mkPlan = (id: string, weekStartDate: string, filled: string[]) => ({
      id,
      user: 'u1',
      weekStartDate,
      version: 3,
      days: dayNames.map((day) => ({
        day,
        breakfast: [],
        lunch: [],
        dinner: filled.includes(day) ? [soup] : [],
        snacks: [],
      })),
    });
    function setupRolling(planA: unknown, planB: unknown) {
      // Tuesday Dec 22: display runs Tue Dec 22 .. Mon Dec 28, across
      // the Dec 21 and Dec 28 stored weeks.
      vi.setSystemTime(new Date(2026, 11, 22, 12, 0, 0));
      get.mockImplementation((url: string) => {
        if (url === '/mealplans') return Promise.resolve({ data: { items: [planA, planB] } });
        if (url.startsWith('/mealplans/')) return Promise.resolve({ data: { plan: planA } });
        return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
      });
    }

    it('clear sends one version-checked update per stored plan, not per day', async () => {
      const planA = mkPlan('p1', '2026-12-21', ['Monday', 'Tuesday', 'Sunday']);
      const planB = mkPlan('p2', '2026-12-28', ['Monday']);
      setupRolling(planA, planB);
      const user = userEvent.setup();
      renderPlanner();
      await screen.findAllByText('Soup');
      await user.click(screen.getByRole('button', { name: /^clear$/i }));
      await user.click(await screen.findByRole('button', { name: /clear 7 days/i }));
      await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
      const calls = patch.mock.calls as Array<
        [string, { days: Array<{ day: string; dinner: string[] }> }, { headers: Record<string, string> }]
      >;
      expect(calls.map((c) => c[0])).toEqual(['/mealplans/p1', '/mealplans/p2']);
      expect(calls.every((c) => c[2].headers['If-Match'] === '3')).toBe(true);
      const aDays = Object.fromEntries(calls[0]![1].days.map((d) => [d.day, d.dinner]));
      expect(aDays.Monday).toEqual(['r1']); // past day stays
      expect(aDays.Tuesday).toEqual([]);
      expect(aDays.Sunday).toEqual([]);
      const bDays = Object.fromEntries(calls[1]![1].days.map((d) => [d.day, d.dinner]));
      expect(bDays.Monday).toEqual([]);
    });

    it('grocery + PDF use the displayed range even when the first week is empty', async () => {
      const planA = mkPlan('p1', '2026-12-21', []);
      const planB = mkPlan('p2', '2026-12-28', ['Monday']);
      setupRolling(planA, planB);
      post.mockResolvedValue({ data: { list: { id: 'g1', items: [] } } });
      const user = userEvent.setup();
      renderPlanner();
      expect(await screen.findByText('Soup')).toBeInTheDocument();
      const grocery = screen.getByRole('button', { name: /generate grocery list/i });
      expect(grocery).toBeEnabled();
      expect(
        screen.getByRole('button', { name: /download weekly meal plan as pdf/i })
      ).toBeEnabled();
      await user.click(grocery);
      await waitFor(() => expect(post).toHaveBeenCalled());
      expect(post).toHaveBeenCalledWith('/grocery/generate', {
        mealPlanIds: ['p1', 'p2'],
        dates: [
          '2026-12-22',
          '2026-12-23',
          '2026-12-24',
          '2026-12-25',
          '2026-12-26',
          '2026-12-27',
          '2026-12-28',
        ],
        usePantry: true,
      });
    });
  });

  describe('weekly template (localStorage) and AI why note', () => {
    const soup = { id: 'r1', title: 'Soup', prepTime: 5, cookTime: 5, servings: 2, tags: [] };
    const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const mkPlan = (id: string, weekStartDate: string, mondayDinner: unknown[]) => ({
      id,
      user: 'u1',
      weekStartDate,
      version: 1,
      days: dayNames.map((day) => ({
        day,
        breakfast: [],
        lunch: [],
        dinner: day === 'Monday' ? mondayDinner : [],
        snacks: [],
      })),
    });

    it('saves the displayed week and applies it to next week, grouped by plan', async () => {
      const planA = mkPlan('p1', '2026-12-21', [soup]);
      const planB = mkPlan('p2', '2026-12-28', []);
      get.mockImplementation((url: string) => {
        if (url === '/mealplans') return Promise.resolve({ data: { items: [planA, planB] } });
        if (url.startsWith('/mealplans/')) return Promise.resolve({ data: { plan: planA } });
        return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
      });
      const user = userEvent.setup();
      renderPlanner();
      expect(await screen.findByText('Soup')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /apply template/i })).toBeDisabled();

      await user.click(screen.getByRole('button', { name: /save template/i }));
      expect(await screen.findByText(/Template saved in this browser \(1 meal\)/)).toBeInTheDocument();
      expect(localStorage.getItem('mealmate.weekTemplate.u1')).toContain('r1');

      await user.click(screen.getByRole('button', { name: /next 7 days/i }));
      await user.click(screen.getByRole('button', { name: /apply template/i }));
      expect(await screen.findByText(/Template applied: added 1 meal/)).toBeInTheDocument();
      // One update, for next week's stored plan only.
      expect(patch).toHaveBeenCalledTimes(1);
      const [url, body] = patch.mock.calls[0] as [string, { days: Array<{ day: string; dinner: string[] }> }];
      expect(url).toBe('/mealplans/p2');
      expect(body.days.find((d) => d.day === 'Monday')?.dinner).toEqual(['r1']);
    });

    it('applying to a past week leaves past days untouched', async () => {
      const planA = mkPlan('p1', '2026-12-21', [soup]);
      get.mockImplementation((url: string) => {
        if (url === '/mealplans') return Promise.resolve({ data: { items: [planA] } });
        if (url.startsWith('/mealplans/')) return Promise.resolve({ data: { plan: planA } });
        return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
      });
      const user = userEvent.setup();
      renderPlanner();
      expect(await screen.findByText('Soup')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /save template/i }));
      await screen.findByText(/Template saved/);
      await user.click(screen.getByRole('button', { name: /previous 7 days/i }));
      await user.click(screen.getByRole('button', { name: /apply template/i }));
      expect(await screen.findByText(/all in the past\. Past days stay/)).toBeInTheDocument();
      expect(patch).not.toHaveBeenCalled();
    });

    it('AI fill note says the overall basis and that there are no per-meal reasons', async () => {
      const plan = mkPlan('p1', '2026-12-21', []);
      get.mockImplementation((url: string) => {
        if (url === '/ai/capabilities') {
          return Promise.resolve({
            data: {
              success: true,
              llm: { provider: 'gemini', model: 'x', available: true },
              features: { recommend: true, similar: true, plan_week: true, chat: true, pantry_parse: true },
            },
          });
        }
        if (url === '/mealplans') return Promise.resolve({ data: { items: [plan] } });
        if (url.startsWith('/mealplans/')) return Promise.resolve({ data: { plan } });
        return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, limit: 25 } });
      });
      post.mockImplementation((url: string) => {
        if (url === '/ai/plan/week') {
          return Promise.resolve({
            data: {
              success: true,
              strategy: 'heuristic',
              objective: 'pantry',
              days: [
                {
                  day: 'monday',
                  date: '2026-12-21',
                  meals: [{ slot: 'dinner', recipe_id: 'soup', title: 'Soup', tags: [], _id: 'r1' }],
                },
              ],
            },
          });
        }
        return Promise.resolve({ data: {} });
      });
      const user = userEvent.setup();
      renderPlanner();
      await user.click(await screen.findByRole('button', { name: /generate plan/i }));
      await user.click(await screen.findByRole('button', { name: /add these meals/i }));
      expect(
        await screen.findByText(/filled 1 meal for your “Use pantry first” priority, using your pantry, preferences and allergies/)
      ).toBeInTheDocument();
    });
  });
});
