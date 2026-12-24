import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  validateAllergenClaims,
  validateNutrition,
  validateRecipeData,
} from '@/lib/recipeValidation';
import * as XLSX from 'xlsx';
import { parseRecipeSpreadsheet } from '@/lib/recipeImportParser';

function parseRows(rows: string[][]) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Sheet1');
  return parseRecipeSpreadsheet(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
}
import { UndoToast, useUndoToast } from '@/components/ui/UndoToast';
import { AiGeneratedBadge } from '@/components/recipes/AiGeneratedBadge';
import { AppLayout } from '@/components/layout/AppLayout';
import { buttonClasses } from '@/components/ui/Button';

describe('nutrition validation', () => {
  it('blocks negative and absurd per-serving values', () => {
    expect(validateNutrition({ calories: -10 }).errors).toHaveLength(1);
    expect(validateNutrition({ protein: 900 }).errors[0]).toMatch(/too high/);
    expect(validateNutrition({ calories: 450, protein: 20, carbs: 50, fat: 15 }).errors).toEqual([]);
  });

  it('warns (does not block) when calories disagree with macros', () => {
    const check = validateNutrition({ calories: 100, protein: 40, carbs: 40, fat: 40 });
    expect(check.errors).toEqual([]);
    expect(check.warnings[0]).toMatch(/do not match/);
  });
});

describe('allergen claim validation', () => {
  it('blocks a gluten-free tag with flour, allows almond flour', () => {
    expect(
      validateAllergenClaims(['gluten-free'], ['wheat flour', 'eggs']).errors
    ).toHaveLength(1);
    expect(
      validateAllergenClaims(['gluten-free'], ['almond flour', 'eggs']).errors
    ).toEqual([]);
  });

  it('blocks vegan with chicken and dairy-free with cheese', () => {
    expect(validateAllergenClaims(['vegan'], ['chicken breast']).errors).toHaveLength(1);
    expect(validateAllergenClaims(['dairy-free'], ['cheddar cheese']).errors).toHaveLength(1);
    expect(validateAllergenClaims(['vegan'], ['tofu', 'coconut milk']).errors).toEqual([]);
  });

  it('combines nutrition and claim checks', () => {
    const check = validateRecipeData({
      tags: ['nut-free'],
      ingredientNames: ['peanut butter'],
      nutrition: { calories: -1 },
    });
    expect(check.errors).toHaveLength(2);
  });
});

describe('import validation', () => {
  const header = ['Title', 'Ingredients', 'Instructions', 'Image URL', 'Tags', 'Calories', 'Protein'];
  it('rejects a row whose tag contradicts its ingredients', () => {
    const result = parseRows([
      header,
      ['Bread', 'wheat flour; water', 'Bake it', 'https://example.com/b.jpg', 'gluten-free', '200', '5'],
    ]);
    expect(result.results[0]?.isValid).toBe(false);
    expect(result.results[0]?.errors.join(' ')).toMatch(/gluten-free/);
  });

  it('rejects negative nutrition instead of flipping it positive', () => {
    const result = parseRows([
      header,
      ['Soup', 'water; salt', 'Boil', 'https://example.com/s.jpg', '', '-50', '2'],
    ]);
    expect(result.results[0]?.isValid).toBe(false);
    expect(result.results[0]?.errors.join(' ')).toMatch(/negative/);
  });
});

function UndoHarness({ onUndo }: { onUndo: () => void }) {
  const undo = useUndoToast(1000);
  return (
    <div>
      <button type="button" onClick={() => undo.showUndo('Removed eggs', onUndo)}>
        remove
      </button>
      <UndoToast toast={undo.toast} onDismiss={undo.dismiss} />
    </div>
  );
}

describe('undo toast', () => {
  it('shows an undo action, runs it once, and dismisses', () => {
    const onUndo = vi.fn();
    render(<UndoHarness onUndo={onUndo} />);
    fireEvent.click(screen.getByText('remove'));
    expect(screen.getByRole('status')).toHaveTextContent('Removed eggs');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('auto-dismisses after the timeout', () => {
    vi.useFakeTimers();
    try {
      render(<UndoHarness onUndo={vi.fn()} />);
      fireEvent.click(screen.getByText('remove'));
      expect(screen.getByRole('status')).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(1100);
      });
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('AI badge', () => {
  it('labels AI recipes, AI images, both, and neither', () => {
    const { rerender } = render(<AiGeneratedBadge recipe={{ source: 'ai-generated' }} />);
    expect(screen.getByText('AI generated')).toBeInTheDocument();
    rerender(<AiGeneratedBadge recipe={{ source: 'user', imageSource: 'pollinations' }} />);
    expect(screen.getByText('AI image')).toBeInTheDocument();
    rerender(
      <AiGeneratedBadge recipe={{ source: 'ai-generated', imageSource: 'pollinations' }} />
    );
    expect(screen.getByText(/AI generated · AI image/)).toBeInTheDocument();
    rerender(<AiGeneratedBadge recipe={{ source: 'seed', imageSource: 'wikimedia' }} />);
    expect(screen.queryByText(/AI/)).not.toBeInTheDocument();
  });
});

describe('app shell accessibility + button hierarchy', () => {
  it('has a skip link to the main landmark', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <AppLayout />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const skip = screen.getByRole('link', { name: 'Skip to main content' });
    expect(skip).toHaveAttribute('href', '#main-content');
    expect(document.getElementById('main-content')).not.toBeNull();
  });

  it('primary and secondary button classes differ and share focus ring', () => {
    expect(buttonClasses('primary')).toContain('bg-ink');
    expect(buttonClasses('secondary')).toContain('bg-card');
    expect(buttonClasses('primary')).toContain('focus-visible:ring-2');
    expect(buttonClasses('secondary')).toContain('focus-visible:ring-2');
  });
});
