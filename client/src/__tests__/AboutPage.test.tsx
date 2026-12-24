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
    expect(screen.getByText(/GitHub Actions/)).toBeInTheDocument();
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
    expect(screen.getByRole('link', { name: 'GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/Sumitkc74/Mealmate.ai'
    );
  });
});
