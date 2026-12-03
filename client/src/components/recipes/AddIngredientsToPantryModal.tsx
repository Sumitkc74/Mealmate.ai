import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { useUpdateProfile } from '@/hooks/useProfile';
import { categorizeIngredient } from '@/lib/guestPlan';
import { extractErrorMessage } from '@/lib/api';
import { formatQuantity } from '@/lib/recipeScaler';
import type { Ingredient, PantryItem } from '@/types';

interface AddIngredientsToPantryModalProps {
  isOpen: boolean;
  onClose: () => void;
  recipeTitle: string;
  /** Ingredients already scaled to the servings shown on the page. */
  ingredients: Ingredient[];
  servings: number;
}

/** Shelf-life estimates (days) by category, mirroring the grocery
 * transfer-to-pantry defaults. */
const SHELF_LIFE_DAYS: Record<string, number> = {
  produce: 5,
  dairy: 7,
  meat: 3,
  seafood: 2,
  bakery: 5,
  frozen: 180,
  pantry: 90,
  beverages: 30,
  snacks: 60,
  spices: 365,
  other: 14,
};

function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/^(fresh|dry|dried|chopped|diced|sliced|minced|grated|crushed)\s+/g, '')
    .replace(/(s|es)$/g, '');
}

function isAlreadyInPantry(ingredientName: string, pantry: PantryItem[]): boolean {
  const target = normalizeName(ingredientName);
  return pantry.some((item) => {
    const existing = normalizeName(item.ingredient);
    return existing === target || existing.includes(target) || target.includes(existing);
  });
}

export function AddIngredientsToPantryModal({
  isOpen,
  onClose,
  recipeTitle,
  ingredients,
  servings,
}: AddIngredientsToPantryModalProps) {
  const user = useAuthStore((s) => s.user);
  const guestPantry = useGuestStore((s) => s.pantry);
  const setGuestPantry = useGuestStore((s) => s.setPantry);
  const updateProfile = useUpdateProfile();

  const pantry = user ? user.pantry ?? [] : guestPantry;

  // One row per distinct ingredient; duplicates within the recipe itself
  // collapse to the first occurrence.
  const rows = useMemo(() => {
    const seen = new Set<string>();
    return ingredients
      .filter((ing) => {
        const key = normalizeName(ing.name);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((ing) => ({
        ingredient: ing,
        alreadyInPantry: isAlreadyInPantry(ing.name, pantry),
      }));
    // Pantry identity only matters when the modal opens; re-deriving on
    // every pantry change would flip rows to "already in pantry" right
    // after a successful add, hiding the success state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ingredients, isOpen]);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [addedCount, setAddedCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  // (Re)initialise selection each time the modal opens: everything not
  // already in the pantry starts checked — the user asked to add these.
  const [wasOpen, setWasOpen] = useState(false);
  if (isOpen && !wasOpen) {
    setWasOpen(true);
    setSelected(
      new Set(rows.filter((r) => !r.alreadyInPantry).map((r) => r.ingredient.name))
    );
    setAddedCount(null);
    setError(null);
  } else if (!isOpen && wasOpen) {
    setWasOpen(false);
  }

  if (!isOpen) return null;

  function toggle(name: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  async function handleConfirm() {
    const now = new Date();
    const additions: PantryItem[] = rows
      .filter((r) => !r.alreadyInPantry && selected.has(r.ingredient.name))
      .map(({ ingredient }) => {
        const category = categorizeIngredient(ingredient.name);
        const days = SHELF_LIFE_DAYS[category] ?? 14;
        return {
          ingredient: ingredient.name,
          quantity:
            ingredient.quantity !== undefined
              ? String(ingredient.quantity)
              : undefined,
          unit: ingredient.unit,
          category,
          addedAt: now.toISOString(),
          expiresAt: new Date(
            now.getTime() + days * 24 * 60 * 60 * 1000
          ).toISOString(),
        };
      });
    if (additions.length === 0) return;
    setError(null);
    try {
      if (user) {
        await updateProfile.mutateAsync({
          pantry: [...(user.pantry ?? []), ...additions],
        });
      } else {
        setGuestPantry([...guestPantry, ...additions]);
      }
      setAddedCount(additions.length);
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not add ingredients to your pantry'));
    }
  }

  const selectableCount = rows.filter((r) => !r.alreadyInPantry).length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-to-pantry-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4"
    >
      <div className="relative max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border border-line bg-card p-6">
        <div className="flex items-center justify-between border-b border-line pb-4">
          <div>
            <h2
              id="add-to-pantry-title"
              className="font-serif text-lg font-bold text-text"
            >
              Add ingredients to pantry
            </h2>
            <p className="mt-0.5 text-xs text-text-muted">
              From <span className="font-medium text-text">{recipeTitle}</span> ·{' '}
              {servings} {servings === 1 ? 'serving' : 'servings'}
              {!user && ' · saved in this browser'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 font-mono text-xs text-text-muted hover:text-text"
            aria-label="Close"
          >
            Close
          </button>
        </div>

        {addedCount !== null ? (
          <div className="space-y-3 py-6 text-center">
            <p className="text-sm font-medium text-text">
              Added {addedCount} {addedCount === 1 ? 'item' : 'items'} to your
              pantry.
            </p>
            <p className="text-xs text-text-muted">
              <Link
                to="/pantry"
                onClick={onClose}
                className="font-semibold text-terracotta underline hover:text-ink"
              >
                View pantry
              </Link>
            </p>
          </div>
        ) : (
          <div className="space-y-1.5 py-4">
            {rows.map(({ ingredient, alreadyInPantry }) => {
              const isChecked = selected.has(ingredient.name);
              return (
                <label
                  key={ingredient.name}
                  className={`flex items-center justify-between rounded border p-2 text-xs ${
                    alreadyInPantry
                      ? 'cursor-not-allowed border-line bg-card/40 text-text-muted opacity-60'
                      : isChecked
                        ? 'cursor-pointer border-terracotta bg-card text-text'
                        : 'cursor-pointer border-line bg-card/40 text-text-muted'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={!alreadyInPantry && isChecked}
                      disabled={alreadyInPantry}
                      onChange={() => toggle(ingredient.name)}
                      className="rounded border-line text-terracotta focus:ring-terracotta"
                    />
                    <span className="font-medium capitalize">{ingredient.name}</span>
                    {alreadyInPantry && (
                      <span className="text-[11px] italic">already in pantry</span>
                    )}
                  </span>
                  {ingredient.quantity !== undefined && (
                    <span className="font-mono text-[11px] text-text-muted">
                      {formatQuantity(ingredient.quantity)} {ingredient.unit || ''}
                    </span>
                  )}
                </label>
              );
            })}
            {selectableCount === 0 && (
              <p className="pt-2 text-center text-xs text-text-muted">
                Everything from this recipe is already in your pantry.
              </p>
            )}
            {error && (
              <p role="alert" className="pt-2 text-xs text-red-700">
                {error}
              </p>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
          {addedCount !== null ? (
            <Button type="button" size="sm" onClick={onClose}>
              Done
            </Button>
          ) : (
            <>
              <Button type="button" variant="secondary" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                loading={updateProfile.isPending}
                disabled={selected.size === 0}
                onClick={handleConfirm}
                className="bg-ink text-canvas hover:bg-terracotta"
              >
                Add {selected.size} to pantry
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
