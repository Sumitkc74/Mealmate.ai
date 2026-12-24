import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AdminLinkHealthPage } from '@/pages/AdminLinkHealthPage';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;
const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;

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

/** Noon-UTC dates: 03:00Z would render as the previous day in PST. */
const REPORT_OK = {
  lastCheckedAt: '2026-11-29T12:00:00.000Z',
  items: [
    {
      kind: 'recipe-image',
      label: 'Momo',
      url: 'https://image.pollinations.ai/prompt/Momo',
      status: 200,
      ok: true,
    },
    {
      kind: 'site-page',
      label: 'Home page',
      url: 'https://mealmate-ai-three.vercel.app/',
      status: 200,
      ok: true,
    },
  ],
};

const REPORT_BROKEN = {
  lastCheckedAt: '2026-11-29T12:00:00.000Z',
  items: [
    {
      kind: 'recipe-image',
      label: 'Gone Soup',
      url: 'https://example.com/gone.jpg',
      status: 404,
      ok: false,
    },
    {
      kind: 'recipe-image',
      label: 'Healed Soup',
      url: 'https://image.pollinations.ai/prompt/Healed%20Soup?width=600',
      status: 402,
      ok: false,
      fixed: true,
    },
    {
      kind: 'external-link',
      label: 'React & React DOM',
      url: 'https://react.dev',
      status: 200,
      ok: true,
    },
  ],
};

/** The "Last checked …" line, rendered the same way the page renders it:
 * local timezone, so this holds whether the machine is on PST or UTC
 * (a hardcoded "4:00 AM" only holds in PST). */
function lastCheckedLine(iso: string, ok: number, total: number): string {
  const rendered = new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `Last checked ${rendered} · ${ok} of ${total} OK`;
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AdminLinkHealthPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('AdminLinkHealthPage', () => {
  beforeEach(() => {
    mockedGet.mockClear();
    mockedPost.mockClear();
    mockedPost.mockImplementation((url: string) => {
      if (url === '/admin/link-check/run') {
        return Promise.resolve({ data: { started: true, report: REPORT_OK } });
      }
      return Promise.reject(new Error(`unexpected POST ${url}`));
    });
    useAuthStore.setState({ user: { ...ADMIN_USER } });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the all-OK empty state with the last-checked time and summary', async () => {
    mockedGet.mockResolvedValue({ data: { report: REPORT_OK } });
    renderPage();
    expect(
      await screen.findByText(lastCheckedLine(REPORT_OK.lastCheckedAt, 2, 2))
    ).toBeInTheDocument();
    expect(
      screen.getByText('All links and images are working.')
    ).toBeInTheDocument();
    expect(mockedGet).toHaveBeenCalledWith('/admin/link-check');
  });

  it('shows the never-checked state before the first run', async () => {
    mockedGet.mockResolvedValue({
      data: { report: { lastCheckedAt: null, items: [] } },
    });
    renderPage();
    expect(
      await screen.findByText(/No check has run yet/i)
    ).toBeInTheDocument();
  });

  it('lists broken items with status and marks healed ones as fixed', async () => {
    mockedGet.mockResolvedValue({ data: { report: REPORT_BROKEN } });
    renderPage();
    expect(
      await screen.findByText(lastCheckedLine(REPORT_BROKEN.lastCheckedAt, 1, 3))
    ).toBeInTheDocument();
    expect(screen.getByText('Gone Soup')).toBeInTheDocument();
    expect(screen.getAllByText(/Recipe image · Did not load/i).length).toBeGreaterThan(0);
    expect(screen.getByText('https://example.com/gone.jpg')).toBeInTheDocument();
    expect(screen.getByText('Healed Soup')).toBeInTheDocument();
    expect(screen.getByText('Fixed')).toBeInTheDocument();
    expect(
      screen.getByText(/The stored image was rewritten to its plain form/i)
    ).toBeInTheDocument();
    // The OK item is not listed as broken.
    expect(screen.queryByText('React & React DOM')).not.toBeInTheDocument();
  });

  it('Check now calls run, shows a notice, and refetches once after 45s', async () => {
    mockedGet.mockResolvedValue({ data: { report: REPORT_OK } });
    renderPage();
    await screen.findByText(/All links and images are working/i);

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: /Check now/i }));
    // Flush microtasks: the mutation runs async, so the POST lands here.
    await vi.advanceTimersByTimeAsync(0);
    expect(mockedPost).toHaveBeenCalledWith('/admin/link-check/run');
    expect(
      screen.getByText(/Check started — it takes about a minute/i)
    ).toBeInTheDocument();
    // No immediate refetch: the run has not finished yet.
    expect(mockedGet).toHaveBeenCalledTimes(1);
    // One delayed refetch after 45s, not polling.
    await vi.advanceTimersByTimeAsync(45_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(mockedGet).toHaveBeenCalledTimes(2);
  });

  it('shows an error when the run fails to start', async () => {
    mockedGet.mockResolvedValue({ data: { report: REPORT_OK } });
    // Axios-shaped failure with no message: the fallback text is shown.
    mockedPost.mockRejectedValue({
      isAxiosError: true,
      response: { data: {} },
    });
    renderPage();
    await screen.findByText(/All links and images are working/i);
    fireEvent.click(screen.getByRole('button', { name: /Check now/i }));
    expect(
      await screen.findByText(/Could not start the check/i)
    ).toBeInTheDocument();
  });

  it('tells a signed-in non-admin the page needs the admin account', async () => {
    useAuthStore.setState({ user: { ...REGULAR_USER } });
    renderPage();
    expect(
      await screen.findByText(/the link-health report needs the admin account/i)
    ).toBeInTheDocument();
    // The report itself is never shown to a non-admin.
    expect(screen.queryByText(/All links and images are working/i)).not.toBeInTheDocument();
  });
});
