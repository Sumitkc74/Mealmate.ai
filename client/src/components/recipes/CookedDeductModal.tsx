import { useState, useMemo, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/Button';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { canonicalIngredientName, deductFromPantry } from '@/lib/ingredientMatch';
import { useUpdateProfile } from '@/hooks/useProfile';
import type { CookingHistoryEntry, Nutrition } from '@/types';

interface CookedDeductModalProps {
  isOpen: boolean;
  onClose: () => void;
  recipeId: string;
  recipeTitle: string;
  recipeIngredients: Array<{ name: string; quantity?: number; unit?: string }>;
  servingsCooked?: number;
  /** Per-serving nutrition, snapshotted into the history entry. */
  nutritionPerServing?: Nutrition;
  onDeducted?: (count: number) => void;
}

export function CookedDeductModal({
  isOpen,
  onClose,
  recipeId,
  recipeTitle,
  recipeIngredients,
  servingsCooked = 2,
  nutritionPerServing,
  onDeducted,
}: CookedDeductModalProps) {
  const user = useAuthStore((s) => s.user);
  const guestPantry = useGuestStore((s) => s.pantry);
  const setGuestPantry = useGuestStore((s) => s.setPantry);
  const addGuestHistory = useGuestStore((s) => s.addCookingHistoryEntry);
  const updateProfile = useUpdateProfile();
  // Guests deduct from their local pantry and keep local history,
  // which migrates (ids remapped) on sign-in.
  const pantry = useMemo(
    () => (user ? user.pantry ?? [] : guestPantry),
    [user, guestPantry]
  );

  const [rating, setRating] = useState<number>(5);
  const [notes, setNotes] = useState<string>('');

  // Match recipe ingredients against pantry items by canonical name
  // (exact, never substring: egg does not match eggplant). One row per
  // pantry item even if several recipe lines match it.
  const { matchedItems, missingIngredients } = useMemo(() => {
    const recipeByCanonical = new Map<
      string,
      { name: string; amounts: Array<{ quantity: number; unit?: string }> }
    >();
    for (const r of recipeIngredients) {
      const key = canonicalIngredientName(r.name);
      if (!key) continue;
      // Keep every duplicate recipe line's amount: deductFromPantry
      // sums the ones comparable with the pantry entry's unit and
      // ignores incomparable ones, so a first line in cloves cannot
      // shadow a second line in grams (or vice versa).
      let entry = recipeByCanonical.get(key);
      if (!entry) {
        entry = { name: r.name, amounts: [] };
        recipeByCanonical.set(key, entry);
      }
      if (r.quantity !== undefined) {
        entry.amounts.push({ quantity: r.quantity, unit: r.unit });
      }
    }
    const matched: Array<{
      pantryIndex: number;
      pantryName: string;
      recipeName: string;
      quantity?: string;
      unit?: string;
      recipeAmounts: Array<{ quantity: number; unit?: string }>;
    }> = [];
    const matchedCanonical = new Set<string>();
    pantry.forEach((pItem, pIdx) => {
      const key = canonicalIngredientName(pItem.ingredient);
      const r = recipeByCanonical.get(key);
      if (!r) return;
      matchedCanonical.add(key);
      matched.push({
        pantryIndex: pIdx,
        pantryName: pItem.ingredient,
        recipeName: r.name,
        quantity: pItem.quantity,
        unit: pItem.unit,
        recipeAmounts: r.amounts,
      });
    });
    const missing = [...recipeByCanonical.entries()]
      .filter(([key]) => !matchedCanonical.has(key))
      .map(([, r]) => r);
    return { matchedItems: matched, missingIngredients: missing };
  }, [pantry, recipeIngredients]);

  // Selected pantry item indices to deduct. Nothing is pre-checked:
  // pantry items may be there for another recipe, so the user explicitly
  // ticks what to remove (or saves without removing anything).
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(
    () => new Set()
  );
  const keepButtonRef = useRef<HTMLButtonElement>(null);

  // Start each opening with nothing ticked, focus the safe choice
  // ("Save without removing"), and let Escape cancel.
  useEffect(() => {
    if (!isOpen) return;
    setSelectedIndices(new Set());
    keepButtonRef.current?.focus();
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  function toggleIndex(idx: number) {
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) {
        next.delete(idx);
      } else {
        next.add(idx);
      }
      return next;
    });
  }

  async function handleConfirm(deductPantry: boolean) {
    const deductions =
      deductPantry && selectedIndices.size > 0
        ? matchedItems.filter((m) => selectedIndices.has(m.pantryIndex))
        : [];
    const remainingPantry = deductFromPantry(pantry, deductions);

    const newHistoryEntry: CookingHistoryEntry = {
      recipeId,
      recipeTitle,
      cookedAt: new Date().toISOString(),
      servingsCooked,
      nutritionPerServing,
      rating: rating > 0 ? rating : undefined,
      notes: notes.trim() ? notes.trim() : undefined,
    };

    if (user) {
      // Trim oldest at the 500 cap instead of failing the save.
      const nextHistory = [...(user.cookingHistory || []), newHistoryEntry].slice(-500);
      await updateProfile.mutateAsync({
        pantry: remainingPantry,
        cookingHistory: nextHistory,
      });
    } else {
      setGuestPantry(remainingPantry);
      addGuestHistory(newHistoryEntry);
    }

    if (onDeducted) {
      onDeducted(deductions.length);
    }
    onClose();
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cooked-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/50"
    >
      <div className="relative w-full max-w-lg rounded-lg bg-card p-5 border sm:p-6 border-line max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line pb-4">
          <div>
            <h2 id="cooked-modal-title" className="font-serif text-lg font-bold text-text">
              Mark as cooked
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              Save <span className="font-medium text-text">{recipeTitle}</span> to your cooking history. Do you want to remove its ingredients from your pantry too?
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-text-muted hover:text-text font-mono text-xs"
            aria-label="Close"
          >
            Close
          </button>
        </div>

        {/* Body */}
        <div className="py-4 space-y-4">
          <>
            {!user && (
              <p className="text-xs text-text-muted">
                As a guest, this saves to your cooking history and
                pantry in this browser, and moves to your account when you
                sign in.
              </p>
            )}
              {/* Rating & Notes Card */}
              <div className="rounded border border-line bg-canvas p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-text">
                    Rate this meal:
                  </span>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        onClick={() => setRating(star)}
                        className={`px-2 py-0.5 rounded text-xs font-mono border transition-colors ${
                          star <= rating
                            ? 'bg-ink text-canvas border-ink'
                            : 'bg-card text-text-muted border-line hover:border-text-muted'
                        }`}
                        aria-label={`Rate ${star} stars`}
                      >
                        {star}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="text-[11px] font-medium text-text-muted block mb-1">
                    Personal Chef Notes (optional)
                  </label>
                  <textarea
          name="cooked-notes"
                    rows={2}
                    placeholder="e.g. Added extra garlic, cooked 2 mins less. Family loved it!"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="min-h-20 w-full rounded border border-line bg-card px-3.5 py-2.5 text-base sm:text-sm text-text placeholder:text-text-muted focus:outline-none focus:border-terracotta"
                  />
                </div>
              </div>

              {/* Matched Pantry Items */}
              {matchedItems.length > 0 ? (
                <div className="rounded border border-line bg-canvas p-3.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-mono font-semibold uppercase tracking-wider text-text">
                      Pantry items you used ({matchedItems.length})
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        if (selectedIndices.size === matchedItems.length) {
                          setSelectedIndices(new Set());
                        } else {
                          setSelectedIndices(new Set(matchedItems.map((m) => m.pantryIndex)));
                        }
                      }}
                      className="text-[11px] font-medium text-terracotta hover:underline"
                    >
                      {selectedIndices.size === matchedItems.length ? 'Deselect All' : 'Select All'}
                    </button>
                  </div>
                  <p className="text-xs text-text-muted mt-1">
                    Nothing is removed unless you check it — check only the
                    items you used up.
                  </p>

                  <div className="mt-3 space-y-1.5 max-h-40 overflow-y-auto">
                    {matchedItems.map((m) => {
                      const isChecked = selectedIndices.has(m.pantryIndex);
                      return (
                        <label
                          key={m.pantryIndex}
                          className={`flex items-center justify-between p-2 rounded cursor-pointer border text-xs ${
                            isChecked
                              ? 'bg-card border-terracotta text-text'
                              : 'bg-card/40 border-line text-text-muted opacity-60'
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <input
          name="deduct-ingredient"
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleIndex(m.pantryIndex)}
                              className="rounded border-line text-terracotta focus:ring-terracotta"
                            />
                            <span className="font-medium capitalize">
                              {m.pantryName}
                            </span>
                          </div>
                          {m.quantity && (
                            <span className="text-[11px] font-mono text-text-muted">
                              {m.recipeAmounts.length > 0
                                ? `uses ${m.recipeAmounts
                                    .map((a) => `${a.quantity} ${a.unit || ''}`.trim())
                                    .join(' + ')} of `
                                : ''}
                              {m.quantity} {m.unit || ''}
                            </span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="rounded border border-line bg-canvas p-4 text-center space-y-1.5">
                  <p className="text-xs font-medium text-text">
                    No matching ingredients currently in your pantry.
                  </p>
                  <p className="text-[11px] text-text-muted">
                    You can still save this to your cooking history.
                  </p>
                </div>
              )}

              {missingIngredients.length > 0 && matchedItems.length > 0 && (
                <div className="rounded border border-line bg-canvas p-2.5">
                  <h4 className="text-[10px] font-mono uppercase tracking-wider text-text-muted">
                    Other Ingredients (Not in Pantry)
                  </h4>
                  <p className="text-xs text-text-muted mt-0.5">
                    {missingIngredients.map((i) => i.name).join(', ')}
                  </p>
                </div>
              )}
          </>
        </div>

        {/* Footer */}
        <div className="border-t border-line pt-4 flex flex-wrap items-center justify-end gap-2.5">
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>

          <>
              {matchedItems.length > 0 && (
                <Button
                  ref={keepButtonRef}
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={updateProfile.isPending}
                  onClick={() => handleConfirm(false)}
                >
                  Keep pantry as is — save without removing
                </Button>
              )}
              <Button
                ref={matchedItems.length === 0 ? keepButtonRef : undefined}
                type="button"
                size="sm"
                loading={updateProfile.isPending}
                onClick={() => handleConfirm(matchedItems.length > 0)}
                disabled={matchedItems.length > 0 && selectedIndices.size === 0}
                className="bg-ink hover:bg-terracotta text-canvas"
              >
                {matchedItems.length > 0
                  ? selectedIndices.size > 0
                    ? `Remove ${selectedIndices.size} checked ${selectedIndices.size === 1 ? 'item' : 'items'} & save`
                    : 'Remove checked items & save'
                  : 'Save to cooking history'}
              </Button>
          </>
        </div>
      </div>
    </div>
  );
}
