import { useMemo, useState } from 'react';
import { useRecipes } from '@/hooks/useRecipes';
import { useGuestStore } from '@/stores/guestStore';
import { useDebounce } from '@/hooks/useDebounce';
import { Input } from '@/components/ui/Input';
import { DraggableRecipe } from './DraggableRecipe';
import { RecipeDetailModal } from './RecipeDetailModal';
import { Skeleton } from '@/components/ui/Skeleton';
import type { Recipe } from '@/types';

export function RecipeDrawer({ height }: { height?: number }) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Recipe | null>(null);
  const debounced = useDebounce(search, 300);
  const { data, isLoading } = useRecipes({ q: debounced || undefined, limit: 25, page: 1 });

  // Guest recipes (saved in this browser) are merged above the library,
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

  const hasAny = matchingGuests.length > 0 || (data?.items.length ?? 0) > 0;

  return (
    <aside
      style={height ? { height } : undefined}
      className="sticky top-24 flex max-h-[calc(100vh-7rem)] min-h-0 w-full flex-col rounded-2xl border border-line bg-card p-4 shadow-soft"
    >
      <h2 className="font-serif text-lg font-semibold text-ink">Choose a recipe</h2>
      <p className="mt-0.5 text-xs leading-relaxed text-ink-mute">
        Drag one into a meal slot, or tap + Add in the calendar.
      </p>

      <div className="mt-3">
        <Input
          aria-label="Search recipes"
          placeholder="Search recipes…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div
        data-testid="recipe-library-list"
        className="mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto pr-1"
      >
        {isLoading ? (
          Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)
        ) : !hasAny ? (
          <p className="rounded-xl bg-canvas p-3 text-center text-xs text-ink-soft">
            No recipes match your search.
          </p>
        ) : (
          <>
            {matchingGuests.length > 0 && (
              <p className="px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-mute">
                Saved in this browser
              </p>
            )}
            {matchingGuests.map((r) => (
              <DraggableRecipe key={r.id} recipe={r} onView={setSelected} />
            ))}
            {data?.items.map((r) => (
              <DraggableRecipe key={r.id} recipe={r} onView={setSelected} />
            ))}
          </>
        )}
      </div>

      <RecipeDetailModal recipe={selected} onClose={() => setSelected(null)} />
    </aside>
  );
}
