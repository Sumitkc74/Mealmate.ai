import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { newGuestId, useGuestStore } from '@/stores/guestStore';
import {
  useAddGroceryItem,
  useDeleteGroceryList,
  useGroceryList,
  useUpdateGroceryItem,
  useSetAllGroceryItemsChecked,
  useTransferToPantry,
} from '@/hooks/useGrocery';
import { Skeleton } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { UndoToast, useUndoToast } from '@/components/ui/UndoToast';
import { ExportGroceryPdfButton } from '@/components/grocery/ExportGroceryPdfButton';
import { extractErrorMessage } from '@/lib/api';
import {
  applyPortionsToItem,
  canonicalIngredientName,
  categorizeIngredient,
  createPantryAssessor,
  normalizeUnit,
  planGuestPantryTransfer,
} from '@/lib/guestPlan';
import { purgeQueuedGroceryPatches } from '@/lib/offlineSync';
import { useGroceryRealtime } from '@/hooks/useGroceryRealtime';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { useExchangeRates } from '@/hooks/useExchangeRates';
import type { ExchangeRates } from '@/lib/exchangeRates';
import type { GroceryCategory, GroceryItem } from '@/types';
import { cn } from '@/lib/cn';
import {
  duplicateIngredientNames,
  formatGroceryAmount,
  groceryAmountLabel,
  groceryDisplayName,
  groupGroceryItemsByRecipe,
  pantryAmountLabel,
  type GroceryPortionView,
} from '@/lib/groceryGrouping';
import {
  assessItemsPantryWithAmounts,
  type AssessedGroceryItem,
} from '@/lib/groceryPantry';
import {
  GROCERY_PRICE_CURRENCIES,
  convertGroceryPrice,
  formatGroceryPriceIn,
  groceryPriceSymbol,
  groceryPriceTotals,
  groceryRateNotes,
  loadGroceryPriceCurrency,
  loadGroceryPrices,
  parseGroceryPrice,
  saveGroceryPriceCurrency,
  saveGroceryPrices,
  type GroceryPriceCurrency,
  type GroceryPriceEntry,
  type GroceryPrices,
} from '@/lib/groceryPrices';
import {
  fetchRegionalReferencePrices,
  formatReferenceUnitPrice,
  regionalPriceSourceLabel,
  regionalPriceSuggestions,
  type RegionalPriceResult,
} from '@/lib/regionalPrices';
import {
  buildGroceryTemplate,
  loadGroceryTemplate,
  missingTemplateItems,
  saveGroceryTemplate,
  type GroceryTemplate,
} from '@/lib/groceryTemplate';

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
  item: AssessedGroceryItem;
  onToggle: (item: GroceryItem) => void;
  showCategoryBadge?: boolean;
  /** Ingredient names appearing on multiple lines (shown with recipe in brackets). */
  duplicateNames?: Set<string>;
  portionView?: GroceryPortionView;
  /** Manual price for this line, with the currency it was entered
   * in, saved in this browser only. */
  price?: GroceryPriceEntry;
  /** Currency new prices are entered in (the display currency). */
  priceCurrency?: GroceryPriceCurrency;
  exchangeRates?: ExchangeRates;
  onPriceChange?: (
    item: GroceryItem,
    price: number | null,
    currency?: GroceryPriceCurrency
  ) => void;
}

function GroceryItemRow({
  item,
  onToggle,
  showCategoryBadge = false,
  duplicateNames,
  portionView = 'total',
  price,
  priceCurrency = 'USD',
  exchangeRates,
  onPriceChange,
}: GroceryItemRowProps) {
  const meta = CATEGORY_LABELS[item.category] ?? { label: item.category, icon: '' };
  const pantryLabel = pantryAmountLabel(item.pantryAmounts, item.ingredient);
  return (
    <li
      key={item._id}
      className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5 last:border-b-0 hover:bg-canvas transition-colors"
    >
      <label className="flex flex-1 items-start gap-3 cursor-pointer">
        <input
          name="grocery-item-checked"
          type="checkbox"
          checked={item.checked}
          onChange={() => onToggle(item)}
          className="mt-1 h-4 w-4 rounded border-line-strong accent-brand-600 cursor-pointer"
        />
        <span className="flex flex-1 flex-col gap-2">
          <span className="flex items-center gap-x-2.5 gap-y-2 flex-wrap">
            <span
              className={cn(
                'capitalize font-medium transition',
                item.checked ? 'text-ink-mute line-through' : 'text-ink'
              )}
            >
              {groceryDisplayName(item, duplicateNames ?? new Set())}
            </span>
            {item.inPantry && (
              <span className="inline-flex items-center rounded-md bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
                In pantry
              </span>
            )}
            {!item.inPantry && item.pantryStatus === 'insufficient' && (
              <span className="inline-flex items-center rounded-md bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-700">
                Pantry: not enough
              </span>
            )}
            {!item.inPantry && item.pantryStatus === 'expired' && (
              <span className="inline-flex items-center rounded-md bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-red-700">
                Pantry: expired
              </span>
            )}
            {(item.portions ?? 1) > 1 && (
              <span className="inline-flex items-center rounded-md bg-brand-50 px-2.5 py-1 text-[11px] font-semibold text-brand-700">
                ×{item.portions} portions
              </span>
            )}
            {showCategoryBadge && (
              <span className="inline-flex items-center gap-1.5 rounded-md bg-canvas-soft px-2.5 py-1 text-[11px] font-medium text-ink-soft">
                <span aria-hidden>{meta.icon}</span>
                <span>{meta.label}</span>
              </span>
            )}
          </span>
          {pantryLabel && <span className="text-xs text-ink-soft">{pantryLabel}</span>}
          {item.sources && item.sources.length > 0 && (
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] uppercase tracking-wide text-ink-mute">
                for
              </span>
              {item.sources.map((s, idx) => {
                const qty =
                  s.quantity && s.unit
                    ? formatGroceryAmount(s.quantity, s.unit, item.ingredient)
                    : s.quantity
                      ? String(Math.round(s.quantity * 10) / 10)
                      : null;
                const chipClasses = cn(
                  'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition',
                  item.checked
                    ? 'bg-canvas-soft text-ink-mute'
                    : 'bg-brand-50 text-brand-700 hover:bg-brand-100'
                );
                const content = (
                  <>
                    <span className="truncate max-w-[16ch]">{s.title}</span>
                    {qty && <span className="text-brand-600">· {qty}</span>}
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
      <span className="flex shrink-0 flex-col items-end gap-2.5 pt-0.5">
        <span className="text-sm font-medium text-ink-soft">
          {groceryAmountLabel(item, portionView)}
        </span>
        {onPriceChange && (
          <span className="flex items-center gap-2 text-sm text-ink-soft">
            {/* The field always shows the amount in the currency it
                was entered in (new prices use the display currency),
                so switching currency never relabels it. */}
            <span aria-hidden>
              {groceryPriceSymbol(price?.currency ?? priceCurrency)}
            </span>
            <input
              // Remount when the saved price changes so the field shows it.
              key={`${item._id}-${price ? `${price.amount}-${price.currency}` : ''}`}
              name="grocery-item-price"
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              placeholder="Price"
              defaultValue={price?.amount ?? ''}
              aria-label={`Price for ${item.ingredient} in ${price?.currency ?? priceCurrency}`}
              onBlur={(e) => {
                const parsed = parseGroceryPrice(e.currentTarget.value);
                if (parsed === undefined) {
                  e.currentTarget.value =
                    price !== undefined ? String(price.amount) : '';
                  return;
                }
                if (parsed !== (price?.amount ?? null)) {
                  onPriceChange(item, parsed, price?.currency ?? priceCurrency);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="h-9 w-24 rounded-xl border border-line-strong bg-card px-2.5 text-base text-ink sm:text-sm placeholder:text-ink-mute focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
            />
          </span>
        )}
        {price && price.currency !== priceCurrency && (
          <span className="text-xs text-ink-mute">
            ≈{' '}
            {formatGroceryPriceIn(
              convertGroceryPrice(price.amount, price.currency, priceCurrency, exchangeRates),
              priceCurrency
            )}
          </span>
        )}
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
    refetch: refetchList,
    isFetching: listFetching,
  } = useGroceryList(isAuthed ? id : undefined);
  const guestList = useGuestStore((s) => (id ? s.groceryLists.find((l) => l.id === id) : undefined));
  const guestUpdateItem = useGuestStore((s) => s.updateGroceryItem);
  const guestDeleteList = useGuestStore((s) => s.deleteGroceryList);
  const guestAddItem = useGuestStore((s) => s.addGroceryItem);
  const guestPantry = useGuestStore((s) => s.pantry);
  const authPantry = useAuthStore((s) => s.user?.pantry);
  const userId = useAuthStore((s) => s.user?.id);
  const list = isAuthed ? serverList : guestList;
  const isLoading = isAuthed ? serverLoading : false;
  const isError = isAuthed ? serverError : false;
  const error = serverErrorObj;
  const update = useUpdateGroceryItem();
  const setAllChecked = useSetAllGroceryItemsChecked();
  const del = useDeleteGroceryList();
  const transfer = useTransferToPantry();
  const addItem = useAddGroceryItem();
  useGroceryRealtime(isAuthed ? id : undefined);

  const [sortBy, setSortBy] = useState<GrocerySortOption>(() => {
    try {
      return (localStorage.getItem('mealmate_grocery_sort') as GrocerySortOption) || 'category';
    } catch {
      return 'category';
    }
  });

  const [groupMode, setGroupMode] = useState<GroceryGroupMode>(() => {
    try {
      // Versioned key: grouping by recipe is the default now, so a choice
      // saved under the old key (when store section was the default) must
      // not override it. Only choices made from here on persist.
      const saved = localStorage.getItem('mealmate_grocery_group_mode_v2');
      if (saved === 'category' || saved === 'recipe' || saved === 'none') {
        return saved;
      }
      return 'recipe';
    } catch {
      return 'recipe';
    }
  });

  const [hideChecked, setHideChecked] = useState(false);
  const [stillToBuyOnly, setStillToBuyOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [transferMsg, setTransferMsg] = useState<string | null>(null);
  const [addName, setAddName] = useState('');
  const [addQty, setAddQty] = useState('');
  const [addUnit, setAddUnit] = useState('');
  const [duplicateMatches, setDuplicateMatches] = useState<GroceryItem[] | null>(null);
  const [portionView, setPortionView] = useState<GroceryPortionView>('total');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const undo = useUndoToast();
  const [prices, setPrices] = useState<GroceryPrices>({});
  const [priceCurrency, setPriceCurrency] = useState<GroceryPriceCurrency>('USD');
  const [groceryTemplate, setGroceryTemplate] = useState<GroceryTemplate | null>(null);
  const [templateMsg, setTemplateMsg] = useState<string | null>(null);
  const [templateBusy, setTemplateBusy] = useState(false);
  useEffect(() => {
    setGroceryTemplate(loadGroceryTemplate(userId));
  }, [userId]);

  // Manual prices live in this browser only, one map per list.
  useEffect(() => {
    setPrices(id ? loadGroceryPrices(id) : {});
    setPriceCurrency(id ? loadGroceryPriceCurrency(id) : 'USD');
  }, [id]);

  function handlePriceChange(
    item: GroceryItem,
    price: number | null,
    currency: GroceryPriceCurrency = priceCurrency
  ) {
    if (!id) return;
    setPrices((prev) => {
      const next = { ...prev };
      if (price === null) delete next[item._id];
      else next[item._id] = { amount: price, currency };
      saveGroceryPrices(id, next);
      return next;
    });
  }

  // Badges re-assess against the CURRENT pantry on every render, so a
  // pantry change is reflected without regenerating the list.
  const assessedItems = useMemo(
    () =>
      assessItemsPantryWithAmounts(
        list?.items ?? [],
        isAuthed ? (authPantry ?? []) : guestPantry
      ),
    [authPantry, guestPantry, isAuthed, list?.items]
  );

  const exchangeRates = useExchangeRates();
  const priceTotals = useMemo(
    () => groceryPriceTotals(assessedItems, prices, priceCurrency, exchangeRates),
    [assessedItems, prices, priceCurrency, exchangeRates]
  );
  // Rate + source + effective date for every non-USD currency in
  // play (display currency and entered-price currencies), so a
  // converted total never shows an undated, unsourced rate.
  const rateNotes = useMemo(
    () =>
      groceryRateNotes(
        priceCurrency,
        Object.values(prices).map((entry) => entry.currency),
        exchangeRates
      ),
    [priceCurrency, prices, exchangeRates]
  );

  // Online regional reference prices for the chosen currency (USD:
  // BLS averages via the server; NPR: WFP Nepal via HDX; EUR: none yet). These
  // only suggest prices — they never overwrite entered ones, and any
  // failure falls back to entered prices with a plain-English note.
  const [referencePrices, setReferencePrices] =
    useState<RegionalPriceResult | null>(null);
  useEffect(() => {
    let cancelled = false;
    setReferencePrices(null);
    void fetchRegionalReferencePrices(priceCurrency).then((result) => {
      if (!cancelled) setReferencePrices(result);
    });
    return () => {
      cancelled = true;
    };
  }, [priceCurrency]);

  const priceSuggestions = useMemo(
    () =>
      referencePrices?.available
        ? regionalPriceSuggestions(assessedItems, referencePrices.prices)
        : [],
    [assessedItems, referencePrices]
  );

  // Queued offline edits for items/lists that no longer exist would
  // retry forever; drop them (current identity only) when their
  // target is removed.
  const purgeOfflineQueue = purgeQueuedGroceryPatches;

  async function handleTransfer() {
    if (!id) return;
    const transferableIds = new Set(
      assessedItems.filter((i) => i.checked && !i.inPantry).map((i) => i._id)
    );
    if (!isAuthed) {
      const state = useGuestStore.getState();
      const guestListNow = state.groceryLists.find((l) => l.id === id);
      if (!guestListNow) return;
      const plan = planGuestPantryTransfer(guestListNow.items, state.pantry);
      useGuestStore.setState({
        pantry: plan.pantry,
        groceryLists: state.groceryLists.map((l) =>
          l.id === id ? { ...l, items: plan.remaining } : l
        ),
      });
      purgeOfflineQueue(id, transferableIds);
      setTransferMsg(
        plan.count > 0
          ? `Added ${plan.count} item${plan.count === 1 ? '' : 's'} to your pantry (saved in this browser)!`
          : 'Check some items first, then add them to your pantry.'
      );
      setTimeout(() => setTransferMsg(null), 5000);
      return;
    }
    try {
      const res = await transfer.mutateAsync({ listId: id, itemIds: [...transferableIds] });
      purgeOfflineQueue(id, transferableIds);
      setTransferMsg(res.message || 'Added the checked items to your pantry.');
      setTimeout(() => setTransferMsg(null), 5000);
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Could not add those items to your pantry.'));
    }
  }

  function handleSaveTemplate() {
    const template = buildGroceryTemplate(assessedItems);
    if (template.items.length === 0) {
      setTemplateMsg('Add at least one item first, then save the template.');
      return;
    }
    if (!saveGroceryTemplate(userId, template)) {
      setActionError('This browser could not save the template. Storage may be full or blocked.');
      return;
    }
    setGroceryTemplate(template);
    setTemplateMsg(
      `Template saved in this browser (${template.items.length} ${template.items.length === 1 ? 'item' : 'items'}). Apply it on any list to add the items that list is missing.`
    );
  }

  async function handleApplyTemplate() {
    if (!id || !groceryTemplate || templateBusy) return;
    const missing = missingTemplateItems(groceryTemplate, assessedItems);
    if (missing.length === 0) {
      setTemplateMsg('Nothing added — this list already has every template item.');
      return;
    }
    setTemplateBusy(true);
    setActionError(null);
    try {
      for (const item of missing) {
        if (!isAuthed) {
          guestAddItem(id, {
            _id: newGuestId(),
            ingredient: item.ingredient,
            quantity: item.quantity,
            unit: item.unit,
            portions: 1,
            plannedPortions: 0,
            manualExtraPortions: 1,
            portionAmounts:
              item.quantity !== undefined
                ? [{ quantity: item.quantity, unit: item.unit }]
                : undefined,
            category: item.category,
            checked: false,
          });
        } else {
          await addItem.mutateAsync({
            listId: id,
            ingredient: item.ingredient,
            quantity: item.quantity,
            unit: item.unit,
          });
        }
      }
      setTemplateMsg(
        `Template applied: added ${missing.length} ${missing.length === 1 ? 'item' : 'items'} this list was missing.`
      );
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Could not apply the template. Please try again.'));
    } finally {
      setTemplateBusy(false);
    }
  }

  const filteredItems = useMemo(() => {
    let items = assessedItems;
    if (stillToBuyOnly) {
      // Shopping view: only what still needs buying — In pantry lines
      // and already-checked items are hidden.
      items = items.filter((i) => !i.inPantry && !i.checked);
    }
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
  }, [assessedItems, hideChecked, searchQuery, stillToBuyOnly]);

  const duplicateNames = useMemo(
    () => duplicateIngredientNames(filteredItems),
    [filteredItems]
  );

  const flatSortedItems = useMemo(() => {
    return [...filteredItems].sort((a, b) => compareGroceryItems(a, b, sortBy));
  }, [filteredItems, sortBy]);

  const grouped = useMemo(() => {
    const map = new Map<GroceryCategory, AssessedGroceryItem[]>();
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
      <div className="space-y-3" role="status" aria-busy="true" aria-label="Loading grocery list">
        <span className="sr-only">Loading grocery list…</span>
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
        {isAuthed && isError && (
          <div className="mt-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              loading={listFetching}
              onClick={() => void refetchList()}
            >
              Retry
            </Button>
          </div>
        )}
        <div className="mt-2">
          <Link to="/grocery" className="font-medium text-brand-900 underline">
            ← Back to grocery lists
          </Link>
        </div>
      </div>
    );
  }

  const total = assessedItems.length;
  // Left-to-buy and progress exclude In pantry lines.
  const buyableItems = assessedItems.filter((it) => !it.inPantry);
  const done = buyableItems.filter((it) => it.checked).length;
  const leftToBuy = buyableItems.length - done;
  const shoppingComplete = buyableItems.length > 0 && leftToBuy === 0;
  // In Still to buy, completion is the important empty state even when a
  // search is still entered; outside that view, an active search keeps its
  // no-results message.
  const showShoppingComplete =
    shoppingComplete && (stillToBuyOnly || !searchQuery.trim());
  const anyChecked = assessedItems.some((it) => it.checked);
  const pct =
    buyableItems.length > 0 ? Math.round((done / buyableItems.length) * 100) : 100;

  function toggle(item: GroceryItem) {
    if (!id) return;
    const apply = (checked: boolean) => {
      if (!isAuthed) guestUpdateItem(id, item._id, { checked });
      else update.mutate({ listId: id, itemId: item._id, patch: { checked } });
    };
    apply(!item.checked);
    undo.showUndo(
      item.checked
        ? `Unchecked ${item.ingredient}`
        : `Checked off ${item.ingredient}`,
      () => apply(item.checked)
    );
  }

  function applyPortions(item: GroceryItem, portions: number) {
    if (!id) return;
    // Planned floor + manual-extra tracking + uncheck on change; the
    // server derives the same fields from the portions patch.
    const next = applyPortionsToItem(item, portions);
    if (!isAuthed) {
      const state = useGuestStore.getState();
      useGuestStore.setState({
        groceryLists: state.groceryLists.map((l) =>
          l.id === id
            ? { ...l, items: l.items.map((it) => (it._id === item._id ? next : it)) }
            : l
        ),
      });
    } else {
      update.mutate({
        listId: id,
        itemId: item._id,
        patch: { portions: next.portions, quantity: next.quantity, checked: false },
      });
    }
    setDuplicateMatches(null);
    setAddName('');
    setAddQty('');
    setAddUnit('');
  }

  function clearAddForm() {
    setDuplicateMatches(null);
    setAddName('');
    setAddQty('');
    setAddUnit('');
  }

  /** Add the entered name/quantity as its own manual line, exactly as typed. */
  async function addEnteredAsSeparateItem() {
    if (!id) return;
    const ingredient = canonicalIngredientName(addName);
    if (!ingredient) return;
    const rawQuantity = addQty.trim() ? Number(addQty) : undefined;
    if (
      rawQuantity !== undefined &&
      (!Number.isFinite(rawQuantity) || rawQuantity <= 0)
    ) {
      setActionError('Quantity must be greater than zero.');
      return;
    }
    const quantity = rawQuantity;
    const unit = addUnit.trim().toLowerCase() || undefined;
    try {
      if (!isAuthed) {
        const normalized =
          quantity !== undefined ? normalizeUnit(quantity, unit) : null;
        const finalQuantity = normalized?.quantity ?? quantity;
        const finalUnit = normalized?.unit || undefined;
        const assessment = createPantryAssessor(guestPantry)(
          ingredient,
          finalQuantity !== undefined ? [{ quantity: finalQuantity, unit: finalUnit }] : []
        );
        guestAddItem(id, {
          _id: newGuestId(),
          ingredient,
          quantity: finalQuantity,
          unit: finalUnit,
          portions: 1,
          plannedPortions: 0,
          manualExtraPortions: 1,
          portionAmounts:
            finalQuantity !== undefined
              ? [{ quantity: finalQuantity, unit: finalUnit }]
              : undefined,
          category: categorizeIngredient(ingredient),
          checked: false,
          inPantry: assessment.inPantry,
          pantryStatus: assessment.pantryStatus,
        });
      } else {
        await addItem.mutateAsync({ listId: id, ingredient, quantity, unit });
      }
      clearAddForm();
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Could not add item'));
    }
  }

  async function handleAddItem() {
    if (!id || !list) return;
    const ingredient = canonicalIngredientName(addName);
    if (!ingredient) return;
    if (addQty.trim() && !(Number(addQty) > 0)) {
      setActionError('Quantity must be greater than zero.');
      return;
    }
    setActionError(null);
    // Duplicate (same canonical name, any recipe line): prompt instead of
    // silently duplicating or merging.
    const matches = assessedItems.filter(
      (i) => canonicalIngredientName(i.ingredient) === ingredient
    );
    if (matches.length > 0) {
      setDuplicateMatches(matches);
      return;
    }
    await addEnteredAsSeparateItem();
  }

  function setAll(checked: boolean) {
    if (!id) return;
    const previousChecked = new Map(assessedItems.map((it) => [it._id, it.checked]));
    const restore = () => {
      if (!isAuthed) {
        const state = useGuestStore.getState();
        useGuestStore.setState({
          groceryLists: state.groceryLists.map((l) =>
            l.id === id
              ? {
                  ...l,
                  items: l.items.map((it) => ({
                    ...it,
                    checked: previousChecked.get(it._id) ?? it.checked,
                  })),
                }
              : l
          ),
        });
      } else {
        for (const it of assessedItems) {
          const was = previousChecked.get(it._id);
          if (was !== undefined && was !== checked) {
            update.mutate({ listId: id, itemId: it._id, patch: { checked: was } });
          }
        }
      }
    };
    undo.showUndo(checked ? 'Checked off everything' : 'Unchecked everything', restore);
    if (!isAuthed) {
      // Select-all skips In pantry lines; deselect-all clears everything.
      // Use the same assessed flags the page shows.
      const inPantryIds = new Set(
        assessedItems.filter((i) => i.inPantry).map((i) => i._id)
      );
      const state = useGuestStore.getState();
      useGuestStore.setState({
        groceryLists: state.groceryLists.map((l) =>
          l.id === id
            ? {
                ...l,
                items: l.items.map((it) => ({
                  ...it,
                  checked: checked ? !inPantryIds.has(it._id) : false,
                })),
              }
            : l
        ),
      });
      return;
    }
    setAllChecked.mutate({
      listId: id,
      checked,
      inPantryItemIds: assessedItems.filter((i) => i.inPantry).map((i) => i._id),
    });
  }

  async function handleDelete() {
    if (!list) return;
    setConfirmingDelete(false);
    if (!isAuthed) {
      guestDeleteList(list.id);
      purgeOfflineQueue(list.id);
      navigate('/grocery', { replace: true });
      return;
    }
    try {
      await del.mutateAsync(list.id);
      purgeOfflineQueue(list.id);
      navigate('/grocery', { replace: true });
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Could not delete list'));
    }
  }

  return (
    <div className="space-y-6">
      <UndoToast toast={undo.toast} onDismiss={undo.dismiss} />
      {confirmingDelete && (
        <ConfirmDialog
          title="Delete grocery list?"
          message="Delete this grocery list? This cannot be undone."
          busy={del.isPending}
          onConfirm={() => void handleDelete()}
          onCancel={() => setConfirmingDelete(false)}
        />
      )}
      {actionError && <Alert variant="error">{actionError}</Alert>}
      <div>
        <Link to="/grocery" className="text-sm text-brand-700 hover:underline">
          ← All grocery lists
        </Link>
      </div>

      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-serif text-3xl font-semibold text-ink">Grocery list</h1>
          <p className="mt-1 text-sm text-ink-soft">
            {leftToBuy === 0
              ? 'Everything is purchased.'
              : `${leftToBuy} item${leftToBuy === 1 ? '' : 's'} left to buy`}{' '}
            · {done} of {buyableItems.length} purchased ({pct}%)
          </p>
          <p className="mt-1 text-sm text-ink-soft">
            Quantities cover the servings you plan to cook.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {done > 0 && (
            <Button
              size="sm"
              loading={transfer.isPending}
              onClick={handleTransfer}
              title="Add checked items to your pantry"
            >
              Add {done} checked to pantry
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={handleSaveTemplate}
            title="Save this list's items as a reusable template in this browser"
          >
            Save as template
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={templateBusy}
            disabled={!groceryTemplate}
            onClick={() => void handleApplyTemplate()}
            title={
              groceryTemplate
                ? 'Add the saved template items this list is missing'
                : 'Save a template first'
            }
          >
            Apply template
          </Button>
          <ExportGroceryPdfButton items={flatSortedItems} title="Grocery list" portionView={portionView} />
          <Button variant="ghost" size="sm" loading={del.isPending} onClick={() => setConfirmingDelete(true)} className="text-brand-800 hover:bg-brand-50">
            Delete
          </Button>
        </div>
      </header>

      {templateMsg && (
        <div role="status" className="rounded border border-line bg-canvas p-4 text-sm text-text">
          {templateMsg}
        </div>
      )}
      {transferMsg && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-line bg-canvas p-4 text-sm text-text animate-fadeIn">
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
        className="rounded-2xl border border-line bg-card p-4 sm:p-5 shadow-soft"
      >
        <div className="flex flex-col gap-3.5 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="relative flex-1">
            <input
          name="grocery-search"
              type="text"
              placeholder="Search this list…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search grocery items"
              className="h-11 w-full rounded-xl border border-line-strong bg-card px-3.5 pr-16 text-base text-ink sm:text-sm placeholder:text-ink-mute focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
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
          name="hide-checked"
              type="checkbox"
              checked={hideChecked}
              onChange={(e) => setHideChecked(e.target.checked)}
              className="h-4 w-4 rounded border-line-strong accent-brand-600"
            />
            Hide checked
          </label>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Grocery view">
            <button
              type="button"
              aria-pressed={!stillToBuyOnly}
              onClick={() => setStillToBuyOnly(false)}
              className={
                !stillToBuyOnly
                  ? 'min-h-[44px] rounded-full border border-brand-600 bg-brand-600 px-4 text-sm font-semibold text-white'
                  : 'min-h-[44px] rounded-full border border-line-strong bg-card px-4 text-sm font-medium text-ink hover:bg-canvas-soft'
              }
            >
              All items
            </button>
            <button
              type="button"
              aria-pressed={stillToBuyOnly}
              onClick={() => setStillToBuyOnly(true)}
              className={
                stillToBuyOnly
                  ? 'min-h-[44px] rounded-full border border-brand-600 bg-brand-600 px-4 text-sm font-semibold text-white'
                  : 'min-h-[44px] rounded-full border border-line-strong bg-card px-4 text-sm font-medium text-ink hover:bg-canvas-soft'
              }
            >
              Still to buy
            </button>
          </div>
          {total > 0 && (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={leftToBuy === 0 || setAllChecked.isPending}
                onClick={() => setAll(true)}
              >
                Select all
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={!anyChecked || setAllChecked.isPending}
                onClick={() => setAll(false)}
              >
                Deselect all
              </Button>
            </>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-line pt-4">
          <div className="flex flex-wrap items-center gap-2.5">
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
              className="h-11 rounded-full border border-line-strong bg-card px-3 text-base sm:text-sm font-medium text-ink focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
            >
              <option value="category">Store section</option>
              <option value="name-asc">Name (A → Z)</option>
              <option value="name-desc">Name (Z → A)</option>
              <option value="status">Unchecked first</option>
              <option value="quantity-desc">Quantity (high to low)</option>
              <option value="default">Original order</option>
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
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
                  localStorage.setItem('mealmate_grocery_group_mode_v2', val);
                } catch {
                  // Private mode / storage unavailable — the grouping choice just isn't persisted.
                }
              }}
              className="h-11 rounded-full border border-line-strong bg-card px-3 text-base sm:text-sm font-medium text-ink focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
            >
              <option value="category">Store section</option>
              <option value="recipe">Recipe</option>
              <option value="none">No grouping</option>
            </select>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <span className="text-xs font-semibold uppercase tracking-wider text-ink-mute">
            Quantities
          </span>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Quantity view">
            <button
              type="button"
              aria-pressed={portionView === 'total'}
              onClick={() => setPortionView('total')}
              className={
                portionView === 'total'
                  ? 'min-h-[44px] rounded-full border border-brand-600 bg-brand-600 px-4 text-sm font-semibold text-white'
                  : 'min-h-[44px] rounded-full border border-line-strong bg-card px-4 text-sm font-medium text-ink hover:bg-canvas-soft'
              }
            >
              Total (all portions)
            </button>
            <button
              type="button"
              aria-pressed={portionView === 'one'}
              onClick={() => setPortionView('one')}
              className={
                portionView === 'one'
                  ? 'min-h-[44px] rounded-full border border-brand-600 bg-brand-600 px-4 text-sm font-semibold text-white'
                  : 'min-h-[44px] rounded-full border border-line-strong bg-card px-4 text-sm font-medium text-ink hover:bg-canvas-soft'
              }
            >
              1 portion
            </button>
          </div>
        </div>

        <div className="mt-4 border-t border-line pt-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-ink-mute">
              Prices
            </span>
            <span className="text-sm font-medium text-ink">
              Total {priceTotals.converted ? '≈ ' : ''}{formatGroceryPriceIn(priceTotals.total, priceCurrency)}
            </span>
            <span className="text-sm text-ink-soft">
              ({priceTotals.pricedCount} of {total} priced)
            </span>
            <label className="flex items-center gap-2 text-xs text-ink-soft">
              Currency
              <select
                aria-label="Currency for entered prices"
                value={priceCurrency}
                onChange={(e) => {
                  const code = e.target.value as GroceryPriceCurrency;
                  setPriceCurrency(code);
                  if (id) saveGroceryPriceCurrency(id, code);
                }}
                className="h-9 rounded-full border border-line bg-card px-2 text-sm text-ink focus:border-brand-500 focus:outline-none"
              >
                {GROCERY_PRICE_CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="mt-1 text-sm text-ink-soft">
            Add a price to any item to see section totals and the full
            total. Each price keeps the currency you entered it in;
            switching currency converts the total at an approximate
            rate (not a live exchange rate) and never relabels your
            amounts. Prices you enter are saved only in this browser.
          </p>
          {rateNotes.map((note) => (
            <p key={note} className="mt-1 text-xs text-ink-mute">
              {note}
            </p>
          ))}
          {referencePrices === null ? (
            <p className="mt-1 text-sm text-ink-soft">
              Checking for online reference prices…
            </p>
          ) : referencePrices.available ? (
            <div className="mt-2">
              <p className="text-sm text-ink-soft">
                {priceSuggestions.length > 0
                  ? 'Online reference prices for items on this list. Use one as a starting point, or enter your own price.'
                  : 'Online reference prices are loaded, but none of the items on this list match them yet. You can still enter your own prices.'}
              </p>
              {priceSuggestions.length > 0 && (
                <ul className="mt-2.5 space-y-2.5">
                  {priceSuggestions.map(({ item, reference, estimatedLinePrice }) => (
                    <li
                      key={item._id}
                      className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-ink-soft"
                    >
                      <span className="capitalize text-ink">{item.ingredient}</span>
                      <span>
                        {estimatedLinePrice != null
                          ? `about ${formatGroceryPriceIn(estimatedLinePrice, priceCurrency)} (${formatReferenceUnitPrice(reference)})`
                          : formatReferenceUnitPrice(reference)}
                      </span>
                      {estimatedLinePrice != null &&
                        !(
                          prices[item._id]?.amount === estimatedLinePrice &&
                          prices[item._id]?.currency === priceCurrency
                        ) && (
                          <button
                            type="button"
                            onClick={() =>
                              handlePriceChange(
                                item,
                                estimatedLinePrice,
                                priceCurrency
                              )
                            }
                            className="rounded-full border border-line bg-card px-3 py-1.5 text-xs font-semibold text-ink hover:bg-canvas transition"
                          >
                            Use this price
                          </button>
                        )}
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-1.5 text-xs text-ink-mute">
                {regionalPriceSourceLabel(referencePrices)}{' '}
                {referencePrices.sourceUrl && (
                  <a
                    href={referencePrices.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-medium text-ink underline"
                  >
                    About this source
                  </a>
                )}
              </p>
            </div>
          ) : (
            <p className="mt-1 text-sm text-ink-soft">
              {referencePrices.message ??
                'Online reference prices are not available right now. You can still enter your own prices.'}
            </p>
          )}
          {priceTotals.pricedCount > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {CATEGORY_ORDER.filter((c) => priceTotals.byCategory.has(c)).map((c) => (
                <span
                  key={c}
                  className="inline-flex items-center rounded-md bg-canvas-soft px-2.5 py-1 text-[11px] font-medium text-ink-soft"
                >
                  {CATEGORY_LABELS[c].label}:{' '}
                  {formatGroceryPriceIn(priceTotals.byCategory.get(c)?.subtotal ?? 0, priceCurrency)}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <input
          name="add-item-name"
            type="text"
            placeholder="Add an item…"
            value={addName}
            onChange={(e) => setAddName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleAddItem();
            }}
            aria-label="New grocery item name"
            className="h-11 min-w-40 flex-1 rounded-xl border border-line-strong bg-card px-3.5 text-base text-ink sm:text-sm placeholder:text-ink-mute focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
          />
          <input
          name="add-item-quantity"
            type="number"
            min="0.01"
            step="any"
            placeholder="Qty"
            value={addQty}
            onChange={(e) => setAddQty(e.target.value)}
            aria-label="New grocery item quantity"
            className="h-11 w-24 rounded-xl border border-line-strong bg-card px-3.5 text-base text-ink sm:text-sm placeholder:text-ink-mute focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
          />
          <input
          name="add-item-unit"
            type="text"
            placeholder="Unit"
            value={addUnit}
            onChange={(e) => setAddUnit(e.target.value)}
            aria-label="New grocery item unit"
            className="h-11 w-24 rounded-xl border border-line-strong bg-card px-3.5 text-base text-ink sm:text-sm placeholder:text-ink-mute focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
          />
          <Button
            type="button"
            size="sm"
            disabled={!addName.trim() || addItem.isPending}
            onClick={() => void handleAddItem()}
          >
            Add item
          </Button>
        </div>
      </section>

      {total === 0 ? (
        <EmptyState
          title="This grocery list is empty"
          description="Add an item above, or add meals in the planner to build a list."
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
          {showShoppingComplete ? (
            <>
              <p className="font-semibold text-ink">Everything is checked off</p>
              <p className="mt-1 text-ink-mute">Shopping complete — nothing left to buy.</p>
            </>
          ) : searchQuery.trim() ? (
            <>
              <p className="font-semibold text-ink">No items match your active filters.</p>
              <p className="mt-1 text-ink-mute">Try adjusting your search query.</p>
            </>
          ) : (
            <>
              <p className="font-semibold text-ink">Nothing still to buy</p>
              <p className="mt-1 text-ink-mute">Everything on this list is already in your pantry.</p>
            </>
          )}
          {searchQuery && !showShoppingComplete && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="mt-4 inline-block rounded-md bg-canvas-soft px-3.5 py-2 text-xs font-semibold text-ink-soft hover:bg-canvas-soft"
            >
              Clear search
            </button>
          )}
        </div>
      ) : groupMode === 'category' ? (
        <div className="space-y-6">
          {grouped.map(({ category, items }) => {
            if (items.length === 0) return null;
            const meta = CATEGORY_LABELS[category];
            const categoryBuyable = items.filter((i) => !i.inPantry);
            const categoryChecked = categoryBuyable.filter((i) => i.checked).length;
            const categorySubtotal = priceTotals.byCategory.get(category);
            return (
              <section
                key={category}
                className="overflow-hidden rounded-xl border border-line bg-card shadow-soft"
              >
                <header className="flex items-center justify-between gap-3 border-b border-line bg-canvas-soft px-4 py-3.5">
                  <h2 className="text-sm font-semibold text-ink-soft">
                    <span aria-hidden className="mr-1.5">
                      {meta.icon}
                    </span>
                    {meta.label}
                  </h2>
                  <span className="text-xs font-medium text-ink-mute">
                    {categoryChecked}/{categoryBuyable.length}
                    {categorySubtotal &&
                      ` · ${formatGroceryPriceIn(categorySubtotal.subtotal, priceCurrency)}`}
                  </span>
                </header>
                <ul>
                  {items.map((item) => (
                    <GroceryItemRow
                      key={item._id}
                      item={item}
                      onToggle={toggle}
                      showCategoryBadge={false}
                      duplicateNames={duplicateNames}
                      portionView={portionView}
                      price={prices[item._id]}
                      priceCurrency={priceCurrency}
                      exchangeRates={exchangeRates}
                      onPriceChange={handlePriceChange}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      ) : groupMode === 'recipe' ? (
        <div className="space-y-6">
          {groupedByRecipe.map(({ title, items }) => {
            if (items.length === 0) return null;
            const groupBuyable = items.filter((i) => !i.inPantry);
            const groupChecked = groupBuyable.filter((i) => i.checked).length;
            return (
              <section
                key={title}
                className="overflow-hidden rounded-xl border border-line bg-card shadow-soft"
              >
                <header className="flex items-center justify-between gap-3 border-b border-line bg-canvas-soft px-4 py-3.5">
                  <h2 className="text-sm font-semibold text-ink-soft">{title}</h2>
                  <span className="text-xs font-medium text-ink-mute">
                    {groupChecked}/{groupBuyable.length}
                  </span>
                </header>
                <ul>
                  {items.map((item) => (
                    <GroceryItemRow
                      key={item._id}
                      item={item}
                      onToggle={toggle}
                      showCategoryBadge={true}
                      duplicateNames={duplicateNames}
                      portionView={portionView}
                      price={prices[item._id]}
                      priceCurrency={priceCurrency}
                      exchangeRates={exchangeRates}
                      onPriceChange={handlePriceChange}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        <section className="overflow-hidden rounded-xl border border-line bg-card shadow-soft">
          <header className="flex items-center justify-between gap-3 border-b border-line bg-canvas-soft px-4 py-3.5">
            <h2 className="text-sm font-semibold text-ink-soft">
              All Items ({flatSortedItems.length})
            </h2>
            <span className="text-xs font-medium text-ink-mute">
              {flatSortedItems.filter((i) => i.checked && !i.inPantry).length}/{flatSortedItems.filter((i) => !i.inPantry).length} purchased
            </span>
          </header>
          <ul>
            {flatSortedItems.map((item) => (
              <GroceryItemRow
                key={item._id}
                item={item}
                onToggle={toggle}
                showCategoryBadge={true}
                duplicateNames={duplicateNames}
                portionView={portionView}
                price={prices[item._id]}
                priceCurrency={priceCurrency}
                exchangeRates={exchangeRates}
                onPriceChange={handlePriceChange}
              />
            ))}
          </ul>
        </section>
      )}

      {duplicateMatches && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Item already in your grocery list"
        >
          <div className="w-full max-w-md rounded-2xl bg-card p-5 shadow-soft">
            <h2 className="text-base font-semibold text-ink">
              This is already in your grocery list.
            </h2>
            <p className="mt-1 text-sm text-ink-soft">
              Add another portion to an existing line
              {addQty.trim()
                ? `, add your entered ${addQty.trim()}${addUnit.trim() ? ` ${addUnit.trim()}` : ''} as its own item,`
                : ''}{' '}
              or keep the planned portions as they are.
            </p>
            <div className="mt-4 space-y-3">
              {duplicateMatches.map((item) => (
                <div
                  key={item._id}
                  className="rounded-xl border border-line p-4"
                >
                  <p className="text-sm font-medium capitalize text-ink">
                    {groceryDisplayName(item, duplicateNames)}
                  </p>
                  <p className="mt-0.5 text-sm text-ink-soft">
                    Currently {item.portions ?? 1} portion
                    {(item.portions ?? 1) === 1 ? '' : 's'}
                    {groceryAmountLabel(item) ? ` · ${groceryAmountLabel(item)}` : ''}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-3">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => applyPortions(item, (item.portions ?? 1) + 1)}
                    >
                      Add another portion
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-5 flex flex-wrap justify-end gap-3">
              {addQty.trim() && Number.isFinite(Number(addQty)) && Number(addQty) > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => void addEnteredAsSeparateItem()}
                >
                  Add {addQty.trim()}
                  {addUnit.trim() ? ` ${addUnit.trim()}` : ''} as its own item
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={clearAddForm}
              >
                Keep planned portions
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setDuplicateMatches(null)}
              >
                Cancel
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
