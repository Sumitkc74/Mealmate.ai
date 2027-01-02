import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { EmptyState } from '@/components/ui/EmptyState';
import { RecipeCardSkeleton } from '@/components/ui/Skeleton';
import { RecipeCard } from '@/components/recipes/RecipeCard';
import { pantryMatchFor } from '@/lib/ingredientMatch';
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
import { useAllRecipes, useRecipes, useSemanticSearch, type ListRecipesParams } from '@/hooks/useRecipes';
import { useDebounce } from '@/hooks/useDebounce';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { extractErrorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { useFavorites } from '@/hooks/useFavorites';
import {
  MEAL_TYPES,
  MAX_TOTAL_TIME_OPTIONS,
  collectCuisines,
  collectTags,
  matchesClientFilters,
} from '@/lib/recipeFilters';
import { DIET_PRESETS } from '@/components/pantry/dietPresets';
import { rankRecipeAlternatives } from '@/lib/recipeAlternatives';
import {
  classifySearchResults,
  type RelaxationMeta,
} from '@/lib/searchClassification';

const EMPTY_STRINGS: string[] = [];
const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
const SORTS = [
  { value: 'recent', label: 'Most recent' },
  { value: 'fastest', label: 'Fastest' },
  { value: 'relevance', label: 'Relevance' },
] as const;
const RELAX_OPTIONS = [
  { value: 'time', label: 'Cooking time limit' },
  { value: 'cuisine', label: 'Cuisine' },
  { value: 'main-ingredient', label: 'Main ingredient I named' },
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
  // Filters that run in the browser (see lib/recipeFilters). They load
  // the full library first, so they check every recipe, not one page.
  const maxTotalTimeRaw = searchParams.get('maxTotalTime');
  const maxTotalTime = maxTotalTimeRaw ? Number(maxTotalTimeRaw) : null;
  const mealType = searchParams.get('meal') ?? '';
  const diet = searchParams.get('diet') ?? '';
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

  // Every filter lives in the URL (like cuisine/tag above), so going
  // into a recipe and pressing Back restores the exact same list —
  // these four used to be local state and silently reset on return.
  const favoritesOnly = searchParams.get('fav') === '1';
  const setFavoritesOnly = (v: boolean | ((on: boolean) => boolean)) =>
    updateParam('fav', (typeof v === 'function' ? v(favoritesOnly) : v) ? '1' : null);
  // "Search by meaning" ranks by what the words mean, not exact
  // matches. It only changes how the search box is answered; the
  // filters below still apply on top of the ranked results.
  const searchByMeaning = searchParams.get('meaning') === '1';
  const setSearchByMeaning = (v: boolean | ((on: boolean) => boolean)) =>
    updateParam('meaning', (typeof v === 'function' ? v(searchByMeaning) : v) ? '1' : null);
  const meaningActive = searchByMeaning && debouncedSearch.trim().length > 0;
  const cookableOnly = searchParams.get('cookable') === '1';
  const setCookableOnly = (v: boolean | ((on: boolean) => boolean)) =>
    updateParam('cookable', (typeof v === 'function' ? v(cookableOnly) : v) ? '1' : null);
  // Which non-safety constraints may relax if a meaning search finds
  // no exact match. In the URL like every other filter (`relax`
  // absent = the default, time and cuisine; `relax=none` = relax
  // nothing). Allergies and dietary rules are safety rules and are
  // never offered here.
  const relaxParam = searchParams.get('relax');
  // Memoized so effects/memos below can depend on the array itself
  // (a fresh array each render would re-run them every render).
  const relaxable = useMemo<string[]>(
    () =>
      relaxParam === null
        ? ['time', 'cuisine']
        : RELAX_OPTIONS.map((o) => o.value).filter((v) =>
            relaxParam.split(',').includes(v)
          ),
    [relaxParam]
  );
  const toggleRelaxable = (value: string, allowed: boolean) => {
    const next = RELAX_OPTIONS.map((o) => o.value).filter((v) =>
      v === value ? allowed : relaxable.includes(v)
    );
    updateParam('relax', next.length > 0 ? next.join(',') : 'none');
  };
  const allergenFreeOnly = searchParams.get('allergenFree') === '1';
  const setAllergenFreeOnly = (v: boolean | ((on: boolean) => boolean)) =>
    updateParam('allergenFree', (typeof v === 'function' ? v(allergenFreeOnly) : v) ? '1' : null);
  const isAuthedForFavorites = useAuthStore((s) => Boolean(s.user));
  // Pantry for the card match line and the cookable filter: the
  // account profile when signed in, the local guest pantry otherwise.
  const userPantry = useAuthStore((s) => s.user?.pantry);
  const guestPantry = useGuestStore((s) => s.pantry);
  const pantry = isAuthedForFavorites ? userPantry : guestPantry;
  // Saved allergies/dietary preferences for the filters below: the
  // account profile when signed in, the local guest values otherwise.
  const userAllergies = useAuthStore((s) => s.user?.allergies);
  const userDietary = useAuthStore((s) => s.user?.dietaryPreferences);
  const guestAllergies = useGuestStore((s) => s.allergies);
  const guestDietary = useGuestStore((s) => s.dietaryPreferences);
  const savedAllergies = isAuthedForFavorites ? (userAllergies ?? EMPTY_STRINGS) : guestAllergies;
  const savedDietary = isAuthedForFavorites ? (userDietary ?? EMPTY_STRINGS) : guestDietary;
  const allergenFilterActive = allergenFreeOnly && savedAllergies.length > 0;
  const clientFilters = {
    maxTotalMinutes: maxTotalTime,
    mealType,
    diet,
    savedDietaryPreferences: savedDietary,
    allergenFreeOnly: allergenFilterActive,
    savedAllergies,
  };
  const hasClientFilters = Boolean(
    maxTotalTime || mealType || diet || allergenFilterActive
  );
  // Cookable, the browser filters and guest favorites can only be
  // checked here, so load every matching recipe (all pages) and
  // filter before paginating below — never just the loaded page.
  const guestFavoritesOnly = favoritesOnly && !isAuthedForFavorites;
  const clientFiltered = guestFavoritesOnly || cookableOnly || hasClientFilters || meaningActive;

  const serverParams = {
    q: meaningActive ? undefined : debouncedSearch || undefined,
    cuisine: cuisine || undefined,
    tag: tag || undefined,
    difficulty: difficulty || undefined,
    maxPrepTime: maxPrepTimeRaw ? Number(maxPrepTimeRaw) : undefined,
    sort,
    // Signed-in favorites filter on the server, before pagination.
    favoritesOnly: favoritesOnly && isAuthedForFavorites ? true : undefined,
  };
  const params: ListRecipesParams = { ...serverParams, page, limit: 12 };

  const paged = useRecipes(params, !clientFiltered);
  const fullLibrary = useAllRecipes(serverParams, clientFiltered && !meaningActive);
  const meaningSearch = useSemanticSearch(debouncedSearch, savedAllergies, meaningActive, savedDietary, relaxable);
  // A meaning result only counts for the exact words now in the box:
  // while typing (before the debounce) or while the new search runs,
  // the previous description's results are cleared, never shown
  // under the new search.
  const meaningDataCurrent =
    meaningActive &&
    search.trim() === debouncedSearch.trim() &&
    meaningSearch.data?.query.trim().toLowerCase() ===
      debouncedSearch.trim().toLowerCase()
      ? meaningSearch.data
      : undefined;
  const meaningPending =
    meaningActive && !meaningDataCurrent && !meaningSearch.isError;
  const data = meaningActive
    ? meaningDataCurrent
      ? { items: meaningDataCurrent.items, total: meaningDataCurrent.count, pages: 1 }
      : undefined
    : clientFiltered
      ? fullLibrary.data
        ? {
            items: fullLibrary.data.items,
            total: fullLibrary.data.total,
            pages: 1,
          }
        : undefined
      : paged.data;
  const isLoading = meaningActive
    ? meaningPending
    : clientFiltered
      ? fullLibrary.isLoading
      : paged.isLoading;
  const isError = meaningActive
    ? meaningSearch.isError
    : clientFiltered
      ? fullLibrary.isError
      : paged.isError;
  const error = meaningActive ? meaningSearch.error : clientFiltered ? fullLibrary.error : paged.error;
  const isFetching = meaningActive
    ? meaningSearch.isFetching
    : clientFiltered
      ? fullLibrary.isFetching
      : paged.isFetching;

  function updateParam(key: string, value: string | null) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.set('page', '1');
    setSearchParams(next, { replace: true });
  }

  // Back-navigation scroll restore: remember where the list was
  // scrolled for this exact filter URL, and return there once the
  // results have loaded (the app shell scrolls new pages to top).
  const scrollKey = `recipes-scroll:${searchParams.toString()}`;
  const restoredScroll = useRef(false);
  useEffect(() => {
    const key = scrollKey;
    return () => {
      try {
        sessionStorage.setItem(key, String(window.scrollY));
      } catch {
        /* private mode: scroll restore is best-effort */
      }
    };
  }, [scrollKey]);
  useEffect(() => {
    if (restoredScroll.current || isLoading) return;
    restoredScroll.current = true;
    try {
      const saved = Number(sessionStorage.getItem(scrollKey) ?? '0');
      if (saved > 0) {
        requestAnimationFrame(() => window.scrollTo(0, saved));
      }
    } catch {
      /* best-effort */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading]);

  function clearFilters() {
    setSearch('');
    setSearchParams({}, { replace: true });
  }

  const hasFilters = Boolean(
    cuisine ||
      tag ||
      difficulty ||
      maxPrepTimeRaw ||
      debouncedSearch ||
      cookableOnly ||
      hasClientFilters ||
      allergenFreeOnly
  );

  const [showFilters, setShowFilters] = useState(false);
  // Progressive disclosure on phones: the four secondary toggles start
  // behind "More options" so search stays first; wider screens always
  // show them (sm:contents below). Start open when a toggle arrived
  // active in the URL, so an active choice is never hidden.
  const [showMoreOptions, setShowMoreOptions] = useState(
    () => favoritesOnly || searchByMeaning || cookableOnly || allergenFreeOnly
  );
  const moreOptionsActive =
    favoritesOnly || searchByMeaning || cookableOnly || allergenFreeOnly;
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
      if (cookableOnly && !pantryMatchFor(r, pantry)?.cookable) return false;
      if (!matchesClientFilters(r, clientFilters)) return false;
      return true;
    });
    // clientFilters is rebuilt each render from the values below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guestRecipes, debouncedSearch, cuisine, tag, difficulty, favoritesOnly, favoriteIds, cookableOnly, pantry, maxTotalTime, mealType, diet, allergenFilterActive, savedAllergies, savedDietary]);

  const visibleLibraryRecipes = (data?.items ?? []).filter(
    (r) =>
      (!favoritesOnly || isAuthed || favoriteIds.includes(r.id)) &&
      (!cookableOnly || Boolean(pantryMatchFor(r, pantry)?.cookable)) &&
      matchesClientFilters(r, clientFilters)
  );
  // No meaning matches: offer the closest recipes instead of a dead
  // end. Loaded only once that search has settled empty. Saved
  // allergies and hard dietary rules (saved, selected, or named in
  // the search words) are never relaxed; time, cuisine and a named
  // main ingredient relax only if the user ticked them above, and
  // other filters are preferences that rank a recipe lower and are
  // labelled per recipe in plain English (see
  // lib/recipeAlternatives).
  const meaningEmpty =
    meaningActive &&
    Boolean(meaningDataCurrent) &&
    visibleLibraryRecipes.length === 0 &&
    visibleGuestRecipes.length === 0;
  const alternativesLibrary = useAllRecipes({}, meaningEmpty);
  const meaningAlternatives = useMemo(() => {
    if (!meaningEmpty) return [];
    return rankRecipeAlternatives(
      [...guestRecipes, ...(alternativesLibrary.data?.items ?? [])],
      {
        query: debouncedSearch,
        savedAllergies,
        savedDietaryPreferences: savedDietary,
        diet,
        mealType,
        maxTotalMinutes: maxTotalTime,
        maxPrepMinutes: maxPrepTimeRaw ? Number(maxPrepTimeRaw) : null,
        cuisine,
        tag,
        difficulty,
        favoritesOnly,
        favoriteIds,
        cookableOnly,
        isCookable: (r) => Boolean(pantryMatchFor(r, pantry)?.cookable),
        pantryMissingFraction: (r) => {
          const match = pantryMatchFor(r, pantry);
          return match ? 1 - match.percent / 100 : null;
        },
        limit: 6,
        relaxable,
      }
    );
  }, [
    meaningEmpty,
    guestRecipes,
    alternativesLibrary.data,
    debouncedSearch,
    savedAllergies,
    savedDietary,
    diet,
    mealType,
    maxTotalTime,
    maxPrepTimeRaw,
    cuisine,
    tag,
    difficulty,
    favoritesOnly,
    favoriteIds,
    cookableOnly,
    pantry,
    relaxable,
  ]);

  // Cuisine/tag options come from the full library: the filtered load
  // above already has it; otherwise opening Filters loads it.
  const optionsLibrary = useAllRecipes({}, showFilters && !clientFiltered);
  const optionSource = optionsLibrary.data?.items ?? data?.items ?? [];
  const cuisineOptions = collectCuisines([...optionSource, ...guestRecipes]);
  const tagOptions = collectTags([...optionSource, ...guestRecipes]);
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
  // Filter first, then paginate the filtered library (12 per page).
  const PAGE_SIZE = 12;
  const filteredPages = Math.max(1, Math.ceil(visibleLibraryRecipes.length / PAGE_SIZE));
  const safePage = Math.min(Math.max(page, 1), filteredPages);
  const pagedLibraryRecipes = clientFiltered
    ? visibleLibraryRecipes.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)
    : visibleLibraryRecipes;
  const displayedRecipeCount = data
    ? clientFiltered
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

  // Meaning-search results carry the backend's relaxation metadata:
  // a recipe the server only offered by relaxing a preference is an
  // alternative, never an exact match. Classify from that metadata
  // (lib/searchClassification) instead of labelling the whole list
  // "Exact matches".
  type LibraryItem = (typeof pagedLibraryRecipes)[number] & RelaxationMeta;
  const classifiedPage = meaningActive
    ? classifySearchResults(pagedLibraryRecipes as LibraryItem[])
    : null;
  const relaxedVisibleCount = meaningActive
    ? classifySearchResults(visibleLibraryRecipes as LibraryItem[])
        .alternatives.length
    : 0;
  const resultGroups: Array<{
    title: string;
    description: string | null;
    items: LibraryItem[];
    showRelaxation: boolean;
  }> =
    classifiedPage && classifiedPage.alternatives.length > 0
      ? [
          ...(classifiedPage.exact.length > 0
            ? [
                {
                  title: 'Exact matches',
                  description:
                    'These match every filter you picked, ranked by how well they fit your description.',
                  items: classifiedPage.exact,
                  showRelaxation: false,
                },
              ]
            : []),
          {
            title: 'Alternatives',
            description:
              'Close to your description, but a filter you allowed relaxing was relaxed — so these are not exact matches. Each recipe says what was kept and what was relaxed. Your saved allergies and dietary rules still apply and are never relaxed.',
            items: classifiedPage.alternatives,
            showRelaxation: true,
          },
        ]
      : [
          {
            title: debouncedSearch ? 'Exact matches' : 'Recipe library',
            description: debouncedSearch
              ? meaningActive
                ? 'These match every filter you picked, ranked by how well they fit your description.' +
                  (relaxedVisibleCount > 0
                    ? ' Alternatives that relax a filter you allowed are listed separately, never as exact matches.'
                    : '')
                : 'These match your search and every filter you picked.'
              : null,
            items: pagedLibraryRecipes as LibraryItem[],
            showRelaxation: false,
          },
        ];

  const totalPages = clientFiltered ? filteredPages : (data?.pages ?? 1);
  const currentPage = clientFiltered ? safePage : page;
  const pagination =
    data && totalPages > 1 ? (
      <div className="flex flex-wrap items-center justify-center gap-2.5">
        <Button
          variant="secondary"
          size="sm"
          disabled={currentPage <= 1}
          onClick={() => goToPage(currentPage - 1)}
        >
          ← Prev
        </Button>
        <span className="text-sm text-ink-soft">
          Page {currentPage} of {totalPages}
        </span>
        <Button
          variant="secondary"
          size="sm"
          disabled={currentPage >= totalPages}
          onClick={() => goToPage(currentPage + 1)}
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
        <div className="flex flex-wrap items-center gap-2.5">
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
            <span>New recipe</span>
          </Button>
        </div>
      </header>

      <SuggestedRecipes onGenerateNew={handleAddClick} />

      <section
        aria-label="Search and filter recipes"
        className="rounded-2xl border border-line bg-card p-4 shadow-soft sm:p-5"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
          <div className="w-full flex-1 sm:w-auto">
            <Input
              label="Search"
              placeholder={searchByMeaning ? 'Spicy noodle soup, light summer salad…' : 'Pasta, chicken, vegan…'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search recipes"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2.5 sm:contents">
          <Button
            type="button"
            variant="secondary"
            aria-expanded={showMoreOptions}
            aria-controls="recipe-more-options"
            onClick={() => setShowMoreOptions((open) => !open)}
            className="sm:hidden"
          >
            {showMoreOptions ? 'Fewer options' : 'More options'}
            {!showMoreOptions && moreOptionsActive ? ' · on' : ''}
          </Button>
          <div
            id="recipe-more-options"
            className={
              showMoreOptions
                ? 'flex w-full flex-wrap items-center gap-2.5 sm:contents'
                : 'hidden sm:contents'
            }
          >
          <Button
            type="button"
            variant={searchByMeaning ? 'primary' : 'secondary'}
            aria-pressed={searchByMeaning}
            title="Match what your words mean, not just exact words"
            onClick={() => {
              setSearchByMeaning((on) => !on);
            }}
            className="flex items-center gap-1.5"
          >
            Search by meaning
          </Button>
          <Button
            type="button"
            variant={favoritesOnly ? 'primary' : 'secondary'}
            aria-pressed={favoritesOnly}
            title="Show only recipes you saved with the heart"
            onClick={() => {
              setFavoritesOnly((on) => !on);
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
            variant={cookableOnly ? 'primary' : 'secondary'}
            aria-pressed={cookableOnly}
            title="Show only recipes you have enough of every ingredient for"
            onClick={() => {
              setCookableOnly((on) => !on);
            }}
            className="flex items-center gap-1.5"
          >
            Cookable now
          </Button>
          <Button
            type="button"
            variant={allergenFreeOnly ? 'primary' : 'secondary'}
            aria-pressed={allergenFreeOnly}
            title="Hide recipes with any of your saved allergies"
            onClick={() => {
              setAllergenFreeOnly((on) => !on);
            }}
            className="flex items-center gap-1.5"
          >
            Hide my allergens
          </Button>
          </div>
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
        </div>
        {searchByMeaning && (
          <>
            <p className="mt-3 text-xs text-ink-mute">
              Describe the dish in your own words. We match the meaning, not
              just exact words.
            </p>
            <fieldset className="mt-3 space-y-2">
              <legend className="text-xs font-medium text-ink-soft">
                If nothing matches exactly, MealMate may relax:
              </legend>
              <div className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:gap-x-5">
                {RELAX_OPTIONS.map((option) => (
                  <label
                    key={option.value}
                    className="flex min-h-[36px] cursor-pointer items-center gap-2.5 py-1 text-sm text-ink"
                  >
                    <input
                      type="checkbox"
                      checked={relaxable.includes(option.value)}
                      onChange={(e) =>
                        toggleRelaxable(option.value, e.target.checked)
                      }
                      className="h-4 w-4 shrink-0 rounded border-line-strong text-brand-600 focus:ring-brand-500"
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
              <p className="text-xs text-ink-mute">
                Allergies and dietary rules are safety rules — they are
                never relaxed.
              </p>
            </fieldset>
          </>
        )}
        {meaningDataCurrent?.mode === 'keyword-fallback' && (
          <p className="mt-3 text-xs text-ink-mute" role="status">
            Meaning search is unavailable right now, so these are keyword
            matches.
          </p>
        )}
        {!isAuthed && (
          <p className="mt-3 text-xs text-ink-mute">
            Favorites are saved in this browser only. Sign in to keep them everywhere.
          </p>
        )}
        {allergenFreeOnly && savedAllergies.length === 0 && (
          <p className="mt-3 text-xs text-ink-mute">
            No allergies saved yet, so nothing is hidden. Add yours on the
            Pantry page first.
          </p>
        )}
        {cookableOnly && (!pantry || pantry.length === 0) && (
          <p className="mt-3 text-xs text-ink-mute">
            Your pantry is empty, so nothing is cookable yet. Add what you
            have on the Pantry page first.
          </p>
        )}

        {showFilters && (
          <div className="mt-4 grid gap-4 border-t border-line pt-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <Input
                label="Cuisine"
                placeholder="italian, asian…"
                value={cuisine}
                list="cuisine-options"
                onChange={(e) => updateParam('cuisine', e.target.value)}
              />
              <datalist id="cuisine-options">
                {cuisineOptions.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>
            <div>
              <Input
                label="Tag"
                placeholder="vegetarian"
                value={tag}
                list="tag-options"
                onChange={(e) => updateParam('tag', e.target.value)}
              />
              <datalist id="tag-options">
                {tagOptions.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </div>
            <div className="flex flex-col gap-2">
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
            <div className="flex flex-col gap-2">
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
            <div className="flex flex-col gap-2">
              <label
                className="text-sm font-medium text-ink-soft"
                htmlFor="cooking-time-select"
              >
                Cooking time
              </label>
              <select
                id="cooking-time-select"
                value={maxTotalTimeRaw ?? ''}
                onChange={(e) => updateParam('maxTotalTime', e.target.value || null)}
                className="h-11 rounded-xl border border-line-strong bg-card px-3 text-base text-ink sm:text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
              >
                <option value="">Any time</option>
                {MAX_TOTAL_TIME_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <label
                className="text-sm font-medium text-ink-soft"
                htmlFor="meal-type-select"
              >
                Meal type
              </label>
              <select
                id="meal-type-select"
                value={mealType}
                onChange={(e) => updateParam('meal', e.target.value || null)}
                className="h-11 rounded-xl border border-line-strong bg-card px-3 text-base text-ink sm:text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
              >
                <option value="">Any meal</option>
                {MEAL_TYPES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <label
                className="text-sm font-medium text-ink-soft"
                htmlFor="dietary-select"
              >
                Dietary
              </label>
              <select
                id="dietary-select"
                value={diet}
                onChange={(e) => updateParam('diet', e.target.value || null)}
                className="h-11 rounded-xl border border-line-strong bg-card px-3 text-base text-ink sm:text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
              >
                <option value="">Any diet</option>
                {savedDietary.length > 0 && (
                  <option value="saved">My saved preferences</option>
                )}
                {DIET_PRESETS.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
            <p className="text-xs text-ink-mute sm:col-span-2 lg:col-span-4">
              Cooking time, meal type and dietary check every recipe in
              the library. Meal type comes from each recipe's tags.
            </p>
          </div>
        )}
      </section>

      {visibleGuestRecipes.length > 0 && (
        <section aria-label="Your recipes saved in this browser">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1.5">
            <h2 className="text-lg font-semibold text-ink">Saved in this browser</h2>
            <span className="text-xs text-ink-mute">
              Only you can see these — sign in to move them to your account.
            </span>
          </div>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {visibleGuestRecipes.map((recipe) => (
              <RecipeCard key={recipe.id} recipe={recipe} pantry={pantry} />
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
        <div aria-busy="true" className="space-y-4">
          {meaningActive && (
            <p role="status" className="text-sm text-ink-soft">
              Searching for “{search.trim()}”…
            </p>
          )}
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <RecipeCardSkeleton key={i} />
          ))}
        </div>
        </div>
      ) : data && visibleLibraryRecipes.length > 0 ? (
        <>
          <div ref={listTopRef} className="scroll-mt-24" />
          {pagination}
          {resultGroups.map((group) => (
            <section key={group.title} aria-label={group.title} className="space-y-4">
              {debouncedSearch ? (
                <div>
                  <h2 className="text-lg font-semibold text-ink">{group.title}</h2>
                  {group.description && (
                    <p className="mt-1 text-sm text-ink-soft">{group.description}</p>
                  )}
                </div>
              ) : (
                <h2 className="sr-only">Recipe library</h2>
              )}
              <div
                className={cn(
                  'grid gap-5 sm:grid-cols-2 lg:grid-cols-3 transition-opacity',
                  isFetching && 'opacity-70'
                )}
              >
                {group.items.map((recipe, index) =>
                  group.showRelaxation ? (
                    <div key={recipe.id} className="space-y-2.5">
                      <RecipeCard recipe={recipe} pantry={pantry} />
                      {((recipe.kept?.length ?? 0) > 0 ||
                        (recipe.relaxed?.length ?? 0) > 0) && (
                        <p className="text-xs text-ink-soft">
                          {(recipe.kept?.length ?? 0) > 0 && (
                            <>
                              <span className="font-semibold">Kept:</span>{' '}
                              {recipe.kept!.join('; ')}.{' '}
                            </>
                          )}
                          {(recipe.relaxed?.length ?? 0) > 0 && (
                            <>
                              <span className="font-semibold">Relaxed:</span>{' '}
                              {recipe.relaxed!.map((r) => r.label).join('; ')}.
                            </>
                          )}
                        </p>
                      )}
                    </div>
                  ) : (
                    <RecipeCard
                      key={recipe.id}
                      recipe={recipe}
                      priority={index === 0}
                      pantry={pantry}
                    />
                  )
                )}
              </div>
            </section>
          ))}

          {pagination}
        </>
      ) : visibleGuestRecipes.length > 0 ? null : (
        <EmptyState
          title={
            meaningActive
              ? 'No recipes match that description'
              : hasClientFilters
              ? 'No recipes match these filters'
              : cookableOnly
              ? 'Nothing cookable yet'
              : favoritesOnly
                ? 'No favorites here yet'
                : 'No recipes yet'
          }
          description={
            meaningActive
              ? 'Try different words, or turn off Search by meaning.'
              : hasClientFilters
              ? 'Try a longer cooking time, or clear a filter to see more recipes.'
              : cookableOnly
              ? 'No recipe here has every ingredient in your pantry. Add more pantry items, or clear this filter.'
              : favoritesOnly
                ? 'Tap the heart on a recipe to save it here.'
                : hasFilters
                ? 'Try clearing your filters or use a different search term.'
                : 'Be the first to add a recipe to MealMate.'
          }
          action={
            meaningEmpty ? (
              <div className="flex flex-wrap justify-center gap-2.5">
                <Button
                  variant="secondary"
                  onClick={() => setSearchByMeaning(false)}
                >
                  Search these words exactly
                </Button>
                <Button variant="ghost" onClick={clearFilters}>
                  Clear search
                </Button>
              </div>
            ) : hasFilters ? (
              <Button variant="secondary" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : (
              <Button
                type="button"
                onClick={handleAddClick}
              >
                New recipe
              </Button>
            )
          }
        />
      )}

      {meaningEmpty && meaningAlternatives.length > 0 && (
        <section aria-label="Closest alternatives" className="space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-ink">
              Closest alternatives
            </h2>
            <p className="mt-1 text-sm text-ink-soft">
              Nothing matched that description closely, so here are the
              nearest recipes. Partial matches keep every filter you
              picked; alternatives relax one, and say so under the
              recipe. Your saved allergies and dietary rules still
              apply and are never relaxed — only the things you ticked
              above, like the time limit, are.
            </p>
          </div>
          {(
            [
              {
                title: 'Partial matches',
                description:
                  'Close to your description and they keep every filter you picked — they just were not an exact match.',
                items: meaningAlternatives.filter(
                  (a) => a.relaxed.length === 0
                ),
              },
              {
                title: 'Alternatives',
                description:
                  'Close to your description, but a filter you allowed relaxing was relaxed. Each recipe says what was kept and what was relaxed.',
                items: meaningAlternatives.filter(
                  (a) => a.relaxed.length > 0
                ),
              },
            ] as const
          )
            .filter((group) => group.items.length > 0)
            .map((group) => (
              <div key={group.title} className="space-y-3">
                <div>
                  <h3 className="text-base font-semibold text-ink">
                    {group.title}
                  </h3>
                  <p className="mt-1 text-sm text-ink-soft">
                    {group.description}
                  </p>
                </div>
                <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                  {group.items.map(({ recipe, relaxed, kept }) => (
                    <div key={recipe.id} className="space-y-2.5">
                      <RecipeCard recipe={recipe} pantry={pantry} />
                      {(kept.length > 0 || relaxed.length > 0) && (
                        <p className="text-xs text-ink-soft">
                          {kept.length > 0 && (
                            <>
                              <span className="font-semibold">Kept:</span>{' '}
                              {kept.join('; ')}.{' '}
                            </>
                          )}
                          {relaxed.length > 0 && (
                            <>
                              <span className="font-semibold">Relaxed:</span>{' '}
                              {relaxed.map((r) => r.label).join('; ')}.
                            </>
                          )}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
        </section>
      )}
      {meaningEmpty && alternativesLibrary.isLoading && (
        <p role="status" className="text-sm text-ink-soft">
          Looking for the closest alternatives…
        </p>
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
