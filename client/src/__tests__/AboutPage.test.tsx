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
    expect(screen.getByText(/Express and TypeScript/)).toBeInTheDocument();
    expect(screen.getByText(/FastAPI/)).toBeInTheDocument();
    expect(screen.getByText(/MongoDB Atlas/)).toBeInTheDocument();
    expect(screen.getByText(/GitHub Actions/)).toBeInTheDocument();
    expect(screen.getByText(/Sumit K C, Thao Bui/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/Sumitkc74/Mealmate.ai'
    );
  });
});
