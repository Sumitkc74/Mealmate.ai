import { useEffect } from 'react';
import type { Recipe } from '@/types';
import { resolveImageUrl } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { AiGeneratedBadge } from '@/components/recipes/AiGeneratedBadge';
import { recipeTotalMinutes } from '@/lib/recipeFilters';

interface RecipeDetailModalProps {
  recipe: Recipe | null;
  onClose: () => void;
}

/**
 * Read-only recipe details in a popup, opened from the planner's recipe
 * list. Same overlay pattern as RecipePickerModal: backdrop click and
 * Escape close it; nothing here writes to the plan.
 */
export function RecipeDetailModal({ recipe, onClose }: RecipeDetailModalProps) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    if (recipe) window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [recipe, onClose]);

  if (!recipe) return null;

  const total = recipeTotalMinutes(recipe);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Recipe details: ${recipe.title}`}
      onClick={onClose}
    >
      <div
        className="flex max-h-[80vh] w-full max-w-md flex-col overflow-y-auto rounded-lg border border-line bg-card p-5 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-lg font-semibold text-ink">{recipe.title}</h2>
          <button
            onClick={onClose}
            aria-label="Close recipe details"
            className="shrink-0 rounded px-2.5 py-1.5 text-xs font-semibold text-ink-soft hover:bg-canvas-soft hover:text-ink"
          >
            Close
          </button>
        </div>

        {recipe.imageUrl && (
          <img
            src={resolveImageUrl(recipe.imageUrl)}
            alt={recipe.title}
            referrerPolicy="no-referrer"
            width={640}
            height={224}
            loading="lazy"
            decoding="async"
            className="mt-3 aspect-[16/10] max-h-56 w-full rounded-md object-cover object-center"
          />
        )}

        <AiGeneratedBadge recipe={recipe} className="mt-3" />
        <p className="mt-3 text-xs text-ink-soft">
          {total} min · {recipe.servings} serv
          {recipe.difficulty ? ` · ${recipe.difficulty}` : ''}
          {recipe.cuisine ? ` · ${recipe.cuisine}` : ''}
        </p>

        {recipe.description && (
          <p className="mt-2 text-sm text-ink-soft">{recipe.description}</p>
        )}

        <h3 className="mt-4 text-sm font-semibold text-ink">Ingredients</h3>
        {recipe.ingredients.length > 0 ? (
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-ink-soft">
            {recipe.ingredients.map((ing, i) => (
              <li key={`${ing.name}-${i}`}>
                {[ing.quantity, ing.unit, ing.name].filter(Boolean).join(' ')}
                {ing.notes ? ` (${ing.notes})` : ''}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-ink-soft">No ingredients listed.</p>
        )}

        <h3 className="mt-4 text-sm font-semibold text-ink">Steps</h3>
        {recipe.instructions.length > 0 ? (
          <ol className="mt-2 list-decimal space-y-2 pl-5 text-sm text-ink-soft">
            {recipe.instructions.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
        ) : (
          <p className="mt-1 text-sm text-ink-soft">No steps listed.</p>
        )}

        <div className="mt-5 flex justify-end">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}
