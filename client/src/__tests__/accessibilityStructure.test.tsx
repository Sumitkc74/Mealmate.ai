import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TermsPage } from '@/pages/TermsPage';
import { PageSkeleton, Skeleton } from '@/components/ui/Skeleton';
import groceryPageSource from '../pages/GroceryPage.tsx?raw';
import groceryDetailSource from '../pages/GroceryDetailPage.tsx?raw';
import nutritionPageSource from '../pages/NutritionPage.tsx?raw';
import plannerPageSource from '../pages/PlannerPage.tsx?raw';
import termsPageSource from '../pages/TermsPage.tsx?raw';
import confirmDialogSource from '../components/ui/ConfirmDialog.tsx?raw';
import recipePickerSource from '../components/planner/RecipePickerModal.tsx?raw';
import allergyDialogSource from '../components/planner/AllergyConfirmDialog.tsx?raw';
import snackDialogSource from '../components/planner/SnackConfirmDialog.tsx?raw';
import recipeDetailModalSource from '../components/planner/RecipeDetailModal.tsx?raw';

/**
 * Structural accessibility checks (no axe dependency in this repo):
 * heading order on the pages the Dec 2026 review flagged
 * (grocery / nutrition / planner / terms), dialog titles at h2 so
 * they sit under the page h1, and loading skeletons that announce
 * themselves instead of being silent grey boxes. Source-order scans
 * cover pages that need heavy data mocking to render; the terms
 * page and skeletons are checked in the rendered DOM.
 */
function headingLevels(source: string): number[] {
  return [...source.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
}

function expectNoHeadingSkip(levels: number[]) {
  expect(levels.length).toBeGreaterThan(0);
  for (let i = 1; i < levels.length; i += 1) {
    expect(levels[i]! - levels[i - 1]!).toBeLessThanOrEqual(1);
  }
}

describe('heading order (grocery, nutrition, planner, terms)', () => {
  it.each([
    ['GroceryPage', groceryPageSource],
    ['GroceryDetailPage', groceryDetailSource],
    ['NutritionPage', nutritionPageSource],
    ['PlannerPage', plannerPageSource],
    ['TermsPage', termsPageSource],
  ])('%s starts at h1 and never skips a level', (_name, source) => {
    const levels = headingLevels(source);
    expect(levels[0]).toBe(1);
    expect(levels.filter((l) => l === 1)).toHaveLength(1);
    expectNoHeadingSkip(levels);
  });

  it('terms page renders one h1 with ordered h2/h3 sections', () => {
    render(
      <MemoryRouter
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <TermsPage />
      </MemoryRouter>
    );
    const headings = screen.getAllByRole('heading');
    const levels = headings.map((h) => Number(h.tagName.slice(1)));
    expect(levels[0]).toBe(1);
    expect(levels.filter((l) => l === 1)).toHaveLength(1);
    expectNoHeadingSkip(levels);
    // Every heading has accessible text (no empty headings).
    for (const heading of headings) {
      expect(heading.textContent?.trim()).toBeTruthy();
    }
  });
});

describe('dialog titles sit under the page h1', () => {
  it.each([
    ['ConfirmDialog', confirmDialogSource],
    ['RecipePickerModal', recipePickerSource],
    ['AllergyConfirmDialog', allergyDialogSource],
    ['SnackConfirmDialog', snackDialogSource],
    ['RecipeDetailModal', recipeDetailModalSource],
  ])('%s title is an h2, subheads no deeper than h3', (_name, source) => {
    const levels = headingLevels(source);
    expect(levels[0]).toBe(2);
    expectNoHeadingSkip(levels);
  });
});

describe('loading skeletons announce themselves', () => {
  it('PageSkeleton is aria-busy with a label; blocks are aria-hidden', () => {
    const { container } = render(<PageSkeleton />);
    const busy = container.querySelector('[aria-busy="true"]');
    expect(busy).not.toBeNull();
    expect(busy).toHaveAttribute('aria-label', 'Loading page');
    // Decorative pulse blocks stay out of the accessibility tree.
    expect(
      container.querySelectorAll('[aria-hidden="true"]').length
    ).toBeGreaterThan(0);
  });

  it('a bare Skeleton block is aria-hidden', () => {
    const { container } = render(<Skeleton className="h-4 w-4" />);
    expect(container.firstChild).toHaveAttribute('aria-hidden', 'true');
  });

  it('planner/grocery/nutrition loading grids carry role=status', () => {
    expect(plannerPageSource).toContain('aria-label="Loading your meal plan"');
    expect(groceryPageSource).toContain('aria-label="Loading grocery lists"');
    expect(groceryDetailSource).toContain('aria-label="Loading grocery list"');
    expect(nutritionPageSource).toContain('aria-label="Loading nutrition"');
    for (const source of [
      plannerPageSource,
      groceryPageSource,
      groceryDetailSource,
      nutritionPageSource,
    ]) {
      expect(source).toContain('role="status"');
      expect(source).toContain('aria-busy="true"');
    }
  });
});
