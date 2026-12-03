import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import {
  useDeleteGroceryList,
  useGroceryList,
  useUpdateGroceryItem,
  useSetAllGroceryItemsChecked,
  useTransferToPantry,
} from '@/hooks/useGrocery';
import { Skeleton } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ExportGroceryPdfButton } from '@/components/grocery/ExportGroceryPdfButton';
import { extractErrorMessage } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import type { GroceryCategory, GroceryItem } from '@/types';
import { cn } from '@/lib/cn';
import { groupGroceryItemsByRecipe } from '@/lib/groceryGrouping';

const CATEGORY_LABELS: Record<GroceryCategory, { label: string; icon: string }> = {
  produce: { label: 'Produce', icon: '' },
  dairy: { label: 'Dairy', icon: '' },
  meat: { label: 'Meat', icon: '' },
  seafood: { label: 'Seafood', icon: '' },
  bakery: { label: 'Bakery', icon: '' },
  pantry: { label: 'Pantry', icon: '' },
  frozen: { label: 'Frozen', icon: '' },
  beverages: { label: 'Beverages', icon: '' },
  snacks: { label: 'Snacks', icon: '' },
  spices: { label: 'Spices', icon: '' },
  other: { label: 'Other', icon: '' },
};

const CATEGORY_ORDER: GroceryCategory[] = [
  'produce',
  'meat',
  'seafood',
  'dairy',
  'bakery',
  'pantry',
  'frozen',
  'beverages',
  'snacks',
  'spices',
  'other',
];

export type GroceryGroupMode = 'category' | 'recipe' | 'none';

export type GrocerySortOption =
  | 'category'
  | 'name-asc'
  | 'name-desc'
  | 'status'
  | 'quantity-desc'
  | 'default';

function compareGroceryItems(a: GroceryItem, b: GroceryItem, sortBy: GrocerySortOption): number {
  switch (sortBy) {
    case 'name-asc':
      return a.ingredient.localeCompare(b.ingredient, undefined, { sensitivity: 'base' });
    case 'name-desc':
      return b.ingredient.localeCompare(a.ingredient, undefined, { sensitivity: 'base' });
    case 'status': {
      if (a.checked !== b.checked) {
        return a.checked ? 1 : -1;
      }
      return a.ingredient.localeCompare(b.ingredient, undefined, { sensitivity: 'base' });
    }
    case 'quantity-desc': {
      const qA = typeof a.quantity === 'number' ? a.quantity : 0;
      const qB = typeof b.quantity === 'number' ? b.quantity : 0;
      if (qB !== qA) return qB - qA;
      return a.ingredient.localeCompare(b.ingredient, undefined, { sensitivity: 'base' });
    }
    case 'category': {
      const idxA = CATEGORY_ORDER.indexOf(a.category);
      const idxB = CATEGORY_ORDER.indexOf(b.category);
      const diff = (idxA === -1 ? 999 : idxA) - (idxB === -1 ? 999 : idxB);
      if (diff !== 0) return diff;
      return a.ingredient.localeCompare(b.ingredient, undefined, { sensitivity: 'base' });
    }
    case 'default':
    default:
      return 0;
  }
}

interface GroceryItemRowProps {
  item: GroceryItem;
  onToggle: (item: GroceryItem) => void;
  showCategoryBadge?: boolean;
}

function GroceryItemRow({ item, onToggle, showCategoryBadge = false }: GroceryItemRowProps) {
  const meta = CATEGORY_LABELS[item.category] ?? { label: item.category, icon: '' };
  return (
    <li
      key={item._id}
      className="flex items-start justify-between gap-3 border-b border-line px-4 py-2.5 last:border-b-0 hover:bg-canvas transition-colors"
    >
      <label className="flex flex-1 items-start gap-3 cursor-pointer">
        <input
          type="checkbox"
          checked={item.checked}
          onChange={() => onToggle(item)}
          className="mt-1 h-4 w-4 rounded border-line-strong accent-brand-600 cursor-pointer"
        />
        <span className="flex flex-1 flex-col gap-1">
          <span className="flex items-center gap-2 flex-wrap">
            <span
              className={cn(
                'capitalize font-medium transition',
                item.checked ? 'text-ink-mute line-through' : 'text-ink'
              )}
            >
              {item.ingredient}
            </span>
            {showCategoryBadge && (
              <span className="inline-flex items-center gap-1 rounded-md bg-canvas-soft px-2 py-0.5 text-[11px] font-medium text-ink-soft">
                <span aria-hidden>{meta.icon}</span>
                <span>{meta.label}</span>
              </span>
            )}
          </span>
          {item.sources && item.sources.length > 0 && (
            <span className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] uppercase tracking-wide text-ink-mute">
                for
              </span>
              {item.sources.map((s, idx) => {
                const qty =
                  s.quantity && s.unit
                    ? `${Math.round(s.quantity * 10) / 10} ${s.unit}`
                    : s.quantity
                      ? String(Math.round(s.quantity * 10) / 10)
                      : null;
                const chipClasses = cn(
                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition',
                  item.checked
                    ? 'bg-canvas-soft text-ink-mute'
                    : 'bg-brand-50 text-brand-700 hover:bg-brand-100'
                );
                const content = (
                  <>
                    <span className="truncate max-w-[16ch]">{s.title}</span>
                    {qty && <span className="text-brand-500/80">· {qty}</span>}
                  </>
                );
                return s.recipe && !item.checked ? (
                  <Link
                    key={`${s.recipe}-${idx}`}
                    to={`/recipes/${s.recipe}`}
                    className={chipClasses}
                    title={`Open ${s.title}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {content}
                  </Link>
                ) : (
                  <span
                    key={`${s.title}-${idx}`}
                    className={chipClasses}
                    title={s.title}
                  >
                    {content}
                  </span>
                );
              })}
            </span>
          )}
        </span>
      </label>
      <span className="shrink-0 pt-0.5 text-sm font-medium text-ink-soft">
        {typeof item.quantity === 'number' ? Math.round(item.quantity * 10) / 10 : (item.quantity ?? '')}
        {item.unit ? ` ${item.unit}` : ''}
      </span>
    </li>
  );
}

export function GroceryDetailPage() {
  usePageMetadata({
    title: 'Shopping Checklist | MealMate',
    description:
      'Check off grocery items by supermarket aisle in real time, export printable PDF checklists, and update your household pantry automatically on MealMate.',
  });

  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const isAuthed = useAuthStore((s) => Boolean(s.user));
  // Guests read their list from the local guest store; signed-in users
  // fetch theirs from the API (the query stays disabled for guests).
  const {
    data: serverList,
    isLoading: serverLoading,
    isError: serverError,
    error: serverErrorObj,
  } = useGroceryList(isAuthed ? id : undefined);
  const guestList = useGuestStore((s) => (id ? s.groceryLists.find((l) => l.id === id) : undefined));
  const guestUpdateItem = useGuestStore((s) => s.updateGroceryItem);
  const guestDeleteList = useGuestStore((s) => s.deleteGroceryList);
  const guestTransfer = useGuestStore((s) => s.transferCheckedToPantry);
  const guestSetAllChecked = useGuestStore((s) => s.setAllGroceryItemsChecked);
  const list = isAuthed ? serverList : guestList;
  const isLoading = isAuthed ? serverLoading : false;
  const isError = isAuthed ? serverError : false;
  const error = serverErrorObj;
  const update = useUpdateGroceryItem();
  const setAllChecked = useSetAllGroceryItemsChecked();
  const del = useDeleteGroceryList();
  const transfer = useTransferToPantry();

  const [sortBy, setSortBy] = useState<GrocerySortOption>(() => {
    try {
      return (localStorage.getItem('mealmate_grocery_sort') as GrocerySortOption) || 'category';
    } catch {
      return 'category';
    }
  });

  const [groupMode, setGroupMode] = useState<GroceryGroupMode>(() => {
    try {
      const saved = localStorage.getItem('mealmate_grocery_group_mode');
      if (saved === 'category' || saved === 'recipe' || saved === 'none') {
        return saved;
      }
      // Migrate the old boolean "group by store section" choice.
      return localStorage.getItem('mealmate_grocery_group') === 'false'
        ? 'none'
        : 'category';
    } catch {
      return 'category';
    }
  });

  const [hideChecked, setHideChecked] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [transferMsg, setTransferMsg] = useState<string | null>(null);

  async function handleTransfer() {
    if (!id) return;
    if (!isAuthed) {
      const { count } = guestTransfer(id);
      setTransferMsg(
        count > 0
          ? `Added ${count} item${count === 1 ? '' : 's'} to your pantry (saved in this browser)!`
          : 'No checked items to transfer.'
      );
      setTimeout(() => setTransferMsg(null), 5000);
      return;
    }
    try {
      const res = await transfer.mutateAsync(id);
      setTransferMsg(res.message || 'Transferred checked items to your pantry!');
      setTimeout(() => setTransferMsg(null), 5000);
    } catch (err) {
      alert(extractErrorMessage(err, 'Failed to transfer items to pantry'));
    }
  }

  const filteredItems = useMemo(() => {
    if (!list?.items) return [];
    let items = list.items;
    if (hideChecked) {
      items = items.filter((i) => !i.checked);
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      items = items.filter(
        (i) =>
          i.ingredient.toLowerCase().includes(q) ||
          i.sources?.some((s) => s.title.toLowerCase().includes(q))
      );
    }
    return items;
  }, [list?.items, hideChecked, searchQuery]);

  const flatSortedItems = useMemo(() => {
    return [...filteredItems].sort((a, b) => compareGroceryItems(a, b, sortBy));
  }, [filteredItems, sortBy]);

  const grouped = useMemo(() => {
    const map = new Map<GroceryCategory, GroceryItem[]>();
    for (const item of filteredItems) {
      const existing = map.get(item.category) ?? [];
      existing.push(item);
      map.set(item.category, existing);
    }
    return CATEGORY_ORDER.filter((c) => map.has(c)).map((c) => ({
      category: c,
      items: (map.get(c) ?? []).sort((a, b) => compareGroceryItems(a, b, sortBy)),
    }));
  }, [filteredItems, sortBy]);

  const groupedByRecipe = useMemo(
    () =>
      groupGroceryItemsByRecipe(filteredItems).map((group) => ({
        ...group,
        items: [...group.items].sort((a, b) => compareGroceryItems(a, b, sortBy)),
      })),
    [filteredItems, sortBy]
  );

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-1/2" />
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-16 w-full" />
        ))}
      </div>
    );
  }

  if (isError || !list || !id) {
    return (
      <div className="rounded-md bg-brand-50 px-4 py-3 text-sm text-brand-900" role="alert">
        {extractErrorMessage(error, 'Grocery list not found')}
        <div className="mt-2">
          <Link to="/grocery" className="font-medium text-brand-900 underline">
            ← Back to grocery lists
          </Link>
        </div>
      </div>
    );
  }

  const total = list.items.length;
  const done = list.items.filter((it) => it.checked).length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  function toggle(item: GroceryItem) {
    if (!id) return;
    if (!isAuthed) {
      guestUpdateItem(id, item._id, { checked: !item.checked });
      return;
    }
    update.mutate({ listId: id, itemId: item._id, patch: { checked: !item.checked } });
  }

  function setAll(checked: boolean) {
    if (!id) return;
    if (!isAuthed) {
      guestSetAllChecked(id, checked);
      return;
    }
    setAllChecked.mutate({ listId: id, checked });
  }

  async function handleDelete() {
    if (!list) return;
    if (!confirm('Delete this grocery list?')) return;
    if (!isAuthed) {
      guestDeleteList(list.id);
      navigate('/grocery', { replace: true });
      return;
    }
    try {
      await del.mutateAsync(list.id);
      navigate('/grocery', { replace: true });
    } catch (err) {
      alert(extractErrorMessage(err, 'Could not delete list'));
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <Link to="/grocery" className="text-sm text-brand-700 hover:underline">
          ← All grocery lists
        </Link>
      </div>

      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-serif text-3xl font-semibold text-ink">Grocery list</h1>
          <p className="mt-1 text-sm text-ink-soft">
            {total - done === 0
              ? 'Everything is purchased.'
              : `${total - done} item${total - done === 1 ? '' : 's'} left to buy`}{' '}
            · {done} of {total} purchased ({pct}%)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {done > 0 && (
            <Button
              size="sm"
              loading={transfer.isPending}
              onClick={handleTransfer}
              title="Add all checked items into your pantry with smart shelf-life expiration dates"
            >
              Add {done} checked to pantry
            </Button>
          )}
          <ExportGroceryPdfButton items={flatSortedItems} title="Grocery list" />
          <Button variant="ghost" size="sm" loading={del.isPending} onClick={handleDelete} className="text-brand-800 hover:bg-brand-50">
            Delete
          </Button>
        </div>
      </header>

      {transferMsg && (
        <div className="flex items-center justify-between rounded border border-line bg-canvas p-4 text-sm text-text animate-fadeIn">
          <div className="flex items-center gap-2">
            <span>{transferMsg}</span>
          </div>
          <Link to="/pantry" className="font-semibold text-terracotta underline hover:text-ink">
            View in Pantry
          </Link>
        </div>
      )}

      <div className="h-2 w-full overflow-hidden rounded-full bg-canvas-soft">
        <div className="h-full bg-brand-500 transition-all" style={{ width: `${pct}%` }} />
      </div>

      <section
        aria-label="Grocery list controls"
        className="rounded-2xl border border-line bg-card p-4 shadow-soft"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <input
              type="text"
              placeholder="Search this list…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search grocery items"
              className="h-11 w-full rounded-xl border border-line-strong bg-card px-3.5 pr-16 text-sm text-ink placeholder:text-ink-mute focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 min-h-[36px] -translate-y-1/2 rounded-full px-2 text-xs font-medium text-ink-mute hover:bg-canvas-soft hover:text-ink"
              >
                Clear
              </button>
            )}
          </div>
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border border-line bg-canvas px-3 text-sm font-medium text-ink">
            <input
              type="checkbox"
              checked={hideChecked}
              onChange={(e) => setHideChecked(e.target.checked)}
              className="h-4 w-4 rounded border-line-strong accent-brand-600"
            />
            Hide checked
          </label>
          {total > 0 && (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={done === total || setAllChecked.isPending}
                onClick={() => setAll(true)}
              >
                Select all
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={done === 0 || setAllChecked.isPending}
                onClick={() => setAll(false)}
              >
                Deselect all
              </Button>
            </>
          )}
        </div>

        <details className="mt-3 border-t border-line pt-3">
          <summary className="cursor-pointer text-sm font-medium text-ink-soft hover:text-ink">
            Display options
          </summary>
          <div className="mt-3 flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <label
                htmlFor="grocery-sort"
                className="text-xs font-semibold uppercase tracking-wider text-ink-mute"
              >
                Sort
              </label>
              <select
                id="grocery-sort"
                value={sortBy}
                onChange={(e) => {
                  const val = e.target.value as GrocerySortOption;
                  setSortBy(val);
                  try {
                    localStorage.setItem('mealmate_grocery_sort', val);
                  } catch {
                    // Private mode / storage unavailable — the sort choice just isn't persisted.
                  }
                }}
                className="h-10 rounded-full border border-line-strong bg-card px-3 text-sm font-medium text-ink focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
              >
                <option value="category">Store section</option>
                <option value="name-asc">Name (A → Z)</option>
                <option value="name-desc">Name (Z → A)</option>
                <option value="status">Unchecked first</option>
                <option value="quantity-desc">Quantity (high to low)</option>
                <option value="default">Original order</option>
              </select>
            </div>
            <div className="flex items-center gap-2">
              <label
                htmlFor="grocery-group"
                className="text-xs font-semibold uppercase tracking-wider text-ink-mute"
              >
                Group by
              </label>
              <select
                id="grocery-group"
                value={groupMode}
                onChange={(e) => {
                  const val = e.target.value as GroceryGroupMode;
                  setGroupMode(val);
                  try {
                    localStorage.setItem('mealmate_grocery_group_mode', val);
                  } catch {
                    // Private mode / storage unavailable — the grouping choice just isn't persisted.
                  }
                }}
                className="h-10 rounded-full border border-line-strong bg-card px-3 text-sm font-medium text-ink focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
              >
                <option value="category">Store section</option>
                <option value="recipe">Recipe</option>
                <option value="none">No grouping</option>
              </select>
            </div>
          </div>
        </details>
      </section>

      {total === 0 ? (
        <EmptyState
          title="This grocery list is empty"
          description="Your plan and pantry already cover everything, or no meals were planned yet. Add meals in the planner to build a list."
          action={
            <Link
              to="/planner"
              className="inline-flex min-h-[44px] items-center rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-canvas transition-colors hover:bg-brand-700"
            >
              Open weekly planner
            </Link>
          }
        />
      ) : filteredItems.length === 0 ? (
        <div className="rounded-xl border border-line bg-card p-8 text-center text-sm text-ink-mute">
          <p className="font-semibold text-ink">No items match your active filters.</p>
          <p className="mt-1 text-ink-mute">Try adjusting your search query or unchecking &quot;Hide checked&quot;.</p>
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="mt-3 inline-block rounded-md bg-canvas-soft px-3 py-1.5 text-xs font-semibold text-ink-soft hover:bg-canvas-soft"
            >
              Clear search
            </button>
          )}
        </div>
      ) : groupMode === 'category' ? (
        <div className="space-y-5">
          {grouped.map(({ category, items }) => {
            if (items.length === 0) return null;
            const meta = CATEGORY_LABELS[category];
            const categoryChecked = items.filter((i) => i.checked).length;
            return (
              <section
                key={category}
                className="overflow-hidden rounded-xl border border-line bg-card shadow-soft"
              >
                <header className="flex items-center justify-between border-b border-line bg-canvas-soft px-4 py-2.5">
                  <h2 className="text-sm font-semibold text-ink-soft">
                    <span aria-hidden className="mr-1.5">
                      {meta.icon}
                    </span>
                    {meta.label}
                  </h2>
                  <span className="text-xs font-medium text-ink-mute">
                    {categoryChecked}/{items.length}
                  </span>
                </header>
                <ul>
                  {items.map((item) => (
                    <GroceryItemRow
                      key={item._id}
                      item={item}
                      onToggle={toggle}
                      showCategoryBadge={false}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      ) : groupMode === 'recipe' ? (
        <div className="space-y-5">
          {groupedByRecipe.map(({ title, items }) => {
            if (items.length === 0) return null;
            const groupChecked = items.filter((i) => i.checked).length;
            return (
              <section
                key={title}
                className="overflow-hidden rounded-xl border border-line bg-card shadow-soft"
              >
                <header className="flex items-center justify-between border-b border-line bg-canvas-soft px-4 py-2.5">
                  <h2 className="text-sm font-semibold text-ink-soft">{title}</h2>
                  <span className="text-xs font-medium text-ink-mute">
                    {groupChecked}/{items.length}
                  </span>
                </header>
                <ul>
                  {items.map((item) => (
                    <GroceryItemRow
                      key={item._id}
                      item={item}
                      onToggle={toggle}
                      showCategoryBadge={true}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        <section className="overflow-hidden rounded-xl border border-line bg-card shadow-soft">
          <header className="flex items-center justify-between border-b border-line bg-canvas-soft px-4 py-2.5">
            <h2 className="text-sm font-semibold text-ink-soft">
              All Items ({flatSortedItems.length})
            </h2>
            <span className="text-xs font-medium text-ink-mute">
              {flatSortedItems.filter((i) => i.checked).length}/{flatSortedItems.length} purchased
            </span>
          </header>
          <ul>
            {flatSortedItems.map((item) => (
              <GroceryItemRow
                key={item._id}
                item={item}
                onToggle={toggle}
                showCategoryBadge={true}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
