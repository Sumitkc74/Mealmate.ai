import { useDrag } from 'react-dnd';
import { useRef } from 'react';
import type { Recipe } from '@/types';
import { DRAG_TYPE_RECIPE, type RecipeDragItem } from './dnd';
import { cn } from '@/lib/cn';
import { recipeLifecycleNotice } from '@/lib/recipeLifecycleNotice';
import { recipeTotalMinutes } from '@/lib/recipeFilters';

interface DraggableRecipeProps {
  recipe: Recipe;
  /** Open the recipe-details popup (clicking the title). Dragging is unaffected. */
  onView?: (recipe: Recipe) => void;
}

export function DraggableRecipe({ recipe, onView }: DraggableRecipeProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [{ isDragging }, drag] = useDrag<RecipeDragItem, unknown, { isDragging: boolean }>(() => ({
    type: DRAG_TYPE_RECIPE,
    item: { id: recipe.id, title: recipe.title },
    collect: (monitor) => ({ isDragging: monitor.isDragging() }),
  }), [recipe.id, recipe.title]);
  drag(ref);

  const total = recipeTotalMinutes(recipe);
  return (
    <div
      ref={ref}
      className={cn(
        'cursor-grab rounded-md border border-gray-200 bg-white p-3 text-sm shadow-sm transition',
        'hover:border-brand-300 hover:shadow active:cursor-grabbing',
        isDragging && 'opacity-40'
      )}
    >
      <button
        type="button"
        onClick={() => onView?.(recipe)}
        aria-label={`View details for ${recipe.title}`}
        className="block w-full truncate text-left font-medium text-gray-900 hover:text-brand-700 hover:underline"
      >
        {recipe.title}
      </button>
      <div className="mt-0.5 text-xs font-mono text-text-muted">
        {total} min · {recipe.servings} serv
      </div>
      {recipeLifecycleNotice(recipe) && (
        <p className="mt-1 text-xs text-text">{recipeLifecycleNotice(recipe)}</p>
      )}
    </div>
  );
}
