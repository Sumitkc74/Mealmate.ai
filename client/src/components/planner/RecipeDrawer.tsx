import { useMemo, useState } from 'react';
import { useRecipes } from '@/hooks/useRecipes';
import { useGuestStore } from '@/stores/guestStore';
import { useDebounce } from '@/hooks/useDebounce';
import { Input } from '@/components/ui/Input';
import { DraggableRecipe } from './DraggableRecipe';
import { RecipeDetailModal } from './RecipeDetailModal';
import { Skeleton } from '@/components/ui/Skeleton';
import type { Recipe } from '@/types';

export function RecipeDrawer() {
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<'all' | 'meals' | 'snacks' | 'drinks'>('all');
  const [selected, setSelected] = useState<Recipe | null>(null);
  const debounced = useDebounce(search, 300);
  const { data, isLoading, isFetching } = useRecipes({ q: debounced || undefined, limit: 50, page: 1 });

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

  // Meals first, then snacks, then drinks when unfiltered.
  const kindOf = (r: Recipe): 'meals' | 'snacks' | 'drinks' => {
    const tags = (r.tags ?? []).map((t) => t.toLowerCase());
    if (tags.some((t) => t === 'drink' || t === 'drinks')) return 'drinks';
    if (tags.some((t) => ['snack', 'snacks', 'dessert'].includes(t))) return 'snacks';
    return 'meals';
  };
  const order = { meals: 0, snacks: 1, drinks: 2 } as const;
  const byKind = (list: Recipe[]) =>
    list
      .filter((r) => kind === 'all' || kindOf(r) === kind)
      .sort((a, b) => order[kindOf(a)] - order[kindOf(b)]);
  const shownGuests = byKind(matchingGuests);
  const shownItems = byKind(data?.items ?? []);
  const hasAny = shownGuests.length > 0 || shownItems.length > 0;
  const searching = isFetching || search.trim() !== debounced.trim();

  return (
    <aside className="flex h-full min-h-0 w-full flex-col rounded-2xl border border-line bg-card p-4 shadow-soft lg:absolute lg:inset-0">
      <h2 className="font-serif text-lg font-semibold text-ink">Choose a recipe</h2>
      <p className="mt-0.5 text-xs leading-relaxed text-ink-mute">
        Drag one into a meal box, or tap + Add in the planner.
      </p>

      <div className="mt-3">
        <Input
          aria-label="Search recipes"
          placeholder="Search recipes…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div className="mt-3 flex flex-nowrap gap-2" role="group" aria-label="Filter recipes by type">
        {(
          [
            ['all', 'All'],
            ['meals', 'Meals'],
            ['snacks', 'Snacks'],
            ['drinks', 'Drinks'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={kind === value}
            onClick={() => setKind(value)}
            className={
              kind === value
                ? 'min-h-[36px] flex-1 rounded-full bg-ink px-2 text-xs font-medium text-canvas'
                : 'min-h-[36px] flex-1 rounded-full border border-line bg-card px-2 text-xs font-medium text-ink-soft hover:text-ink'
            }
          >
            {label}
          </button>
        ))}
      </div>

      <p aria-live="polite" className="mt-2 min-h-[1rem] text-xs text-ink-mute">
        {searching && !isLoading ? 'Searching…' : ''}
      </p>
      <div
        data-testid="recipe-library-list"
        aria-busy={searching}
        className={`mt-1.5 min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1.5 ${searching && !isLoading ? 'opacity-60' : ''}`}
      >
        {isLoading ? (
          Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)
        ) : !hasAny && !searching ? (
          <p className="rounded-xl bg-canvas p-4 text-center text-xs text-ink-soft">
            No recipes match your search.
          </p>
        ) : (
          <>
            {shownGuests.length > 0 && (
              <p className="px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-mute">
                Saved in this browser
              </p>
            )}
            {shownGuests.map((r) => (
              <DraggableRecipe key={r.id} recipe={r} onView={setSelected} />
            ))}
            {shownItems.map((r) => (
              <DraggableRecipe key={r.id} recipe={r} onView={setSelected} />
            ))}
          </>
        )}
      </div>

      <RecipeDetailModal recipe={selected} onClose={() => setSelected(null)} />
    </aside>
  );
}
