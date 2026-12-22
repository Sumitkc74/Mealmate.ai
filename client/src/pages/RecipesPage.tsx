import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { EmptyState } from '@/components/ui/EmptyState';
import { RecipeCardSkeleton } from '@/components/ui/Skeleton';
import { RecipeCard } from '@/components/recipes/RecipeCard';
import { SuggestedRecipes } from '@/components/recipes/SuggestedRecipes';
import { wikimediaSrcSet, wikimediaThumbUrl } from '@/lib/imageSrcset';
const RecipeImportModal = lazy(() =>
  import('@/components/recipes/RecipeImportModal').then((m) => ({
    default: m.RecipeImportModal,
  }))
);
const AddRecipeModal = lazy(() =>
  import('@/components/recipes/AddRecipeModal').then((m) => ({
    default: m.AddRecipeModal,
  }))
);
import { useRecipes, type ListRecipesParams } from '@/hooks/useRecipes';
import { useDebounce } from '@/hooks/useDebounce';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { extractErrorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { useFavorites } from '@/hooks/useFavorites';

const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
const SORTS = [
  { value: 'recent', label: 'Most recent' },
  { value: 'fastest', label: 'Fastest' },
  { value: 'relevance', label: 'Relevance' },
] as const;

export function RecipesPage() {
  usePageMetadata({
    title: 'Recipe Library | MealMate',
    description:
      'Browse and search your personal recipe collection, filter by dietary requirements and prep time, or generate custom dishes with MealMate smart solver.',
  });

  const [searchParams, setSearchParams] = useSearchParams();

  const [search, setSearch] = useState(searchParams.get('q') ?? '');
  const debouncedSearch = useDebounce(search, 350);

  const cuisine = searchParams.get('cuisine') ?? '';
  // Tags are stored lowercase; normalize the filter so 'Vegan' matches.
  const tag = (searchParams.get('tag') ?? '').trim().toLowerCase();
  const difficulty = (searchParams.get('difficulty') ?? '') as '' | 'easy' | 'medium' | 'hard';
  const maxPrepTimeRaw = searchParams.get('maxPrepTime');
  const sort = (searchParams.get('sort') ?? 'recent') as 'recent' | 'fastest' | 'relevance';
  const page = Number(searchParams.get('page') ?? '1') || 1;

  // Sync the debounced search box back into the URL params.
  useEffect(() => {
    const next = new URLSearchParams(searchParams);
    if (debouncedSearch) next.set('q', debouncedSearch);
    else next.delete('q');
    if (next.toString() !== searchParams.toString()) {
      next.set('page', '1');
      setSearchParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const isAuthedForFavorites = useAuthStore((s) => Boolean(s.user));

  const params: ListRecipesParams = {
    q: debouncedSearch || undefined,
    cuisine: cuisine || undefined,
    tag: tag || undefined,
    difficulty: difficulty || undefined,
    maxPrepTime: maxPrepTimeRaw ? Number(maxPrepTimeRaw) : undefined,
    sort,
    // Signed-in favorites filter on the server, before pagination.
    // Guests keep theirs locally: fetch a wide page and filter below.
    favoritesOnly: favoritesOnly && isAuthedForFavorites ? true : undefined,
    page: favoritesOnly && !isAuthedForFavorites ? 1 : page,
    limit: favoritesOnly && !isAuthedForFavorites ? 100 : 12,
  };

  const { data, isLoading, isError, error, isFetching } = useRecipes(params);

  function updateParam(key: string, value: string | null) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.set('page', '1');
    setSearchParams(next, { replace: true });
  }

  function clearFilters() {
    setSearch('');
    setSearchParams({}, { replace: true });
  }

  const hasFilters = Boolean(cuisine || tag || difficulty || maxPrepTimeRaw || debouncedSearch);

  const [showFilters, setShowFilters] = useState(false);
  const { favoriteIds } = useFavorites();
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);

  // Guests can browse and add recipes (saved in this browser only); only
  // spreadsheet import still needs an account (it writes to the server).
  const isAuthed = useAuthStore((s) => Boolean(s.user));
  const navigate = useNavigate();

  // Guest recipes live only in the browser. They get their own clearly
  // marked section above the shared library, filtered by the same search.
  const guestRecipes = useGuestStore((s) => s.recipes);
  const visibleGuestRecipes = useMemo(() => {
    return guestRecipes.filter((r) => {
      if (favoritesOnly && !favoriteIds.includes(r.id)) return false;
      if (debouncedSearch) {
        const q = debouncedSearch.toLowerCase();
        const hay = `${r.title} ${r.cuisine ?? ''} ${(r.tags ?? []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (cuisine && (r.cuisine ?? '').toLowerCase() !== cuisine.toLowerCase()) return false;
      if (tag && !(r.tags ?? []).some((t) => t.toLowerCase() === tag.toLowerCase())) return false;
      if (difficulty && r.difficulty !== difficulty) return false;
      return true;
    });
  }, [guestRecipes, debouncedSearch, cuisine, tag, difficulty, favoritesOnly, favoriteIds]);

  const visibleLibraryRecipes = (data?.items ?? []).filter(
    (r) => !favoritesOnly || isAuthed || favoriteIds.includes(r.id)
  );
  // LCP: preload the first card's image as soon as the list lands.
  const firstImageUrl = visibleLibraryRecipes[0]?.imageUrl;
  useEffect(() => {
    const href = wikimediaThumbUrl(firstImageUrl, 500);
    if (!href) return;
    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'image';
    link.href = href;
    // Match the card's srcset/sizes, or the browser picks another
    // width and the preload goes unused.
    const srcSet = wikimediaSrcSet(firstImageUrl, [250, 330, 500, 960]);
    if (srcSet) {
      link.imageSrcset = srcSet;
      link.imageSizes =
        '(max-width: 640px) calc(100vw - 2rem), (max-width: 1024px) calc(50vw - 2rem), 360px';
    }
    link.setAttribute('fetchpriority', 'high');
    document.head.appendChild(link);
    return () => link.remove();
  }, [firstImageUrl]);
  const guestFavoritesOnly = favoritesOnly && !isAuthed;
  const displayedRecipeCount = data
    ? guestFavoritesOnly
      ? visibleLibraryRecipes.length + visibleGuestRecipes.length
      : data.total
    : null;

  function requireAuth(message: string) {
    if (isAuthed) return true;
    navigate('/login', { state: { from: '/recipes', message } });
    return false;
  }

  function handleAddClick() {
    setIsAddModalOpen(true);
  }

  function handleImportClick() {
    if (requireAuth('Sign in to import recipes.')) setIsImportModalOpen(true);
  }

  const listTopRef = useRef<HTMLDivElement>(null);
  function goToPage(next: number) {
    updateParam('page', String(next));
    // Show the start of the new page's list, not the end of the old.
    listTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const pagination =
    data && !guestFavoritesOnly && data.pages > 1 ? (
      <div className="flex items-center justify-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={page <= 1}
          onClick={() => goToPage(page - 1)}
        >
          ← Prev
        </Button>
        <span className="text-sm text-ink-soft">
          Page {page} of {data.pages}
        </span>
        <Button
          variant="secondary"
          size="sm"
          disabled={page >= data.pages}
          onClick={() => goToPage(page + 1)}
        >
          Next →
        </Button>
      </div>
    ) : null;

  return (
    <div className="space-y-6">

      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-5">
        <div>
          <h1 className="mt-2 font-serif text-3xl font-semibold text-ink">
            Choose recipes
          </h1>
          <p className="mt-1 text-sm text-ink-soft">
            <span>
              {displayedRecipeCount !== null
                ? `${displayedRecipeCount} recipe${displayedRecipeCount === 1 ? '' : 's'}`
                : 'Loading recipes…'}
            </span>{' '}
            · Open one to cook it, or add it from the planner.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={handleImportClick}
            className="flex items-center gap-1.5"
          >
            <span>Import CSV / Excel</span>
          </Button>
          <Button
            type="button"
            onClick={handleAddClick}
            className="flex items-center gap-1.5"
          >
            <span>+ New recipe</span>
          </Button>
        </div>
      </header>

      <SuggestedRecipes onGenerateNew={handleAddClick} />

      <section
        aria-label="Search and filter recipes"
        className="rounded-2xl border border-line bg-card p-4 shadow-soft"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <Input
              label="Search"
              placeholder="Pasta, chicken, vegan…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search recipes"
            />
          </div>
          <Button
            type="button"
            variant={favoritesOnly ? 'primary' : 'secondary'}
            aria-pressed={favoritesOnly}
            title="Show only recipes you saved with the heart"
            onClick={() => {
              setFavoritesOnly((on) => !on);
              updateParam('page', '1');
            }}
            className="flex items-center gap-1.5"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="h-4 w-4"
              fill={favoritesOnly ? 'currentColor' : 'none'}
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12Z"
              />
            </svg>
            Favorites
          </Button>
          <Button
            type="button"
            variant="secondary"
            aria-expanded={showFilters}
            onClick={() => setShowFilters((open) => !open)}
          >
            {showFilters ? 'Hide filters' : 'Filters'}
            {hasFilters ? ' · on' : ''}
          </Button>
          {hasFilters && (
            <Button variant="ghost" onClick={clearFilters}>
              Clear
            </Button>
          )}
        </div>
        {!isAuthed && (
          <p className="mt-3 text-xs text-ink-mute">
            Favorites are saved in this browser only. Sign in to keep them everywhere.
          </p>
        )}

        {showFilters && (
          <div className="mt-4 grid gap-3 border-t border-line pt-4 sm:grid-cols-2 lg:grid-cols-4">
            <Input
              label="Cuisine"
              placeholder="italian, asian…"
              value={cuisine}
              onChange={(e) => updateParam('cuisine', e.target.value)}
            />
            <Input
              label="Tag"
              placeholder="vegetarian"
              value={tag}
              onChange={(e) => updateParam('tag', e.target.value)}
            />
            <div className="flex flex-col gap-1.5">
              <label
                className="text-sm font-medium text-ink-soft"
                htmlFor="difficulty-select"
              >
                Difficulty
              </label>
              <select
                id="difficulty-select"
                value={difficulty}
                onChange={(e) => updateParam('difficulty', e.target.value || null)}
                className="h-11 rounded-xl border border-line-strong bg-card px-3 text-base text-ink sm:text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
              >
                <option value="">Any</option>
                {DIFFICULTIES.map((d) => (
                  <option key={d} value={d}>
                    {d.charAt(0).toUpperCase() + d.slice(1)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label
                className="text-sm font-medium text-ink-soft"
                htmlFor="sort-select"
              >
                Sort by
              </label>
              <select
                id="sort-select"
                value={sort}
                onChange={(e) => updateParam('sort', e.target.value)}
                className="h-11 rounded-xl border border-line-strong bg-card px-3 text-base text-ink sm:text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
              >
                {SORTS.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </section>

      {visibleGuestRecipes.length > 0 && (
        <section aria-label="Your recipes saved in this browser">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold text-ink">Saved in this browser</h2>
            <span className="text-xs text-ink-mute">
              Only you can see these — sign in to move them to your account.
            </span>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {visibleGuestRecipes.map((recipe) => (
              <RecipeCard key={recipe.id} recipe={recipe} />
            ))}
          </div>
        </section>
      )}

      {isError && (
        <div role="alert" className="rounded-md bg-brand-50 px-4 py-3 text-sm text-brand-900">
          {extractErrorMessage(error, 'Could not load recipes')}
        </div>
      )}

      {isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <RecipeCardSkeleton key={i} />
          ))}
        </div>
      ) : data && visibleLibraryRecipes.length > 0 ? (
        <>
          <div ref={listTopRef} className="scroll-mt-24" />
          <h2 className="sr-only">Recipe library</h2>
          {pagination}
          <div
            className={cn(
              'grid gap-4 sm:grid-cols-2 lg:grid-cols-3 transition-opacity',
              isFetching && 'opacity-70'
            )}
          >
            {visibleLibraryRecipes.map((recipe, index) => (
              <RecipeCard key={recipe.id} recipe={recipe} priority={index === 0} />
            ))}
          </div>

          {pagination}
        </>
      ) : (
        <EmptyState
          title={favoritesOnly ? 'No favorites here yet' : 'No recipes yet'}
          description={
            favoritesOnly
              ? 'Tap the heart on a recipe to save it here.'
              : hasFilters
                ? 'Try clearing your filters or use a different search term.'
                : 'Be the first to add a recipe to MealMate.'
          }
          action={
            hasFilters ? (
              <Button variant="secondary" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : (
              <Button
                type="button"
                onClick={handleAddClick}
              >
                + New recipe
              </Button>
            )
          }
        />
      )}

      {isAddModalOpen && (
        <Suspense fallback={null}>
          <AddRecipeModal
            open={isAddModalOpen}
            onClose={() => setIsAddModalOpen(false)}
            onOpenImport={() => setIsImportModalOpen(true)}
          />
        </Suspense>
      )}

      {isImportModalOpen && (
        <Suspense fallback={null}>
          <RecipeImportModal
            open={isImportModalOpen}
            onClose={() => setIsImportModalOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
