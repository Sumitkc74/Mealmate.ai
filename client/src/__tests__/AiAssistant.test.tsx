import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AiAssistant } from '@/components/ai/AiAssistant';
import { useAuthStore } from '@/stores/authStore';
import { api } from '@/lib/api';
import {
  GUEST_AI_DEMO_PROMPTS,
  GUEST_DEMO_DAILY_LIMIT,
  GUEST_DEMO_USAGE_STORAGE_KEY,
} from '@/lib/guestAiDemo';
import { useGuestStore } from '@/stores/guestStore';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;
const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;

function renderAssistantAsGuest() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useAuthStore.setState({ user: null });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AiAssistant />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderAssistantAsUser() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useAuthStore.setState({
    user: { id: 'u1', name: 'Test', email: 't@x.com', role: 'user', pantry: [], dietaryPreferences: [], allergies: [] },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AiAssistant />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('AiAssistant guest access', () => {
  beforeEach(() => {
    localStorage.clear();
    useGuestStore.setState({ pantry: [], allergies: [], dietaryPreferences: [], recipes: [] });
    mockedGet.mockReset();
    mockedGet.mockRejectedValue(new Error('Network Error'));
    mockedPost.mockReset();
    mockedPost.mockRejectedValue(new Error('Network Error'));
  });

  it('shows guests fixed demo questions with a sign-in note, no free-form chat', async () => {
    renderAssistantAsGuest();
    const user = userEvent.setup();
    // The guest launcher itself says it is a demo, before opening.
    expect(screen.getByText('AI demo')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /open cooking assistant/i }));

    expect(await screen.findByText('Try a demo question')).toBeInTheDocument();
    expect(screen.getByText('Live local demo')).toBeInTheDocument();
    expect(screen.getByText(/nothing is sent to gemini or any ai model/i)).toBeInTheDocument();
    expect(screen.getByText(/demo answers left today/i)).toBeInTheDocument();
    expect(GUEST_AI_DEMO_PROMPTS.length).toBe(4);
    for (const prompt of GUEST_AI_DEMO_PROMPTS) {
      expect(screen.getByRole('button', { name: prompt.question })).toBeInTheDocument();
    }
    expect(screen.getAllByText(/sign in to chat with ai for real/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /^sign in$/i })).toBeInTheDocument();
    // No free-form guest AI: no chat or question input for guests.
    expect(screen.queryByLabelText(/chat message/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/recipe question/i)).not.toBeInTheDocument();
  });

  it('answers a demo question live with local TF-IDF over real recipes, no AI call', async () => {
    const library = [
      {
        id: 'r1', _id: 'r1', slug: 'egg-fried-rice', title: 'Egg Fried Rice',
        ingredients: [{ name: 'rice' }, { name: 'egg' }, { name: 'peas' }],
        instructions: ['Fry.'], prepTime: 5, cookTime: 10, totalTime: 15,
        servings: 2, tags: ['dinner'], difficulty: 'easy',
      },
      {
        id: 'r2', _id: 'r2', slug: 'beef-stew', title: 'Beef Stew',
        ingredients: [{ name: 'beef' }, { name: 'potato' }],
        instructions: ['Stew.'], prepTime: 10, cookTime: 120, totalTime: 130,
        servings: 4, tags: ['dinner'], difficulty: 'medium',
      },
    ];
    mockedGet.mockImplementation((url: string) =>
      url === '/recipes'
        ? Promise.resolve({ data: { items: library, total: library.length } })
        : Promise.reject(new Error('Network Error'))
    );
    renderAssistantAsGuest();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /open cooking assistant/i }));
    await screen.findByText('Try a demo question');
    mockedPost.mockClear();

    const prompt = GUEST_AI_DEMO_PROMPTS.find((p) => p.id === 'rice-eggs')!;
    await user.click(screen.getByRole('button', { name: prompt.question }));

    expect(await screen.findByText('Demo · live local ranking')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Egg Fried Rice' })).toBeInTheDocument();
    expect(screen.getByText(/ranked 2 real recipes locally with tf-idf/i)).toBeInTheDocument();
    // Real recipes come from the public list; no AI endpoint is called.
    expect(mockedGet).toHaveBeenCalledWith(
      '/recipes',
      expect.objectContaining({ params: { page: 1, limit: 100 } })
    );
    expect(mockedPost).not.toHaveBeenCalled();
    expect(
      screen.getByText(new RegExp(`${GUEST_DEMO_DAILY_LIMIT - 1} of ${GUEST_DEMO_DAILY_LIMIT} demo answers`))
    ).toBeInTheDocument();
  });

  it('blocks demo answers once the daily guest cap is used up', async () => {
    const today = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    localStorage.setItem(
      GUEST_DEMO_USAGE_STORAGE_KEY,
      JSON.stringify({
        day: `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`,
        used: GUEST_DEMO_DAILY_LIMIT,
      })
    );
    renderAssistantAsGuest();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /open cooking assistant/i }));
    await screen.findByText('Try a demo question');
    mockedGet.mockClear();

    const [prompt] = GUEST_AI_DEMO_PROMPTS;
    await user.click(screen.getByRole('button', { name: prompt!.question }));

    expect(await screen.findByText(/used today’s demo answers/i)).toBeInTheDocument();
    // Capped before any fetch: no recipe request, no AI call.
    expect(mockedGet).not.toHaveBeenCalledWith('/recipes', expect.anything());
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('shows the same guest demo on the Q&A tab', async () => {
    renderAssistantAsGuest();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /open cooking assistant/i }));
    await user.click(screen.getByRole('button', { name: /^q&a$/i }));

    expect(await screen.findByText('Try a demo question')).toBeInTheDocument();
    expect(screen.queryByLabelText(/recipe question/i)).not.toBeInTheDocument();
  });

  it('keeps the signed-in chat unchanged, with no demo prompts', async () => {
    renderAssistantAsUser();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /open cooking assistant/i }));

    expect(await screen.findByLabelText(/chat message/i)).toBeInTheDocument();
    expect(screen.queryByText('Try a demo question')).not.toBeInTheDocument();
    expect(screen.queryByText(/live local ranking/i)).not.toBeInTheDocument();
    for (const prompt of GUEST_AI_DEMO_PROMPTS) {
      expect(screen.queryByRole('button', { name: prompt.question })).not.toBeInTheDocument();
    }
  });

  it('still offers the Swaps tab to guests', async () => {
    renderAssistantAsGuest();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /open cooking assistant/i }));
    await user.click(screen.getByRole('button', { name: /^swaps$/i }));

    expect(await screen.findByPlaceholderText(/search ingredient/i)).toBeInTheDocument();
    expect(screen.queryByText('Try a demo question')).not.toBeInTheDocument();
  });

  it('fetches guest substitutions through the api client, not a relative /api path', async () => {
    mockedGet.mockImplementation((url: string) => {
      if (url === '/ai/knowledge/substitutes') {
        return Promise.resolve({
          data: {
            substitutions: [
              { target: 'butter', substitute: 'Olive oil', ratio: '1:0.75', context: 'savoury', notes: 'Great for sauteing.' },
            ],
          },
        });
      }
      return Promise.reject(new Error('Network Error'));
    });
    renderAssistantAsGuest();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /open cooking assistant/i }));
    await user.click(screen.getByRole('button', { name: /^swaps$/i }));
    await user.type(screen.getByPlaceholderText(/search ingredient/i), 'butter');
    await user.click(screen.getByRole('button', { name: /^find$/i }));

    expect(await screen.findByText('Olive oil')).toBeInTheDocument();
    expect(screen.getByText(/Ratio: 1:0.75/)).toBeInTheDocument();
    expect(mockedGet).toHaveBeenCalledWith(
      '/ai/knowledge/substitutes',
      expect.objectContaining({ params: { ingredient: 'butter' } }),
    );
  });

  it('asks recipe questions through the api client, not a relative /api path', async () => {
    mockedPost.mockResolvedValue({
      data: { answer: 'Try a quick pasta with tomato.', recipes: [] },
    });
    renderAssistantAsUser();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /open cooking assistant/i }));
    await user.click(screen.getByRole('button', { name: /^q&a$/i }));
    await user.type(screen.getByLabelText(/recipe question/i), 'What can I make with tomato?');
    await user.click(screen.getByRole('button', { name: /^ask$/i }));

    expect(await screen.findByText('Try a quick pasta with tomato.')).toBeInTheDocument();
    expect(mockedPost).toHaveBeenCalledWith(
      '/ai/rag/query',
      { question: 'What can I make with tomato?', top_k: 5 },
      expect.anything(),
    );
  });
});
