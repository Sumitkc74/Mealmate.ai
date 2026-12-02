import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { useGroceryLists } from '@/hooks/useGrocery';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { WorkflowSteps } from '@/components/ui/WorkflowSteps';

type GroceryListSortOption = 'newest' | 'oldest' | 'items-desc' | 'items-asc' | 'progress';

export function GroceryPage() {
  usePageMetadata({
    title: 'Grocery Lists & Shopping | MealMate',
    description:
      'Manage consolidated weekly shopping lists organized by supermarket aisle, pre-subtracted against ingredients already in stock in your pantry.',
  });

  const isAuthed = useAuthStore((s) => Boolean(s.user));
  const { data: serverData, isLoading: serverLoading } = useGroceryLists(isAuthed);
  // Guests see the lists generated from their local plans, in this browser only.
  const guestLists = useGuestStore((s) => s.groceryLists);
  const data = isAuthed ? serverData : guestLists;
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
          const pctA = a.items.length > 0 ? a.items.filter((i) => i.checked).length / a.items.length : 0;
          const pctB = b.items.length > 0 ? b.items.filter((i) => i.checked).length / b.items.length : 0;
          return pctB - pctA;
        });
      default:
        return list;
    }
  }, [data, listSort]);

  return (
    <div className="space-y-6">
      <WorkflowSteps current="grocery" />

      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-5">
        <div>
          <p className="mm-eyebrow">Step 4 of 4</p>
          <h1 className="mt-2 font-serif text-3xl font-semibold text-ink">
            Shop for what&apos;s missing
          </h1>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-soft">
            Lists are made from your meal plan, with pantry items already
            removed. Check items off as you shop.
          </p>
        </div>
        {data && data.length > 1 && (
          <div className="flex items-center gap-2">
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
              className="h-11 rounded-full border border-line-strong bg-card px-3 text-sm font-medium text-ink transition hover:border-brand-300 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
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
        <div className="rounded-xl border border-line bg-card px-4 py-3 text-sm text-ink-soft">
          You&apos;re trying MealMate as a guest — lists you generate here are
          saved in this browser only, and move to your account when you{' '}
          <Link to="/login" className="font-medium text-brand-700 hover:underline">
            sign in
          </Link>
          .
        </div>
      )}

      {isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-28 w-full" />
          ))}
        </div>
      ) : !data || data.length === 0 ? (
        <EmptyState
          title="No grocery lists yet"
          description="Open the planner, fill some slots, and tap “Generate grocery list”."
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
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {sortedLists.map((list) => {
            const total = list.items.length;
            const done = list.items.filter((i) => i.checked).length;
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            return (
              <Link
                key={list.id}
                to={`/grocery/${list.id}`}
                className="rounded-2xl border border-line bg-card p-5 shadow-soft transition hover:border-brand-300 hover:bg-canvas"
              >
                <div className="flex items-start justify-between gap-2">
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
                    <h3 className="mt-0.5 font-serif text-lg font-semibold text-ink">
                      {total} item{total === 1 ? '' : 's'}
                    </h3>
                  </div>
                  <span className="rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-800">
                    {pct}%
                  </span>
                </div>
                <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-canvas-soft">
                  <div
                    className="h-full bg-brand-600 transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="mt-3 flex items-center justify-between gap-3 text-sm">
                  <span className="text-ink-soft">
                    {total - done === 0
                      ? 'All purchased'
                      : `${total - done} left to buy`}
                  </span>
                  <span className="font-semibold text-brand-700">
                    {total - done === 0 ? 'Review list' : 'Continue shopping'} →
                  </span>
                </div>
                <p className="mt-1 text-xs text-ink-mute">
                  {done} of {total} purchased
                </p>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
