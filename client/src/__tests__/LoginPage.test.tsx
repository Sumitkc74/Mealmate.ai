import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LoginPage } from '@/pages/LoginPage';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockNavigate = vi.hoisted(() => vi.fn());

vi.mock('react-router-dom', async () => {
  const actual =
    await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;

function renderPage(entry = '/login') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter
        initialEntries={[entry]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <LoginPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

async function signIn() {
  fireEvent.change(screen.getByLabelText(/Email/i), {
    target: { value: 'admin@example.com' },
  });
  fireEvent.change(screen.getByLabelText(/Password/i), {
    target: { value: 'adminpass123' },
  });
  fireEvent.click(screen.getByRole('button', { name: /Sign in/i }));
}

describe('LoginPage', () => {
  beforeEach(() => {
    mockedPost.mockClear();
    mockNavigate.mockClear();
    mockedPost.mockResolvedValue({
      data: {
        success: true,
        user: {
          id: '1',
          name: 'Admin',
          email: 'admin@example.com',
          role: 'admin',
          pantry: [],
          dietaryPreferences: [],
          allergies: [],
        },
      },
    });
  });

  it('does not link to the deletion request page (that link lives on forgot-password)', () => {
    renderPage();
    expect(screen.queryByRole('link', { name: /Request account deletion/i })).not.toBeInTheDocument();
  });

  it('returns to the review page after sign-in when returnTo is a same-origin path', async () => {
    renderPage('/login?returnTo=%2Fapprove-deletion%3Ftoken%3Dabc');
    await signIn();
    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/approve-deletion?token=abc', {
        replace: true,
      })
    );
  });

  it('ignores an external returnTo and falls back to the default', async () => {
    renderPage('/login?returnTo=https%3A%2F%2Fevil.example.com%2Fx');
    await signIn();
    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/recipes', { replace: true })
    );
  });
});
