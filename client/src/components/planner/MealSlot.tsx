import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { useDrop } from 'react-dnd';
import type { DayName, Recipe, Slot } from '@/types';
import { DRAG_TYPE_RECIPE, type RecipeDragItem } from './dnd';
import { cn } from '@/lib/cn';
import { MAX_ITEMS_PER_SLOT, slotItemId } from '@/lib/mealPlanSlots';

interface MealSlotProps {
  day: DayName;
  slot: Slot;
  /** Every recipe in this box (up to 6). Bare ids show as a plain item. */
  items: Array<Recipe | string>;
  onAssign: (recipeId: string) => void;
  onRemove: (recipeId: string) => void;
  onPickRequest: () => void;
  disabled?: boolean;
}

const slotLabel: Record<Slot, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  drinks: 'Drinks',
  snacks: 'Snacks',
};

export function MealSlot({
  day,
  slot,
  items,
  onAssign,
  onRemove,
  onPickRequest,
  disabled,
}: MealSlotProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [{ isOver, canDrop }, drop] = useDrop<
    RecipeDragItem,
    unknown,
    { isOver: boolean; canDrop: boolean }
  >(() => ({
    accept: DRAG_TYPE_RECIPE,
    canDrop: () => !disabled,
    drop: (item) => {
      onAssign(item.id);
    },
    collect: (monitor) => ({
      isOver: monitor.isOver(),
      canDrop: monitor.canDrop(),
    }),
  }));
  drop(ref);

  const filled = items.length > 0;
  const full = items.length >= MAX_ITEMS_PER_SLOT;

  return (
    <div
      ref={ref}
      data-testid={`slot-${day}-${slot}`}
      className={cn(
        'flex min-h-[96px] min-w-0 flex-col rounded-xl border p-2.5 text-xs transition lg:p-1.5',
        filled
          ? 'border-brand-200 bg-brand-50/60'
          : 'border-dashed border-line-strong bg-canvas',
        isOver && canDrop && 'ring-2 ring-brand-400 ring-offset-1',
        disabled && 'opacity-60'
      )}
    >
      <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-ink-mute lg:text-[9px] lg:tracking-normal">
        <span className="truncate">{slotLabel[slot]}</span>
        {filled && (
          <span className="shrink-0 normal-case tracking-normal">
            {items.length}/{MAX_ITEMS_PER_SLOT}
          </span>
        )}
      </div>

      {filled && (
        <ul className="flex min-w-0 flex-col gap-1">
          {items.map((item) => {
            const id = slotItemId(item);
            const recipe = typeof item === 'string' ? null : item;
            const title = recipe?.title ?? 'Scheduled recipe';
            return (
              <li key={id ?? title} className="flex min-w-0 items-start gap-0.5">
                {recipe && id ? (
                  <Link
                    to={`/recipes/${id}`}
                    className="flex min-w-0 flex-1 flex-col rounded-sm outline-none transition hover:bg-canvas focus-visible:ring-2 focus-visible:ring-brand-400"
                    aria-label={`Open recipe ${title}`}
                  >
                    <p className="line-clamp-2 break-words text-sm font-medium text-ink hover:text-brand-700 lg:text-xs">
                      {title}
                    </p>
                    <p className="text-[10px] text-ink-soft">
                      {(recipe.prepTime ?? 0) + (recipe.cookTime ?? 0)} min
                    </p>
                  </Link>
                ) : (
                  <p className="min-w-0 flex-1 break-words text-sm font-medium text-ink lg:text-xs">
                    {title}
                  </p>
                )}
                {id && (
                  <button
                    onClick={() => onRemove(id)}
                    disabled={disabled}
                    aria-label={`Remove ${title} from ${slot} on ${day}`}
                    className="-mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-base leading-none text-ink-mute transition hover:bg-card hover:text-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed lg:h-6 lg:w-6"
                  >
                    ×
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <button
        onClick={onPickRequest}
        disabled={disabled}
        title={full ? `This box is full. You can add up to ${MAX_ITEMS_PER_SLOT} recipes.` : undefined}
        className={cn(
          'flex items-center justify-center rounded-lg font-medium text-ink-mute transition hover:bg-card hover:text-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed',
          filled ? 'mt-1 min-h-[32px]' : 'min-h-[44px] flex-1'
        )}
      >
        + Add
      </button>
    </div>
  );
}
