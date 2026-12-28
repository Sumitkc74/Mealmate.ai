import { extractErrorMessage } from '@/lib/api';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useGenerateRecipe, useRecipes } from '@/hooks/useRecipes';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { useDebounce } from '@/hooks/useDebounce';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { recipeTotalMinutes } from '@/lib/recipeFilters';

interface RecipePickerModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  onPick: (recipeId: string) => void;
}

export function RecipePickerModal({ open, title, onClose, onPick }: RecipePickerModalProps) {
  const [search, setSearch] = useState('');
  const [genError, setGenError] = useState<string | null>(null);
  const debounced = useDebounce(search, 300);
  const { data, isLoading, isFetching } = useRecipes({
    q: debounced || undefined,
    limit: 20,
    page: 1,
  });
  const generate = useGenerateRecipe();
  const isAuthed = useAuthStore((s) => Boolean(s.user));

  // Guest recipes (saved in this browser) are merged into the pick list,
  // filtered by the same search.
  const guestRecipes = useGuestStore((s) => s.recipes);
  const matchingGuests = useMemo(() => {
    const q = debounced.trim().toLowerCase();
    return guestRecipes.filter((r) => {
      if (!q) return true;
      const hay = `${r.title} ${r.cuisine ?? ''} ${(r.tags ?? []).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [guestRecipes, debounced]);

  useEffect(() => {
    if (!open) {
      setSearch('');
      setGenError(null);
      generate.reset();
    }
    // We intentionally don't include `generate` in the dep array - calling
    // .reset() on every render would loop. Only run when `open` changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Clear stale errors as soon as the user edits the search box.
  useEffect(() => {
    if (genError) setGenError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    if (open) window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const trimmedSearch = debounced.trim();
  // keepPreviousData keeps the old list on screen while a new search
  // loads; say so instead of looking frozen, and never flash
  // "no results" for a search that has not answered yet.
  const searching = isFetching || search.trim() !== trimmedSearch;
  const noResults =
    !searching && data !== undefined && data.items.length === 0 && matchingGuests.length === 0;
  const canGenerate = trimmedSearch.length >= 3;

  async function handleGenerate() {
    if (!canGenerate || generate.isPending) return;
    setGenError(null);
    try {
      const { recipe } = await generate.mutateAsync({ query: trimmedSearch });
      // Immediately assign the freshly-generated recipe to the meal slot.
      onPick(recipe.id);
    } catch (err) {
      setGenError(extractErrorMessage(err, 'Could not generate a recipe. Please try again.'));
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className="flex max-h-[80vh] w-full max-w-md flex-col rounded-lg bg-card border border-line p-5 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-ink">{title}</h2>
          <button
            onClick={onClose}
            aria-label="Close"
            className="rounded px-2.5 py-1.5 text-ink-soft hover:bg-canvas-soft hover:text-ink text-xs font-semibold"
          >
            Close
          </button>
        </div>

        <div className="mt-3">
          <Input
            autoFocus
            aria-label="Search"
            placeholder="Search recipes…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <p aria-live="polite" className="mt-2 min-h-[1rem] text-xs text-ink-soft">
          {searching && !isLoading ? 'Searching…' : ''}
        </p>
        <ul aria-busy={searching} className={`mt-1.5 flex-1 space-y-2 overflow-y-auto ${searching && !isLoading ? 'opacity-60' : ''}`}>
          {isLoading &&
            Array.from({ length: 5 }).map((_, i) => (
              <li key={i} aria-hidden="true" className="flex items-center justify-between gap-3 p-3">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="ml-2 h-3 w-12 shrink-0" />
              </li>
            ))}
          {matchingGuests.length > 0 && (
            <li className="px-3 pt-2 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">
              Saved in this browser
            </li>
          )}
          {matchingGuests.map((r) => (
            <li key={r.id}>
              <button
                onClick={() => onPick(r.id)}
                className="flex w-full items-center justify-between gap-3 rounded p-3 text-left text-sm hover:bg-canvas-soft"
              >
                <span className="truncate font-medium text-ink">{r.title}</span>
                <span className="ml-2 shrink-0 text-xs text-ink-soft">
                  {recipeTotalMinutes(r)} min
                </span>
              </button>
            </li>
          ))}
          {data?.items.map((r) => (
            <li key={r.id}>
              <button
                onClick={() => onPick(r.id)}
                className="flex w-full items-center justify-between gap-3 rounded p-3 text-left text-sm hover:bg-canvas-soft"
              >
                <span className="truncate font-medium text-ink">{r.title}</span>
                <span className="ml-2 shrink-0 text-xs text-ink-soft">
                  {recipeTotalMinutes(r)} min
                </span>
              </button>
            </li>
          ))}
          {noResults && (
            <li className="space-y-3 p-4 text-sm">
              <p className="text-ink-soft">
                No recipes in your library match{' '}
                <span className="font-medium text-ink">
                  &ldquo;{trimmedSearch || search}&rdquo;
                </span>
                .
              </p>
              <p className="text-xs text-ink-soft">
                MealMate can generate a recipe draft for your search terms and assign
                it to this slot.
              </p>
            </li>
          )}
          <li className="space-y-3 p-4 text-sm">
            {!isAuthed ? (
              <p className="text-xs text-ink-soft">
                AI generation needs an account.{' '}
                <Link to="/login" className="font-semibold text-brand-700 underline" onClick={onClose}>
                  Sign in
                </Link>{' '}
                to generate a recipe for this search, or pick one above.
              </p>
            ) : canGenerate ? (
              <>
                <p className="text-ink-soft">
                  Can’t find the match? Generate a custom recipe based on{' '}
                  <span className="font-medium text-ink">{trimmedSearch || search}</span>.
                </p>
                <button
                  type="button"
                  onClick={handleGenerate}
                  disabled={generate.isPending}
                  className="flex w-full items-center justify-center gap-2 rounded bg-brand-600 px-4 py-2 text-sm font-semibold text-white border border-brand-700 shadow-sm transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {generate.isPending ? (
                    <>
                      <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" />
                      Generating…
                    </>
                  ) : (
                    <>Generate &ldquo;{trimmedSearch || search}&rdquo;</>
                  )}
                </button>
                {genError && (
                  <p className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">
                    {genError}
                  </p>
                )}
              </>
            ) : (
              <p className="text-xs text-gray-500">
                Type at least 3 characters to generate with AI.
              </p>
            )}
          </li>
        </ul>

        <div className="mt-4 flex justify-end gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={onClose}
            disabled={generate.isPending}
          >
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}
