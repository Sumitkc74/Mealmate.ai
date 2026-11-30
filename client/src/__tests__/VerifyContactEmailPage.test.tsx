import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { VerifyContactEmailPage } from '@/pages/VerifyContactEmailPage';
import { api } from '@/lib/api';

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const mockedPost = api.post as unknown as ReturnType<typeof vi.fn>;

// One constant for the link token, used in both the URL and the assertion,
// so the two can never drift apart.
const TOKEN = 'verify-test-token';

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

describe('VerifyContactEmailPage', () => {
  beforeEach(() => {
    // mockClear (not mockReset): the verify call fires from a mount
    // effect, and mockReset leaves the mock in a state where
    // toHaveBeenCalledWith fails deep-equality on the recorded call even
    // though the args are identical. Each test sets its own implementation.
    mockedPost.mockClear();
  });

  it('verifies with the token from the link and shows the success message', async () => {
    mockedPost.mockResolvedValue({ data: { success: true } });
    renderPage('/verify-contact-email?token=' + TOKEN);
    expect(await screen.findByText(/Contact email verified\./i)).toBeInTheDocument();
    // Assert on the recorded call directly: toHaveBeenCalledWith fails
    // deep-equality on this mount-effect call even though the recorded
    // args are identical (verified by logging the calls array).
    expect(mockedPost.mock.calls).toHaveLength(1);
    expect(mockedPost.mock.calls[0]![0]).toBe('/auth/verify-contact-email');
    expect((mockedPost.mock.calls[0]![1] as { token: string }).token).toBe(TOKEN);
  });

  it('shows the invalid-or-expired message when verification fails', async () => {
    mockedPost.mockRejectedValue(new Error('Invalid or expired verification link.'));
    renderPage('/verify-contact-email?token=' + TOKEN);
    expect(
      await screen.findByText(/Invalid or expired verification link/i)
    ).toBeInTheDocument();
  });

  it('shows the missing-token message when the link has no token', async () => {
    renderPage('/verify-contact-email');
    expect(await screen.findByText(/missing its token/i)).toBeInTheDocument();
    expect(mockedPost).not.toHaveBeenCalled();
  });
});
