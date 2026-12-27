import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AboutPage } from '@/pages/AboutPage';

describe('AboutPage', () => {
  it('names the stack, team, and GitHub link', () => {
    render(
      <MemoryRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <AboutPage />
      </MemoryRouter>
    );
    expect(
      screen.getByRole('heading', { name: 'How MealMate is built' })
    ).toBeInTheDocument();
    expect(screen.getByText(/React 18 and TypeScript/)).toBeInTheDocument();
    expect(screen.getAllByText(/Express and TypeScript/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/FastAPI/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/MongoDB Atlas/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/GitHub Actions/).length).toBeGreaterThan(0);
    // Measured AI numbers with plain-English explanations and limits.
    expect(screen.getByRole('heading', { name: /how the ai is measured/i })).toBeInTheDocument();
    expect(screen.getByText(/75 search descriptions, 42 pantry/)).toBeInTheDocument();
    expect(screen.getByText(/Hit@5 0\.9467/)).toBeInTheDocument();
    expect(screen.getByText(/not comparable with the old ones/)).toBeInTheDocument();
    // RAG fallback run and the measured Gemini run both report this.
    expect(screen.getAllByText(/0 hallucinated dish names/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/Gemini answers \(8 scenarios\)/)).toBeInTheDocument();
    expect(screen.getByText(/Groundedness 1\.0/)).toBeInTheDocument();
    expect(screen.getByText(/0 of 272/)).toBeInTheDocument();
    expect(screen.getByText(/0 of 90 vegan\/vegetarian/)).toBeInTheDocument();
    expect(screen.getByText(/Hit@5 0\.8810/)).toBeInTheDocument();
    expect(screen.getByText(/no latency figure is quoted/)).toBeInTheDocument();
    expect(screen.getByText(/how often a right answer appears in the/)).toBeInTheDocument();
    expect(screen.getByText(/not as live user results/)).toBeInTheDocument();
    expect(screen.getByText(/Sumit K C, Thao Bui/)).toBeInTheDocument();
    // Architecture diagram boxes, abbreviations spelled out, decisions.
    expect(screen.getByRole('figure', { name: /architecture diagram/i })).toBeInTheDocument();
    expect(screen.getByText('Your browser')).toBeInTheDocument();
    expect(screen.getByText(/MealMate API server/)).toBeInTheDocument();
    expect(screen.getByText(/Database \(MongoDB Atlas\)/)).toBeInTheDocument();
    expect(screen.getByText(/Progressive Web App \(PWA\)/)).toBeInTheDocument();
    expect(screen.getByText(/JSON Web Token \(JWT\)/)).toBeInTheDocument();
    expect(screen.getByText(/term frequency–inverse document frequency \(TF-IDF\)/)).toBeInTheDocument();
    expect(screen.getByText(/retrieval-augmented generation \(RAG\)/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /challenges and decisions/i })).toBeInTheDocument();
    expect(screen.getByText(/Guests first, with no data lost on sign-in/)).toBeInTheDocument();
    expect(screen.getByText(/rolling week on screen, Monday weeks in storage/i)).toBeInTheDocument();
    expect(screen.getByText(/insert-only seed/)).toBeInTheDocument();
    expect(screen.getByText(/claimed before they run/)).toBeInTheDocument();
    expect(screen.getByText(/Rate limits that do not punish browsing/)).toBeInTheDocument();
    // Team section: all three members, shared areas as team work, and no
    // invented per-member roles.
    expect(screen.getByRole('heading', { name: 'The team' })).toBeInTheDocument();
    for (const name of ['Sumit K C', 'Thao Bui', 'Vishal Krishna Kumar']) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    }
    expect(screen.getAllByText(/CS628 Team T03 · City University of Seattle/)).toHaveLength(3);
    expect(
      screen.getByRole('heading', { name: 'What the team built together' })
    ).toBeInTheDocument();
    expect(screen.getByText('The website and guest experience')).toBeInTheDocument();
    expect(screen.getByText('The server and data')).toBeInTheDocument();
    expect(screen.getByText('The AI service')).toBeInTheDocument();
    expect(screen.getByText('Testing and delivery')).toBeInTheDocument();
    expect(screen.getByText(/built and reviewed as shared team work/)).toBeInTheDocument();
    // Sumit's contribution is stated exactly as on his portfolio; the
    // other members keep the shared areas, with no invented roles.
    expect(
      screen.getByText(
        /Sumit's contribution: the RAG service, API connections, React pantry interface, and assistant integration/
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Apart from Sumit's contribution above, these areas were/)
    ).toBeInTheDocument();
    // Dated coverage snapshot with the exact reproduce commands.
    expect(
      screen.getByText(
        /Test coverage re-measured in full on Dec 26, 2026: the website \(client, 810 tests passed, excluding test files\) was 85\.90% lines, 85\.90% statements, 76\.98% functions, and 80\.54% branches; the server \(853 tests passed\) was 84\.86% lines, 81\.88% statements, 85\.34% functions, and 69\.31% branches/
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/cd client && npm run test:coverage -- --minWorkers=1 --maxWorkers=1/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/cd server && npm run test:coverage -- --runInBand/)
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/Sumitkc74/Mealmate.ai'
    );
    // Recruiter demo path: guest steps link into the app, AI step to sign-up.
    expect(
      screen.getByRole('heading', { name: /try the demo in about five minutes/i })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Recipes' })).toHaveAttribute('href', '/recipes');
    expect(screen.getByRole('link', { name: 'Open Pantry' })).toHaveAttribute('href', '/pantry');
    expect(screen.getByRole('link', { name: 'Open Planner' })).toHaveAttribute('href', '/planner');
    expect(screen.getByRole('link', { name: 'Open Grocery' })).toHaveAttribute('href', '/grocery');
    expect(screen.getByRole('link', { name: 'Open Nutrition' })).toHaveAttribute('href', '/nutrition');
    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute('href', '/register');
    expect(screen.getByText(/No account is needed for the first five steps/)).toBeInTheDocument();
    // Performance/reliability + eval-limit transparency, no live-speed claim.
    expect(
      screen.getByRole('heading', { name: /performance and reliability/i })
    ).toBeInTheDocument();
    expect(screen.getByText(/core app keeps working when AI does not/i)).toBeInTheDocument();
    expect(screen.getByText(/no live speed figure/i)).toBeInTheDocument();
    expect(screen.getByText(/no comparable\s+quality score/)).toBeInTheDocument();
    // Real-photo vision disclaimer (not text descriptions) + eval link.
    expect(screen.queryByText(/measured on text descriptions rather than/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/precision 0\.9517, recall 0\.7102, F1 0\.8134/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/120 AICook fridge photos from one fridge/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Evaluation' })).toHaveAttribute(
      'href',
      '/evaluation'
    );
    expect(screen.getByRole('link', { name: 'GitHub Actions' })).toHaveAttribute(
      'href',
      'https://github.com/Sumitkc74/Mealmate.ai/actions'
    );
  });
});
