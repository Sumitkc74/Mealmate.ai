import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { useDrop } from 'react-dnd';
import type { DayName, Recipe, Slot } from '@/types';
import { DRAG_TYPE_RECIPE, type RecipeDragItem } from './dnd';
import { cn } from '@/lib/cn';
import { recipeTotalMinutes } from '@/lib/recipeFilters';
import {
  MAX_ITEMS_PER_SLOT,
  MAX_PORTIONS,
  MIN_PORTIONS,
  isValidPortions,
  slotItemId,
} from '@/lib/mealPlanSlots';

interface MealSlotProps {
  day: DayName;
  slot: Slot;
  /** Every recipe in this box (up to 6). Bare ids show as a plain item. */
  items: Array<Recipe | string>;
  onAssign: (recipeId: string) => void;
  onRemove: (recipeId: string) => void;
  /** Explicit servings to cook per recipe id in this box (sparse). */
  portions?: Record<string, number>;
  /** Default servings to cook when no explicit portions (household). */
  householdSize?: number;
  /** Set servings to cook (1-8) for one recipe in this box. */
  onPortionsChange?: (recipeId: string, portions: number) => void;
  onPickRequest: () => void;
  disabled?: boolean;
  /** Past day: view only, no add/remove controls. */
  readOnly?: boolean;
  className?: string;
}

const slotLabel: Record<Slot, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  drinks: 'Dinner',
  snacks: 'Snacks',
};

export function MealSlot({
  day,
  slot,
  items,
  onAssign,
  onRemove,
  portions,
  householdSize,
  onPortionsChange,
  onPickRequest,
  disabled,
  readOnly,
  className,
}: MealSlotProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [{ isOver, canDrop }, drop] = useDrop<
    RecipeDragItem,
    unknown,
    { isOver: boolean; canDrop: boolean }
  >(() => ({
    accept: DRAG_TYPE_RECIPE,
    canDrop: () => !disabled && !readOnly,
    drop: (item) => {
      onAssign(item.id);
    },
    collect: (monitor) => ({
      isOver: monitor.isOver(),
      canDrop: monitor.canDrop(),
    }),
    // Without deps the drop handler keeps the first render's
    // onAssign (stale plan), so a second drop into the same box
    // was lost. Recreate the spec when the handler changes.
  }), [disabled, readOnly, onAssign]);
  drop(ref);

  const filled = items.length > 0;
  const full = items.length >= MAX_ITEMS_PER_SLOT;

  return (
    <div
      ref={ref}
      data-testid={`slot-${day}-${slot}`}
      aria-label={`${day} ${slotLabel[slot]}`}
      className={cn(
        'flex min-h-[72px] min-w-0 flex-col rounded-xl border p-3 text-xs transition sm:p-2.5 lg:min-h-[64px] lg:p-2',
        filled
          ? 'border-brand-200 bg-brand-50/60'
          : 'border-dashed border-line-strong bg-canvas',
        isOver && canDrop && 'ring-2 ring-brand-400 ring-offset-1',
        disabled && 'opacity-60',
        className
      )}
    >
      {/* Meal label inside the box on phones only: the mobile daily
          view has no column headers. Wider screens use the header. */}
      <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-ink-mute sm:hidden">
        {slotLabel[slot]}
      </p>
      {filled && (
        <div className="mb-2 flex items-center justify-end text-[10px] font-semibold text-ink-mute">
          <span className="shrink-0">
            {items.length}/{MAX_ITEMS_PER_SLOT}
          </span>
        </div>
      )}

      {filled && (
        <ul className="flex min-w-0 flex-col gap-2.5">
          {items.map((item) => {
            const id = slotItemId(item);
            const recipe = typeof item === 'string' ? null : item;
            const title = recipe?.title ?? 'Scheduled recipe';
            // Servings to cook: explicit portions, else the recipe's
            // own servings. Bare ids have no known default, so they
            // only show a stepper once portions were set elsewhere.
            const explicit = id ? portions?.[id] : undefined;
            const servingsToCook = isValidPortions(explicit)
              ? explicit
              : isValidPortions(householdSize)
                ? householdSize
                : recipe?.servings && recipe.servings > 0
                  ? recipe.servings
                  : null;
            return (
              <li key={id ?? title} className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 items-start gap-2">
                {recipe && id ? (
                  <Link
                    draggable={false}
                    to={`/recipes/${id}`}
                    className="flex min-w-0 flex-1 flex-col rounded-sm outline-none transition hover:bg-canvas focus-visible:ring-2 focus-visible:ring-brand-400"
                    aria-label={`Open recipe ${title}`}
                  >
                    <p className="line-clamp-2 break-words text-xs font-medium leading-tight text-ink hover:text-brand-700 sm:text-[13px] lg:text-[11px]">
                      {title}
                    </p>
                    <p className="text-[10px] text-ink-soft">
                      {recipeTotalMinutes(recipe)} min
                    </p>
                  </Link>
                ) : (
                  <p className="min-w-0 flex-1 break-words text-xs font-medium leading-tight text-ink sm:text-[13px] lg:text-[11px]">
                    {title}
                  </p>
                )}
                {id && !readOnly && (
                  <button
                    onClick={() => onRemove(id)}
                    disabled={disabled}
                    aria-label={`Remove ${title} from ${slot} on ${day}`}
                    className="-mr-1 flex h-7 w-7 shrink-0 sm:h-8 sm:w-8 items-center justify-center rounded-full text-base leading-none text-ink-mute transition hover:bg-card hover:text-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed lg:h-6 lg:w-6"
                  >
                    ×
                  </button>
                )}
                </div>
                {id && servingsToCook !== null && (
                  <div
                    className="flex flex-wrap items-center gap-2 text-[10px] text-ink-soft"
                    role="group"
                    aria-label={`Servings to cook for ${title} on ${day}`}
                  >
                    {!readOnly && onPortionsChange && (
                      <button
                        type="button"
                        onClick={() =>
                          onPortionsChange(
                            id,
                            Math.max(MIN_PORTIONS, Math.min(MAX_PORTIONS, servingsToCook - 1))
                          )
                        }
                        disabled={disabled || servingsToCook <= MIN_PORTIONS}
                        aria-label={`Cook fewer servings of ${title}`}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line bg-card text-sm leading-none text-ink-soft transition hover:text-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-40 lg:h-6 lg:w-6"
                      >
                        −
                      </button>
                    )}
                    <span aria-label={`${servingsToCook} servings to cook`}>
                      {servingsToCook} {servingsToCook === 1 ? 'serving' : 'servings'}
                    </span>
                    {!readOnly && onPortionsChange && (
                      <button
                        type="button"
                        onClick={() =>
                          onPortionsChange(
                            id,
                            Math.max(MIN_PORTIONS, Math.min(MAX_PORTIONS, servingsToCook + 1))
                          )
                        }
                        disabled={disabled || servingsToCook >= MAX_PORTIONS}
                        aria-label={`Cook more servings of ${title}`}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line bg-card text-sm leading-none text-ink-soft transition hover:text-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-40 lg:h-6 lg:w-6"
                      >
                        +
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {!readOnly && (
      <button
        onClick={onPickRequest}
        disabled={disabled}
        title={full ? `This box is full. You can add up to ${MAX_ITEMS_PER_SLOT} recipes.` : undefined}
        className={cn(
          'flex items-center justify-center rounded-lg font-medium text-ink-mute transition hover:bg-card hover:text-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed',
          filled ? 'mt-2 min-h-[36px] lg:min-h-[28px]' : 'min-h-[44px] flex-1 lg:min-h-[36px]'
        )}
      >
        + Add
      </button>
      )}
    </div>
  );
}
