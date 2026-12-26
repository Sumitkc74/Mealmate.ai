import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { useGroceryLists } from '@/hooks/useGrocery';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { assessItemsPantry } from '@/lib/guestPlan';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { extractErrorMessage } from '@/lib/api';

type GroceryListSortOption = 'newest' | 'oldest' | 'items-desc' | 'items-asc' | 'progress';

export function GroceryPage() {
  usePageMetadata({
    title: 'Grocery Lists & Shopping | MealMate',
    description:
      'Your weekly grocery lists, grouped by store section, with pantry items marked.',
  });

  const isAuthed = useAuthStore((s) => Boolean(s.user));
  const {
    data: serverData,
    isLoading: serverLoading,
    isError: serverIsError,
    error: serverError,
    refetch: refetchLists,
    isFetching: listsFetching,
  } = useGroceryLists(isAuthed);
  // Guests see the lists generated from their local plans, in this browser only.
  const guestLists = useGuestStore((s) => s.groceryLists);
  const guestPantry = useGuestStore((s) => s.pantry);
  const authPantry = useAuthStore((s) => s.user?.pantry);
  const rawData = isAuthed ? serverData : guestLists;
  // Counts use badges assessed against the current pantry, not the
  // generation-time snapshot stored on each list.
  const data = useMemo(
    () =>
      rawData?.map((list) => ({
        ...list,
        items: assessItemsPantry(
          list.items,
          isAuthed ? (authPantry ?? []) : guestPantry
        ),
      })),
    [authPantry, guestPantry, isAuthed, rawData]
  );
  const isLoading = isAuthed ? serverLoading : false;
  const [listSort, setListSort] = useState<GroceryListSortOption>('newest');

  const sortedLists = useMemo(() => {
    if (!data) return [];
    const list = [...data];
    switch (listSort) {
      case 'newest':
        return list.sort(
          (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
        );
      case 'oldest':
        return list.sort(
          (a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime()
        );
      case 'items-desc':
        return list.sort((a, b) => b.items.length - a.items.length);
      case 'items-asc':
        return list.sort((a, b) => a.items.length - b.items.length);
      case 'progress':
        return list.sort((a, b) => {
          // Progress counts only what needs buying (not In pantry lines).
          const progress = (items: typeof a.items) => {
            const buyable = items.filter((i) => !i.inPantry);
            return buyable.length > 0
              ? buyable.filter((i) => i.checked).length / buyable.length
              : 1;
          };
          return progress(b.items) - progress(a.items);
        });
      default:
        return list;
    }
  }, [data, listSort]);

  return (
    <div className="space-y-6">

      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-5">
        <div>
          <h1 className="mt-2 font-serif text-3xl font-semibold text-ink">
            Shop for what&apos;s missing
          </h1>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-soft">
            Lists come from your meal plan, with items you already have marked “In pantry”. Quantities cover the servings you plan to cook, so check items off as you shop.
          </p>
        </div>
        {data && data.length > 1 && (
          <div className="flex flex-wrap items-center gap-3">
            <label
              htmlFor="grocery-list-sort"
              className="text-xs font-semibold uppercase tracking-wider text-ink-mute"
            >
              Sort
            </label>
            <select
              id="grocery-list-sort"
              value={listSort}
              onChange={(e) => setListSort(e.target.value as GroceryListSortOption)}
              className="h-11 rounded-full border border-line-strong bg-card px-3 text-base font-medium sm:text-sm text-ink transition hover:border-brand-300 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="items-desc">Most items</option>
              <option value="items-asc">Fewest items</option>
              <option value="progress">Highest progress</option>
            </select>
          </div>
        )}
      </header>

      {!isAuthed && (
        <div className="rounded-xl border border-line bg-card px-4 py-3.5 text-sm text-ink-soft">
          You&apos;re trying MealMate as a guest — lists you generate here are
          saved in this browser only, and move to your account when you{' '}
          <Link to="/login" className="font-medium text-brand-700 hover:underline">
            sign in
          </Link>
          .
        </div>
      )}

      {isAuthed && serverIsError && (
        <Alert variant="error">
          {extractErrorMessage(serverError, 'Could not load your grocery lists.')}{' '}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            loading={listsFetching}
            onClick={() => void refetchLists()}
          >
            Retry
          </Button>
        </Alert>
      )}

      {isLoading ? (
        <div role="status" aria-busy="true" aria-label="Loading grocery lists" className="grid min-h-[320px] gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <span className="sr-only">Loading grocery lists…</span>
          {Array.from({ length: 4 }).map((_, i) => (
            // h-40 matches a real list card's height, so cards do
            // not jump when the lists land.
            <Skeleton key={i} className="h-40 w-full" />
          ))}
        </div>
      ) : isAuthed && serverIsError && !data ? (
        <EmptyState
          title="Grocery lists could not be loaded"
          description="This is a loading error, not an empty account. Check your connection and retry."
          action={
            <Button type="button" loading={listsFetching} onClick={() => void refetchLists()}>
              Retry
            </Button>
          }
        />
      ) : !data || data.length === 0 ? (
        <EmptyState
          title="No grocery lists yet"
          description="Open the planner, add meals to the meal boxes, then tap “Generate grocery list”."
          action={
            <Link
              to="/planner"
              className="inline-flex min-h-[44px] items-center rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-canvas transition-colors hover:bg-brand-700"
            >
              Go to planner
            </Link>
          }
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {sortedLists.map((list) => {
            const total = list.items.length;
            // Left-to-buy excludes In pantry lines.
            const buyable = list.items.filter((i) => !i.inPantry);
            const done = buyable.filter((i) => i.checked).length;
            const leftToBuy = buyable.length - done;
            const pct =
              buyable.length > 0 ? Math.round((done / buyable.length) * 100) : 100;
            return (
              <Link
                key={list.id}
                to={`/grocery/${list.id}`}
                className="rounded-2xl border border-line bg-card p-5 shadow-soft transition hover:border-brand-300 hover:bg-canvas"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs uppercase tracking-wide text-ink-mute">
                      {list.createdAt
                        ? new Date(list.createdAt).toLocaleDateString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                          })
                        : ''}
                    </p>
                    <h2 className="mt-0.5 font-serif text-lg font-semibold text-ink">
                      {total} item{total === 1 ? '' : 's'}
                    </h2>
                  </div>
                  <span className="shrink-0 rounded-full bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-800">
                    {pct}%
                  </span>
                </div>
                <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-canvas-soft">
                  <div
                    className="h-full bg-brand-600 transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-sm">
                  <span className="text-ink-soft">
                    {leftToBuy === 0
                      ? 'All purchased'
                      : `${leftToBuy} left to buy`}
                  </span>
                  <span className="font-semibold text-brand-700">
                    {leftToBuy === 0 ? 'Review list' : 'Continue shopping'} →
                  </span>
                </div>
                <p className="mt-2 text-xs text-ink-mute">
                  {done} of {buyable.length} purchased
                </p>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
