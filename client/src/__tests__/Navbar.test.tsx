import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Navbar } from '@/components/layout/Navbar';
import { useAuthStore } from '@/stores/authStore';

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

function renderNavbar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Navbar />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Navbar admin menu', () => {
  beforeEach(() => {
    useAuthStore.setState({ user: { ...ADMIN_USER } });
  });

  it('groups the admin links under one Admin menu instead of four top-level links', () => {
    renderNavbar();
    // The five workflow links stay top-level (desktop nav + mobile bar).
    expect(screen.getAllByRole('link', { name: 'Recipes' }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByRole('link', { name: 'Planner' }).length).toBeGreaterThanOrEqual(2);
    // The admin links are NOT top-level — only the Admin button is.
    expect(screen.getByRole('button', { name: /Admin/i })).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Deletion settings' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Deletion requests' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Link health' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Recipe suggestions' })
    ).not.toBeInTheDocument();
  });

  it('opens the Admin dropdown and shows the seven admin links', async () => {
    renderNavbar();
    const user = userEvent.setup();
    const adminBtn = screen.getByRole('button', { name: /Admin/i });
    expect(adminBtn).toHaveAttribute('aria-expanded', 'false');

    await user.click(adminBtn);
    expect(adminBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: 'Users' })).toHaveAttribute(
      'href',
      '/admin/users'
    );
    expect(
      screen.getByRole('link', { name: 'Deletion settings' })
    ).toHaveAttribute('href', '/admin/settings');
    expect(
      screen.getByRole('link', { name: 'Deletion requests' })
    ).toHaveAttribute('href', '/admin/deletion-requests');
    expect(
      screen.getByRole('link', { name: 'Link health' })
    ).toHaveAttribute('href', '/admin/link-health');
    expect(
      screen.getByRole('link', { name: 'Recipe suggestions' })
    ).toHaveAttribute('href', '/admin/recipe-suggestions');
    expect(
      screen.getByRole('link', { name: 'Review queue' })
    ).toHaveAttribute('href', '/admin/recipe-review');
    expect(
      screen.getByRole('link', { name: 'Operations' })
    ).toHaveAttribute('href', '/admin/operations');

    // Escape closes it again.
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    expect(
      screen.queryByRole('link', { name: 'Deletion settings' })
    ).not.toBeInTheDocument();
  });

  it('shows no Admin menu to a signed-in non-admin', () => {
    useAuthStore.setState({ user: { ...REGULAR_USER } });
    renderNavbar();
    expect(
      screen.queryByRole('button', { name: /Admin/i })
    ).not.toBeInTheDocument();
  });

  it('shows the admin links in an Admin section of the mobile menu', async () => {
    renderNavbar();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /open navigation menu/i }));
    // The mobile menu groups them under an Admin heading (the desktop
    // Admin button is the other "Admin" text on the page).
    expect(screen.getAllByText('Admin').length).toBeGreaterThanOrEqual(2);
    expect(
      screen.getByRole('link', { name: 'Deletion settings' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Deletion requests' })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Link health' })).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Recipe suggestions' })
    ).toBeInTheDocument();
    // …while the public links are still there (desktop + mobile copies).
    expect(screen.getAllByRole('link', { name: 'Planner' }).length).toBeGreaterThanOrEqual(2);
  });
});
