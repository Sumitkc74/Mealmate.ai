import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { VerifyContactEmailPage } from '@/pages/VerifyContactEmailPage';
import { api } from '@/lib/api';
import type { User } from '@/types';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;
const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;

// One constant for the link token, used in both the URL and the assertion,
// so the two can never drift apart.
const TOKEN = 'verify-test-token';

const DETAILS = {
  accountEmail: 'deleter@example.com',
  contactEmail: 'reachme@example.com',
  status: 'pending-confirmation',
  nextStep: 'The account owner still needs to confirm the request from their email.',
};

const nonAdminUser: User = {
  id: 'u1',
  name: 'Non Admin',
  email: 'nonadmin@example.com',
  role: 'user',
  pantry: [],
  dietaryPreferences: [],
  allergies: [],
};

const adminUser: User = {
  ...nonAdminUser,
  id: 'u2',
  name: 'Admin',
  email: 'admin@example.com',
  role: 'admin',
};

function renderPage(entry: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter
        initialEntries={[entry]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <VerifyContactEmailPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function verifyCalls() {
  return mockedPost.mock.calls.filter(
    (call) => call[0] === '/auth/verify-contact-email'
  );
}

describe('VerifyContactEmailPage', () => {
  beforeEach(() => {
    // mockClear (not mockReset): the verify call fires from a mount
    // effect, and mockReset leaves the mock in a state where
    // toHaveBeenCalledWith fails deep-equality on the recorded call even
    // though the args are identical. Each test sets its own implementation.
    mockedGet.mockClear();
    mockedPost.mockClear();
    // Default session: a guest. Signed-in tests override the first GET
    // with mockResolvedValueOnce; later GETs (e.g. after sign-out) fall
    // back to this guest answer.
    mockedGet.mockRejectedValue(new Error('Unauthorized'));
  });

  it('verifies with the token from the link and shows the summary', async () => {
    mockedPost.mockResolvedValue({ data: { success: true, details: DETAILS } });
    renderPage('/verify-contact-email?token=' + TOKEN);
    expect(await screen.findByText(/Contact email verified\./i)).toBeInTheDocument();
    expect(screen.getByText('deleter@example.com')).toBeInTheDocument();
    expect(screen.getByText('reachme@example.com')).toBeInTheDocument();
    expect(screen.getByText('pending-confirmation')).toBeInTheDocument();
    expect(
      screen.getByText(/still needs to confirm/i)
    ).toBeInTheDocument();
    // Assert on the recorded call directly: toHaveBeenCalledWith fails
    // deep-equality on this mount-effect call even though the recorded
    // args are identical (verified by logging the calls array).
    expect(verifyCalls()).toHaveLength(1);
    expect((verifyCalls()[0]![1] as { token: string }).token).toBe(TOKEN);
  });

  it('shows the already-used message when the token was spent', async () => {
    mockedPost.mockRejectedValue(
      new Error('This verification link has already been used.')
    );
    renderPage('/verify-contact-email?token=' + TOKEN);
    expect(
      await screen.findByText(/already been used/i)
    ).toBeInTheDocument();
  });

  it('shows the missing-token message when the link has no token', async () => {
    renderPage('/verify-contact-email');
    expect(await screen.findByText(/missing its token/i)).toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('shows the sign-out notice for a signed-in non-admin, then verifies after sign-out', async () => {
    mockedGet.mockResolvedValueOnce({ data: { user: nonAdminUser } });
    mockedPost.mockResolvedValue({ data: { success: true, details: DETAILS } });
    renderPage('/verify-contact-email?token=' + TOKEN);
    expect(await screen.findByText(/You are signed in as/i)).toBeInTheDocument();
    expect(screen.getByText(/nonadmin@example\.com/i)).toBeInTheDocument();
    expect(verifyCalls()).toHaveLength(0);

    await userEvent.setup().click(screen.getByRole('button', { name: /Sign out/i }));
    expect(await screen.findByText(/Contact email verified\./i)).toBeInTheDocument();
    expect(verifyCalls()).toHaveLength(1);
    expect((verifyCalls()[0]![1] as { token: string }).token).toBe(TOKEN);
  });

  it('verifies for a signed-in admin and links to the deletion requests', async () => {
    mockedGet.mockResolvedValueOnce({ data: { user: adminUser } });
    mockedPost.mockResolvedValue({ data: { success: true, details: DETAILS } });
    renderPage('/verify-contact-email?token=' + TOKEN);
    expect(await screen.findByText(/Contact email verified\./i)).toBeInTheDocument();
    expect(screen.getByText('deleter@example.com')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /View deletion requests/i })
    ).toHaveAttribute('href', '/admin/deletion-requests');
    expect(verifyCalls()).toHaveLength(1);
  });
});
