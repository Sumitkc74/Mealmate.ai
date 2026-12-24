import { useState, useMemo, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { PantryItem, Recipe } from '@/types';
import { ingredientsMatch } from '@/lib/ingredientMatch';
import { resolveImageUrl } from '@/lib/api';
import { wikimediaThumbUrl } from '@/lib/imageSrcset';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import {
  PANTRY_CATEGORIES,
  SHELF_LIFE_ESTIMATES,
  SHELF_LIFE_PRESETS,
  getCategoryMeta,
} from './pantryMeta';
import {
  applyPantryEdit,
  expiryStatus,
  findPantryDuplicate,
  findPantryDuplicateGroups,
  mergeAllPantryDuplicates,
  knownIngredientNames,
  suggestPantryCategory,
  validatePantryEdit,
  type PantryEditDraft,
} from '@/lib/pantryItems';
import { parseBulkPantryLines } from '@/lib/pantryBulk';

const COMMON_STAPLES = [
  { ingredient: 'olive oil', category: 'pantry', quantity: '1', unit: 'btl' },
  { ingredient: 'garlic', category: 'produce', quantity: '1', unit: 'head' },
  { ingredient: 'onion', category: 'produce', quantity: '2', unit: 'pcs' },
  { ingredient: 'eggs', category: 'dairy', quantity: '12', unit: 'pcs' },
  { ingredient: 'butter', category: 'dairy', quantity: '1', unit: 'block' },
  { ingredient: 'salt', category: 'pantry' },
  { ingredient: 'black pepper', category: 'pantry' },
  { ingredient: 'pasta', category: 'pantry', quantity: '500', unit: 'g' },
  { ingredient: 'rice', category: 'pantry', quantity: '1', unit: 'kg' },
  { ingredient: 'soy sauce', category: 'pantry' },
];


interface Props {
  items: PantryItem[];
  onAdd: (item: PantryItem) => Promise<void> | void;
  /** Add several items in one save (bulk paste). Falls back to onAdd each. */
  onAddMany?: (items: PantryItem[]) => Promise<void> | void;
  /** Recipe library, for recipes using expiring ingredients. */
  recipes?: Recipe[];
  onRemove: (index: number) => Promise<void> | void;
  /** Save an edited item (name/quantity/unit/category/expiry). */
  onUpdate?: (index: number, item: PantryItem) => Promise<void> | void;
  onClearAll?: () => Promise<void> | void;
  /** Replace the whole pantry (duplicate merge). */
  onReplace?: (items: PantryItem[]) => Promise<void> | void;
  isUpdating?: boolean;
  /** Extra known ingredient names (e.g. from the recipe library). */
  knownNames?: string[];
}

export function PantryInventorySection({
  items,
  onAdd,
  onAddMany,
  recipes = [],
  onRemove,
  onUpdate,
  onClearAll,
  onReplace,
  isUpdating = false,
  knownNames = [],
}: Props) {
  const [draft, setDraft] = useState({
    ingredient: '',
    quantity: '',
    unit: '',
    category: 'produce',
  });
  const [selectedPresetDays, setSelectedPresetDays] = useState<number | null>(null);
  // Once the user picks a category by hand, stop auto-suggesting for
  // this item so their choice is never overwritten while typing.
  const [categoryTouched, setCategoryTouched] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [showOnlyExpiring, setShowOnlyExpiring] = useState(false);
  const [viewMode, setViewMode] = useState<'grouped' | 'list'>('grouped');
  const [confirmClear, setConfirmClear] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const bulkItems = useMemo(() => parseBulkPantryLines(bulkText), [bulkText]);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<PantryEditDraft>({
    ingredient: '', quantity: '', unit: '', category: 'other', expiryDate: '',
  });
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);

  function startEdit(index: number) {
    const item = items[index];
    if (!item) return;
    setEditingIndex(index);
    setEditError(null);
    setEditDraft({
      ingredient: item.ingredient,
      quantity: item.quantity ?? '',
      unit: item.unit ?? '',
      category: (item.category || 'other').toLowerCase(),
      expiryDate: item.expiresAt ? item.expiresAt.slice(0, 10) : '',
    });
  }

  async function saveEdit(e: FormEvent) {
    e.preventDefault();
    if (editingIndex === null || !onUpdate) return;
    const problem = validatePantryEdit(editDraft);
    if (problem) {
      setEditError(problem);
      return;
    }
    const original = items[editingIndex];
    if (!original) return;
    setEditBusy(true);
    try {
      await onUpdate(editingIndex, applyPantryEdit(original, editDraft));
      setEditingIndex(null);
      setEditError(null);
    } catch {
      setEditError('Could not save your changes. Please try again.');
    } finally {
      setEditBusy(false);
    }
  }

  // Compute summary stats & list of expiring/expired items
  const { stats, expiringItems } = useMemo(() => {
    let expiringCount = 0;
    const expiringList: PantryItem[] = [];
    for (const item of items) {
      const { status } = expiryStatus(item.expiresAt);
      if (status === 'expiring' || status === 'expired') {
        expiringCount++;
        expiringList.push(item);
      }
    }
    return {
      stats: {
        total: items.length,
        expiring: expiringCount,
      },
      expiringItems: expiringList,
    };
  }, [items]);

  // Recipes that use ingredients expiring within 7 days (not expired).
  const expiringRecipes = useMemo(() => {
    const soon = items.filter((i) => expiryStatus(i.expiresAt).status === 'expiring');
    if (soon.length === 0 || recipes.length === 0) return [];
    return recipes
      .map((recipe) => {
        const uses = soon.filter((item) =>
          (recipe.ingredients ?? []).some((ing) => ingredientsMatch(ing.name, item.ingredient))
        );
        const soonest = Math.min(
          ...uses.map((u) => expiryStatus(u.expiresAt).daysLeft ?? 99)
        );
        return { recipe, uses, soonest };
      })
      .filter((r) => r.uses.length > 0)
      .sort((a, b) => b.uses.length - a.uses.length || a.soonest - b.soonest)
      .slice(0, 4);
  }, [items, recipes]);

  async function handleBulkAdd() {
    if (bulkItems.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      if (onAddMany) await onAddMany(bulkItems);
      else for (const item of bulkItems) await onAdd(item);
      setBulkText('');
      setBulkOpen(false);
    } finally {
      setBulkBusy(false);
    }
  }

  // Current effective shelf life days for draft
  const effectiveShelfLifeDays =
    selectedPresetDays ?? (SHELF_LIFE_ESTIMATES[draft.category] ?? 14);

  // Filter items by category & search query & expiring toggle
  const filteredItems = useMemo(() => {
    return items
      .map((item, originalIndex) => ({ item, originalIndex }))
      .filter(({ item }) => {
        if (showOnlyExpiring) {
          const { status } = expiryStatus(item.expiresAt);
          if (status !== 'expiring' && status !== 'expired') return false;
        }

        if (selectedCategory !== 'all') {
          const itemCat = (item.category || 'other').toLowerCase();
          if (itemCat !== selectedCategory) return false;
        }

        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase().trim();
          const matchName = item.ingredient.toLowerCase().includes(q);
          const matchCat = (item.category || '').toLowerCase().includes(q);
          if (!matchName && !matchCat) return false;
        }

        return true;
      });
  }, [items, selectedCategory, searchQuery, showOnlyExpiring]);

  // Group items by category
  const groupedItems = useMemo(() => {
    const groups: Record<string, { meta: ReturnType<typeof getCategoryMeta>; list: typeof filteredItems }> = {};
    for (const entry of filteredItems) {
      const cat = (entry.item.category || 'other').toLowerCase();
      if (!groups[cat]) {
        groups[cat] = {
          meta: getCategoryMeta(cat),
          list: [],
        };
      }
      groups[cat].list.push(entry);
    }
    return groups;
  }, [filteredItems]);

  // Suggestions only while typing, capped — a full datalist in the DOM
  // is heavy and duplicates item names elsewhere on the page.
  const ingredientSuggestions = useMemo(() => {
    const q = draft.ingredient.trim().toLowerCase();
    if (!q) return [];
    return knownIngredientNames(items, knownNames)
      .filter((name) => name.includes(q))
      .slice(0, 50);
  }, [items, knownNames, draft.ingredient]);
  const duplicateGroups = useMemo(() => findPantryDuplicateGroups(items), [items]);
  const [mergeBusy, setMergeBusy] = useState(false);
  async function handleMergeDuplicates() {
    if (!onReplace || mergeBusy) return;
    setMergeBusy(true);
    try {
      await onReplace(mergeAllPantryDuplicates(items).items);
    } finally {
      setMergeBusy(false);
    }
  }
  const suggestedCategory = suggestPantryCategory(draft.ingredient);
  const draftDuplicate = draft.ingredient.trim()
    ? findPantryDuplicate(items, { ingredient: draft.ingredient, unit: draft.unit })
    : undefined;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const ingredient = draft.ingredient.trim().toLowerCase();
    if (!ingredient) return;

    const days = effectiveShelfLifeDays;
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

    await onAdd({
      ingredient,
      quantity: draft.quantity.trim() || undefined,
      unit: draft.unit.trim().toLowerCase() || undefined,
      addedAt: new Date().toISOString(),
      expiresAt,
      category: draft.category,
    });

    setDraft({ ingredient: '', quantity: '', unit: '', category: draft.category });
    setSelectedPresetDays(null);
    setCategoryTouched(false);
  };

  const handleAddStaple = async (staple: typeof COMMON_STAPLES[0]) => {
    const days = SHELF_LIFE_ESTIMATES[staple.category] ?? 14;
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

    await onAdd({
      ingredient: staple.ingredient,
      quantity: staple.quantity,
      unit: staple.unit,
      category: staple.category,
      addedAt: new Date().toISOString(),
      expiresAt,
    });
  };

  return (
    <section aria-label="In your pantry" className="mm-card p-5 sm:p-6">
      {/* ─── Header: Clean & Typographic ─── */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-line pb-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-serif font-semibold text-text">In your pantry</h2>
            <span className="rounded border border-line bg-canvas px-2.5 py-0.5 text-xs font-mono text-text-muted">
              {stats.total} {stats.total === 1 ? 'item' : 'items'}
            </span>
            {stats.expiring > 0 && (
              <button
                type="button"
                onClick={() => setShowOnlyExpiring(!showOnlyExpiring)}
                className={`rounded px-2.5 py-0.5 text-[11px] font-mono transition border ${
                  showOnlyExpiring
                    ? 'bg-ink text-canvas border-ink font-semibold'
                    : 'bg-canvas text-terracotta border-line hover:border-terracotta'
                }`}
                title="Filter to items expiring soon"
              >
                {stats.expiring} expiring soon {showOnlyExpiring ? '(active)' : ''}
              </button>
            )}
          </div>
          <p className="mt-0.5 text-xs text-text-muted">
            Items you have at home. They stay on grocery lists, marked “In pantry”.
          </p>
        </div>

        {/* View mode toggle & clear all */}
        <div className="flex items-center gap-2 self-start sm:self-center">
          <div className="inline-flex rounded bg-canvas p-0.5 border border-line" role="group" aria-label="View mode">
            <button
              type="button"
              onClick={() => setViewMode('grouped')}
              className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                viewMode === 'grouped' ? 'bg-card text-text font-semibold' : 'text-text-muted hover:text-text'
              }`}
            >
              Grouped
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                viewMode === 'list' ? 'bg-card text-text font-semibold' : 'text-text-muted hover:text-text'
              }`}
            >
              List
            </button>
          </div>

          {items.length > 0 && onClearAll && (
            <div>
              {confirmClear ? (
                <div className="flex items-center gap-1 bg-canvas px-2 py-0.5 rounded border border-line text-xs">
                  <span className="text-[11px] text-terracotta">Clear all?</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await onClearAll();
                      setConfirmClear(false);
                    }}
                    className="font-bold text-terracotta hover:underline px-1"
                  >
                    Yes
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="text-text-muted hover:text-text px-1"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="text-xs text-text-muted hover:text-terracotta transition px-1"
                >
                  Clear all
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ─── Expiring Items Alert Banner ─── */}
      {stats.expiring > 0 && (
        <div className="mt-3.5 rounded border border-line bg-canvas p-3 text-xs text-text flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <div>
              <span className="font-semibold text-text">
                {stats.expiring} {stats.expiring === 1 ? 'item expires' : 'items expire'} soon:
              </span>{' '}
              <span className="text-text-muted">
                {expiringItems.slice(0, 3).map((it) => it.ingredient).join(', ')}
                {expiringItems.length > 3 ? ` +${expiringItems.length - 3} more` : ''}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowOnlyExpiring(!showOnlyExpiring)}
            className="rounded border border-line bg-card hover:bg-canvas px-2.5 py-1 text-[11px] font-mono font-medium text-text transition-colors"
          >
            {showOnlyExpiring ? 'Show All Items' : 'Show expiring items'}
          </button>
        </div>
      )}

      {/* ─── Duplicate rows (from imports/edits) ─── */}
      {duplicateGroups.length > 0 && (
        <div className="mt-3.5 rounded border border-line bg-canvas p-3 text-xs text-text">
          <p className="font-semibold">
            {duplicateGroups.length}{' '}
            {duplicateGroups.length === 1 ? 'ingredient appears' : 'ingredients appear'}{' '}
            more than once:
          </p>
          <ul className="mt-1 space-y-0.5 text-text-muted">
            {duplicateGroups.map((g) => (
              <li key={g.ingredient}>
                <span className="capitalize text-text">{g.ingredient}</span> ×{g.items.length}
                {' — '}
                {g.items
                  .map((i) => `${i.quantity ?? '?'}${i.unit ? ` ${i.unit}` : ''}`)
                  .join(', ')}
                {!g.mergeable &&
                  ' (different units or unclear quantities — edit them to the same unit to merge)'}
              </li>
            ))}
          </ul>
          {onReplace && duplicateGroups.some((g) => g.mergeable) && (
            <button
              type="button"
              disabled={mergeBusy || isUpdating}
              onClick={() => void handleMergeDuplicates()}
              className="mt-2 rounded border border-line bg-card hover:bg-canvas px-2.5 py-1 text-[11px] font-mono font-medium text-text transition-colors disabled:opacity-60"
            >
              Merge duplicates into one row each
            </button>
          )}
        </div>
      )}

      {/* ─── Search & Category Filter Bar ─── */}
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {/* Search */}
        <div className="relative flex-1 max-w-sm">
          <input
            name="pantry-search"
            aria-label="Search your pantry ingredients"
            type="text"
            placeholder="Search your pantry ingredients..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-11 w-full rounded border border-line bg-card pl-3.5 pr-14 text-base sm:text-sm text-text placeholder:text-text-muted focus:border-terracotta focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-text-muted hover:text-text font-mono"
              aria-label="Clear search"
            >
              Clear
            </button>
          )}
        </div>

        {/* Category Filter Chips */}
        <div className="flex items-center gap-1 overflow-x-auto pb-1 scrollbar-none">
          {PANTRY_CATEGORIES.map((cat) => {
            const count =
              cat.id === 'all'
                ? items.length
                : items.filter((it) => (it.category || 'other').toLowerCase() === cat.id).length;

            const isSelected = selectedCategory === cat.id;

            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat.id);
                  setShowOnlyExpiring(false);
                }}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded px-2.5 py-1 text-xs transition border ${
                  isSelected
                    ? 'bg-ink text-canvas border-ink font-medium'
                    : 'bg-canvas text-text-muted hover:text-text border-line'
                }`}
              >
                <span>{cat.label}</span>
                <span className={`text-[10px] font-mono ${isSelected ? 'text-canvas/80' : 'text-text-muted'}`}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ─── Add Input with Quick Shelf-Life Presets ─── */}
      <div className="mt-4 rounded border border-line bg-canvas p-3.5">
        <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Input
            aria-label="Ingredient name"
            list="pantry-ingredient-suggestions"
            placeholder="Ingredient name (e.g. olive oil)..."
            value={draft.ingredient}
            onChange={(e) => {
              const ingredient = e.target.value;
              const suggested = categoryTouched
                ? null
                : suggestPantryCategory(ingredient);
              setDraft((d) => ({
                ...d,
                ingredient,
                category: suggested ?? d.category,
              }));
              if (suggested) setSelectedPresetDays(null);
            }}
            required
            className="bg-card flex-1"
          />
          <Input
            aria-label="Quantity"
            placeholder="Qty"
            value={draft.quantity}
            onChange={(e) => setDraft((d) => ({ ...d, quantity: e.target.value }))}
            className="bg-card sm:w-24"
          />
          <Input
            aria-label="Unit"
            placeholder="Unit"
            value={draft.unit}
            onChange={(e) => setDraft((d) => ({ ...d, unit: e.target.value }))}
            className="bg-card sm:w-28"
          />
          <select
            name="pantry-item-category"
            aria-label="Category"
            value={draft.category}
            onChange={(e) => {
              setCategoryTouched(true);
              setDraft((d) => ({ ...d, category: e.target.value }));
              setSelectedPresetDays(null);
            }}
            className="h-11 rounded border border-line bg-card px-3 text-base sm:text-sm text-text focus:border-terracotta focus:outline-none"
          >
            <option value="produce">Produce</option>
            <option value="dairy">Dairy</option>
            <option value="meat">Meat</option>
            <option value="seafood">Seafood</option>
            <option value="bakery">Bakery</option>
            <option value="pantry">Pantry</option>
            <option value="frozen">Frozen</option>
            <option value="other">Other</option>
          </select>
          <Button type="submit" loading={isUpdating} className="h-9 px-4 text-xs shrink-0 bg-ink hover:bg-terracotta text-canvas">
            + Add
          </Button>
        </form>
        <datalist id="pantry-ingredient-suggestions">
          {ingredientSuggestions.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        {suggestedCategory && !categoryTouched && (
          <p className="mt-2 text-[11px] text-text-muted" role="status">
            Category suggested from the name. Change it if needed.
          </p>
        )}
        {draftDuplicate && (
          <p className="mt-2 text-[11px] text-text-muted" role="status">
            Already in your pantry
            {draftDuplicate.quantity
              ? ` (${draftDuplicate.quantity}${draftDuplicate.unit ? ` ${draftDuplicate.unit}` : ''})`
              : ''}
            . Adding the same unit adds the quantities together.
          </p>
        )}

        {/* Shelf-Life Presets */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs border-t border-line/50 pt-2">
          <span className="text-ink-mute text-[11px] font-medium mr-1">Shelf-life preset:</span>
          {SHELF_LIFE_PRESETS.map((preset) => {
            const isSelected = effectiveShelfLifeDays === preset.days;
            return (
              <button
                key={preset.days}
                type="button"
                onClick={() => setSelectedPresetDays(preset.days)}
                className={`rounded-md px-2 py-0.5 text-[11px] transition border ${
                  isSelected
                    ? 'bg-brand-700 text-white border-brand-700 font-semibold shadow-2xs'
                    : 'bg-card text-ink-soft border-line hover:border-brand-300'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
          <span className="text-[10px] text-ink-mute ml-auto">
            Expires in {effectiveShelfLifeDays} days
          </span>
        </div>

        {/* Quick staple shortcuts */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-ink-mute text-[11px] font-medium mr-1">Quick add staples:</span>
          {COMMON_STAPLES.map((s) => {
            const hasIt = items.some((it) => it.ingredient.toLowerCase() === s.ingredient.toLowerCase());
            if (hasIt) return null;
            return (
              <button
                key={s.ingredient}
                type="button"
                onClick={() => handleAddStaple(s)}
                className="inline-flex items-center gap-0.5 rounded-full bg-card px-2 py-0.5 text-[11px] text-ink-soft border border-line hover:border-brand-300 hover:text-brand-800 transition"
              >
                <span>+</span>
                <span className="capitalize">{s.ingredient}</span>
              </button>
            );
          })}
        </div>
      </div>


      {/* ─── Bulk entry: paste one item per line ─── */}
      <div className="mt-3">
        <button
          type="button"
          aria-expanded={bulkOpen}
          onClick={() => setBulkOpen((v) => !v)}
          className="text-xs font-medium text-brand-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 rounded"
        >
          {bulkOpen ? 'Hide add-many' : 'Add many at once'}
        </button>
        {bulkOpen && (
          <div className="mt-2 rounded border border-line bg-canvas p-3.5">
            <p className="text-xs text-text-muted">
              Paste one item per line, like “2 kg rice” or “eggs x12”. Check the preview, then add them all.
            </p>
            <textarea
              aria-label="Paste pantry items, one per line"
              rows={5}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={'2 kg rice\n500g pasta\neggs x12\nmilk 1 l\nspinach'}
              className="mt-2 min-h-24 w-full rounded border border-line bg-card px-3.5 py-2.5 text-base sm:text-sm text-text placeholder:text-text-muted focus:border-terracotta focus:outline-none"
            />
            {bulkText.trim() && (
              bulkItems.length > 0 ? (
                <ul aria-label="Bulk add preview" className="mt-2 flex flex-wrap gap-1.5">
                  {bulkItems.map((item, i) => (
                    <li key={`${item.ingredient}-${i}`} className="rounded-full border border-line bg-card px-2.5 py-1 text-[11px] text-ink">
                      <span className="capitalize">{item.ingredient}</span>
                      {item.quantity && (
                        <span className="text-ink-mute"> · {item.quantity}{item.unit ? ` ${item.unit}` : ''}</span>
                      )}
                      <span className="text-ink-mute"> · {getCategoryMeta(item.category).label}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-text-muted" role="status">
                  Nothing readable yet. Put one item on each line.
                </p>
              )
            )}
            <div className="mt-3 flex items-center gap-2">
              <Button
                type="button"
                loading={bulkBusy || isUpdating}
                disabled={bulkItems.length === 0}
                onClick={() => void handleBulkAdd()}
                className="h-9 px-4 text-xs shrink-0 bg-ink hover:bg-terracotta text-canvas"
              >
                Add {bulkItems.length} {bulkItems.length === 1 ? 'item' : 'items'}
              </Button>
              <button
                type="button"
                onClick={() => { setBulkText(''); setBulkOpen(false); }}
                className="text-xs text-text-muted hover:text-text px-1"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ─── Recipes using expiring ingredients ─── */}
      {expiringRecipes.length > 0 && (
        <section aria-labelledby="use-it-up-heading" className="mt-5 rounded border border-line bg-canvas p-3.5">
          <h3 id="use-it-up-heading" className="font-serif text-sm font-semibold text-text">
            Use it up before it expires
          </h3>
          <p className="mt-0.5 text-xs text-text-muted">
            These recipes use ingredients that expire within a week.
          </p>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2">
            {expiringRecipes.map(({ recipe, uses }) => {
              const img = recipe.imageUrl
                ? (wikimediaThumbUrl(recipe.imageUrl, 250) ?? resolveImageUrl(recipe.imageUrl))
                : undefined;
              return (
                <li key={recipe.id}>
                  <Link
                    to={`/recipes/${recipe.id}`}
                    className="flex items-center gap-3 rounded border border-line bg-card p-2.5 transition hover:border-brand-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    {img && (
                      <img src={img} alt="" loading="lazy" className="h-12 w-12 shrink-0 rounded object-cover" />
                    )}
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-ink">{recipe.title}</span>
                      <span className="block text-[11px] text-text-muted">
                        Uses {uses.map((u) => `${u.ingredient} (${expiryStatus(u.expiresAt).label.toLowerCase()})`).join(', ')}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* ─── Edit item ─── */}
      {editingIndex !== null && onUpdate && (
        <form
          onSubmit={saveEdit}
          aria-label={`Edit ${items[editingIndex]?.ingredient ?? 'pantry item'}`}
          className="mt-4 rounded border border-line bg-canvas p-3.5"
        >
          <h3 className="font-serif text-sm font-semibold text-text">
            Edit item
          </h3>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <Input
              aria-label="Edit ingredient name"
              placeholder="Ingredient name"
              value={editDraft.ingredient}
              onChange={(e) => setEditDraft((d) => ({ ...d, ingredient: e.target.value }))}
              className="bg-card flex-1"
            />
            <Input
              aria-label="Edit quantity"
              placeholder="Qty"
              value={editDraft.quantity}
              onChange={(e) => setEditDraft((d) => ({ ...d, quantity: e.target.value }))}
              className="bg-card sm:w-24"
            />
            <Input
              aria-label="Edit unit"
              placeholder="Unit"
              value={editDraft.unit}
              onChange={(e) => setEditDraft((d) => ({ ...d, unit: e.target.value }))}
              className="bg-card sm:w-28"
            />
            <select
              aria-label="Edit category"
              value={editDraft.category}
              onChange={(e) => setEditDraft((d) => ({ ...d, category: e.target.value }))}
              className="h-11 rounded border border-line bg-card px-3 text-base sm:text-sm text-text focus:border-terracotta focus:outline-none"
            >
              <option value="produce">Produce</option>
              <option value="dairy">Dairy</option>
              <option value="meat">Meat</option>
              <option value="seafood">Seafood</option>
              <option value="bakery">Bakery</option>
              <option value="pantry">Pantry</option>
              <option value="frozen">Frozen</option>
              <option value="other">Other</option>
            </select>
            <label className="flex items-center gap-1.5 text-xs text-text-muted">
              Expires
              <input
                type="date"
                aria-label="Edit expiry date"
                value={editDraft.expiryDate}
                onChange={(e) => setEditDraft((d) => ({ ...d, expiryDate: e.target.value }))}
                className="h-11 rounded border border-line bg-card px-2 text-base sm:text-sm text-text focus:border-terracotta focus:outline-none"
              />
            </label>
          </div>
          <p className="mt-1.5 text-[11px] text-text-muted">
            Leave the expiry date blank if the item keeps for a long time.
          </p>
          {editError && (
            <p role="alert" className="mt-2 text-xs text-terracotta">
              {editError}
            </p>
          )}
          <div className="mt-3 flex items-center gap-2">
            <Button
              type="submit"
              loading={editBusy || isUpdating}
              className="h-9 px-4 text-xs shrink-0 bg-ink hover:bg-terracotta text-canvas"
            >
              Save changes
            </Button>
            <button
              type="button"
              onClick={() => { setEditingIndex(null); setEditError(null); }}
              className="text-xs text-text-muted hover:text-text px-1"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* ─── Items Display: Clean Interactive Chips Grouped by Category ─── */}
      <div className="mt-5">
        {items.length === 0 ? (
          <div className="rounded border border-dashed border-line bg-canvas p-8 text-center text-xs text-text-muted">
            <p className="font-serif font-medium text-text text-sm">Your pantry is currently empty</p>
            <p className="mt-1 text-text-muted max-w-sm mx-auto">
              Add ingredients you use often, or tap a common item above.
            </p>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="rounded border border-line bg-canvas p-6 text-center text-xs text-text-muted">
            <p>No pantry items match your current search.</p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedCategory('all');
                setShowOnlyExpiring(false);
              }}
              className="mt-1 text-terracotta underline"
            >
              Reset filters
            </button>
          </div>
        ) : viewMode === 'grouped' ? (
          /* ─── Clean Modern Chips Grouped by Category ─── */
          <div className="space-y-4">
            {Object.entries(groupedItems).map(([catKey, { meta, list }]) => (
              <div key={catKey} className="rounded border border-line bg-card p-3.5">
                {/* Category Header */}
                <div className="mb-2.5 flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <h3 className="font-serif text-xs font-semibold text-text uppercase tracking-wider">
                      {meta.label}
                    </h3>
                  </div>
                  <span className="text-[10px] font-mono text-text-muted">
                    {list.length} {list.length === 1 ? 'item' : 'items'}
                  </span>
                </div>

                {/* Interactive Chips Container */}
                <div className="flex flex-wrap gap-2">
                  {list.map(({ item, originalIndex }) => {
                    const freshness = expiryStatus(item.expiresAt);

                    return (
                      <span
                        key={`${item.ingredient}-${originalIndex}`}
                        className={`group inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition border ${
                          freshness.status === 'expired'
                            ? 'bg-red-50/90 text-red-900 border-red-200 shadow-2xs'
                            : freshness.status === 'expiring'
                            ? 'bg-amber-50/90 text-amber-900 border-amber-200 shadow-2xs'
                            : 'bg-canvas-soft text-ink border-line hover:border-brand-300'
                        }`}
                      >
                        {/* Freshness Status Dot */}
                        {freshness.status === 'expired' ? (
                          <span className="h-1.5 w-1.5 rounded-full bg-red-500" title="Expired" />
                        ) : freshness.status === 'expiring' ? (
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" title={freshness.label} />
                        ) : null}

                        {/* Ingredient Name */}
                        <span className="font-medium capitalize">{item.ingredient}</span>

                        {/* Subtle Quantity Pill */}
                        {item.quantity && (
                          <span className="rounded bg-black/5 px-1 py-0.2 text-[10px] font-normal text-ink-soft">
                            {item.quantity} {item.unit || ''}
                          </span>
                        )}

                        {/* Expiry subtle text if expiring or expired */}
                        {freshness.status === 'expired' ? (
                          <span className="rounded-full bg-red-100 text-red-800 px-1.5 py-0.2 text-[10px] font-bold">
                            Expired
                          </span>
                        ) : freshness.status === 'expiring' ? (
                          <span className="rounded-full bg-amber-100 text-amber-800 px-1.5 py-0.2 text-[10px] font-bold">
                            {freshness.label}
                          </span>
                        ) : freshness.daysLeft !== null ? (
                          <span className="text-[10px] text-ink-mute">
                            · {freshness.daysLeft}d
                          </span>
                        ) : null}

                        {onUpdate && (
                          <button
                            type="button"
                            onClick={() => startEdit(originalIndex)}
                            aria-label={`Edit ${item.ingredient}`}
                            className="ml-1 rounded px-1 text-text-muted hover:text-terracotta hover:bg-canvas transition text-[11px] underline"
                          >
                            Edit
                          </button>
                        )}
                        {/* Remove Action Button */}
                        <button
                          type="button"
                          onClick={() => onRemove(originalIndex)}
                          aria-label={`Remove ${item.ingredient}`}
                          className="ml-1 rounded px-1 text-text-muted hover:text-terracotta hover:bg-canvas transition font-mono text-xs"
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        ) : (
          /* ─── Sleek Minimalist Table List ─── */
          <div className="overflow-hidden rounded border border-line bg-card">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-canvas/60 text-[11px] font-mono text-text-muted">
                <tr>
                  <th scope="col" className="px-4 py-2">Ingredient</th>
                  <th scope="col" className="px-3 py-2">Category</th>
                  <th scope="col" className="px-3 py-2">Quantity</th>
                  <th scope="col" className="px-3 py-2">Freshness Status</th>
                  <th scope="col" className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/40">
                {filteredItems.map(({ item, originalIndex }) => {
                  const meta = getCategoryMeta(item.category);
                  const freshness = expiryStatus(item.expiresAt);

                  return (
                    <tr
                      key={`${item.ingredient}-${originalIndex}`}
                      className={
                        freshness.status === 'expired'
                          ? 'bg-red-50/90 hover:bg-red-50 transition'
                          : freshness.status === 'expiring'
                            ? 'bg-amber-50/90 hover:bg-amber-50 transition'
                            : 'hover:bg-canvas/30 transition'
                      }
                    >
                      <td className="px-4 py-2 font-medium text-text capitalize">
                        {item.ingredient}
                      </td>
                      <td className="px-3 py-2 text-text-muted">
                        <span className="capitalize">{meta.label}</span>
                      </td>
                      <td className="px-3 py-2 text-text-muted font-mono">
                        {item.quantity ? `${item.quantity} ${item.unit || ''}` : '-'}
                      </td>
                      <td className="px-3 py-2 font-mono">
                        {freshness.status === 'expired' ? (
                          <span className="rounded bg-canvas border border-terracotta px-1.5 py-0.5 text-[10px] text-terracotta">
                            Expired
                          </span>
                        ) : freshness.status === 'expiring' ? (
                          <span className="rounded bg-canvas border border-line px-1.5 py-0.5 text-[10px] text-terracotta">
                            {freshness.label}
                          </span>
                        ) : (
                          <span className="text-text-muted text-[11px]">Fresh</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {onUpdate && (
                          <button
                            type="button"
                            onClick={() => startEdit(originalIndex)}
                            aria-label={`Edit ${item.ingredient}`}
                            className="text-text-muted hover:text-terracotta px-2 py-0.5 text-xs rounded hover:bg-canvas underline"
                          >
                            Edit
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onRemove(originalIndex)}
                          aria-label={`Remove ${item.ingredient}`}
                          className="text-text-muted hover:text-terracotta px-2 py-0.5 font-mono text-xs rounded hover:bg-canvas"
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
