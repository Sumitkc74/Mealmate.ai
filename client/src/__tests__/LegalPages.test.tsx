import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TermsPage } from '@/pages/TermsPage';
import { PrivacyPolicyPage } from '@/pages/PrivacyPolicyPage';

function renderInRouter(ui: React.ReactElement) {
  return render(
    <MemoryRouter
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      {ui}
    </MemoryRouter>
  );
}

describe('TermsPage', () => {
  it('shows the enforcement clause and the new version', () => {
    renderInRouter(<TermsPage />);
    expect(
      screen.getByRole('heading', {
        name: '6. Account Enforcement & Termination',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/An admin-initiated termination is immediate/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/There is no grace period and no recovery/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/kept as community recipes/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/30-day grace period/i)
    ).toBeInTheDocument();
    const appeals = screen.getAllByRole('link', {
      name: 'mealmate.ai1@gmail.com',
    });
    expect(appeals.length).toBeGreaterThan(0);
    appeals.forEach((link) =>
      expect(link).toHaveAttribute('href', 'mailto:mealmate.ai1@gmail.com')
    );
    expect(screen.getByText(/Version 1\.4/)).toBeInTheDocument();
    expect(screen.getByText(/November 30, 2026/)).toBeInTheDocument();
  });

  it('renumbered the later sections after the new clause', () => {
    renderInRouter(<TermsPage />);
    expect(
      screen.getByRole('heading', {
        name: '7. Free Service — No Fees, No Refunds',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '11. Contact Us' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', {
        name: '6. Free Service — No Fees, No Refunds',
      })
    ).not.toBeInTheDocument();
  });
});

describe('PrivacyPolicyPage', () => {
  it('defines the emailed-request path with ownership verification', () => {
    renderInRouter(<PrivacyPolicyPage />);
    expect(
      screen.getByText(
        /The admin will first verify that the account is yours before acting/i
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/it takes effect immediately/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/does not go through the 30-day grace period/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/Version 1\.5/)).toBeInTheDocument();
  });
});
