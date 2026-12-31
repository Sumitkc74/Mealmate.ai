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
    expect(screen.getAllByText(/precision@5 0\.4333/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Similar recipes \(42 seeds\)/)).toBeInTheDocument();
    expect(screen.getByText(/Hit@5 0\.9762/)).toBeInTheDocument();
    expect(screen.getAllByText(/not comparable with the old ones/).length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText(/Allergen violations 0 of 272/)).toBeInTheDocument();
    expect(screen.getByText(/dietary-tag violations 0 of 90/)).toBeInTheDocument();
    // Expanded Gemini run, latest verifier/variability, real-photo vision.
    expect(screen.getByText(/47 of 48 passed/)).toBeInTheDocument();
    expect(screen.getByText(/Flag precision 0\.9583/)).toBeInTheDocument();
    expect(screen.getByText(/43 and 43 of 48 passed per repeat/)).toBeInTheDocument();
    expect(screen.getByText(/five cases failed both repeats/)).toBeInTheDocument();
    expect(screen.getAllByText(/image-level ingredient classification/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/not object detection/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/remain withdrawn/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/fridge-object \(62 classes\) strict precision 0\.5563/)).toBeInTheDocument();
    expect(screen.getByText(/Strict precision 0\.8101/)).toBeInTheDocument();
    expect(screen.getByText(/recall-prompt A\/B was measured and reverted/)).toBeInTheDocument();
    expect(screen.getByText(/vocabulary precision 0\.9387/)).toBeInTheDocument();
    expect(screen.getAllByText(/recall 0\.7357/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/strict F1 0\.7711 and vocabulary F1 0\.8249/)).toBeInTheDocument();
    expect(screen.getAllByText(/one fridge/).length).toBeGreaterThanOrEqual(2);
    // Human eval: author sheet plus independent evaluator (Dec 30).
    expect(screen.getByText(/Agreement 0\.820/)).toBeInTheDocument();
    expect(screen.getByText(/Cohen kappa 0\.64/)).toBeInTheDocument();
    expect(screen.getByText(/Independent human rating \(333 results, 75 searches\)/)).toBeInTheDocument();
    expect(screen.getAllByText(/Binish Kunwar/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Agreement 0\.7958/)).toBeInTheDocument();
    expect(screen.getByText(/kappa 0\.6965/)).toBeInTheDocument();
    // Coverage snapshot.
    expect(screen.getByText(/Client 85\.90% lines/)).toBeInTheDocument();
    expect(screen.getByText(/server 84\.86% lines/)).toBeInTheDocument();

    // Metric cards, comparison charts and report links (generated
    // from the checked-in report artifacts, not hand-typed).
    expect(screen.getByRole('heading', { name: 'Headline numbers' })).toBeInTheDocument();
    expect(screen.getByText('Search Hit@5')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Comparisons' })).toBeInTheDocument();
    expect(
      screen.getByText(/keyword vs meaning vs hybrid ranking \(75 queries, 134 recipes\)/i)
    ).toBeInTheDocument();
    expect(screen.getAllByText('Keyword only')).toHaveLength(3);
    expect(screen.getAllByText('Hybrid (both)')).toHaveLength(3);
    const reportLinks = screen.getAllByRole('link', { name: 'Full report' });
    expect(reportLinks.length).toBeGreaterThanOrEqual(5);
    expect(reportLinks[0]).toHaveAttribute(
      'href',
      'https://github.com/Sumitkc74/Mealmate.ai/blob/main/ai-service/eval/reports/ai_eval_report.md'
    );
    expect(
      screen
        .getAllByRole('link', { name: 'Report data (JSON)' })
        .some((link) =>
          link.getAttribute('href')?.endsWith('vision_eval_live_results.json')
        )
    ).toBe(true);
    // Limits and the way back to About.
    expect(screen.getByRole('heading', { name: /limits, plainly/i })).toBeInTheDocument();
    expect(screen.getByText(/not live user results/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'About' })).toHaveAttribute(
      'href',
      '/about'
    );
  });
});
