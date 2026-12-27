import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { EvaluationPage } from '@/pages/EvaluationPage';

describe('EvaluationPage', () => {
  it('shows the measured results with bracketed meanings and honest limits', () => {
    render(
      <MemoryRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <EvaluationPage />
      </MemoryRouter>
    );
    expect(
      screen.getByRole('heading', { name: 'How MealMate is measured' })
    ).toBeInTheDocument();
    expect(screen.getByText(/static snapshot/)).toBeInTheDocument();
    // Search, with the labelling ceiling explained.
    expect(screen.getByText(/Precision@5 0\.3787/)).toBeInTheDocument();
    expect(screen.getByText(/ceiling-normalized precision@5 0\.6593/)).toBeInTheDocument();
    expect(screen.getByText(/Hit@5 0\.9467/)).toBeInTheDocument();
    expect(screen.getByText(/MRR 0\.8446/)).toBeInTheDocument();
    // Recommendations and similar recipes, new harder cases.
    expect(screen.getByText(/Recommendations from your pantry \(42 cases\)/)).toBeInTheDocument();
    expect(screen.getByText(/precision@5 0\.4333/)).toBeInTheDocument();
    expect(screen.getByText(/Similar recipes \(42 seeds\)/)).toBeInTheDocument();
    expect(screen.getByText(/Hit@5 0\.8810/)).toBeInTheDocument();
    expect(screen.getAllByText(/not comparable with the old ones/).length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText(/Allergen violations 0 of 272/)).toBeInTheDocument();
    expect(screen.getByText(/dietary-tag violations 0 of 90/)).toBeInTheDocument();
    // Expanded Gemini run and real-photo vision.
    expect(screen.getByText(/47 of 48 passed/)).toBeInTheDocument();
    expect(screen.getByText(/Precision 0\.9569/)).toBeInTheDocument();
    expect(screen.getAllByText(/recall 0\.7093/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/F1 0\.8147/)).toBeInTheDocument();
    expect(screen.getAllByText(/one fridge/).length).toBeGreaterThanOrEqual(2);
    // Human eval: single rater, not independent validation.
    expect(screen.getByText(/Agreement 0\.820/)).toBeInTheDocument();
    expect(screen.getByText(/Cohen kappa 0\.64/)).toBeInTheDocument();
    expect(screen.getAllByText(/single rater/i).length).toBeGreaterThanOrEqual(2);
    // Coverage snapshot.
    expect(screen.getByText(/Client 85\.90% lines/)).toBeInTheDocument();
    expect(screen.getByText(/server 84\.86% lines/)).toBeInTheDocument();
    // Limits and the way back to About.
    expect(screen.getByRole('heading', { name: /limits, plainly/i })).toBeInTheDocument();
    expect(screen.getByText(/not live user results/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'About' })).toHaveAttribute(
      'href',
      '/about'
    );
  });
});
