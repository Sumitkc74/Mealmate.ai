import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { useUpdateProfile } from '@/hooks/useProfile';
import { extractErrorMessage } from '@/lib/api';
import { SmartPantryPaste } from '@/components/pantry/SmartPantryPaste';
import { FridgePhotoUploader } from '@/components/pantry/FridgePhotoUploader';
import { RagRecipeSuggester } from '@/components/pantry/RagRecipeSuggester';
import { PantryInventorySection } from '@/components/pantry/PantryInventorySection';
import { DietaryPreferencesSection } from '@/components/pantry/DietaryPreferencesSection';
import { AllergiesSection } from '@/components/pantry/AllergiesSection';
import { CookingHistorySection } from '@/components/pantry/CookingHistorySection';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { UndoToast, useUndoToast } from '@/components/ui/UndoToast';
import { useRecipes } from '@/hooks/useRecipes';
import { mergeAllPantryDuplicates, mergePantryItem } from '@/lib/pantryItems';
import type { PantryItem } from '@/types';

export function PantryPage() {
  usePageMetadata({
    title: 'Pantry Inventory & Shelf Life | MealMate',
    description:
      'Track pantry ingredients, monitor shelf life presets, and identify expiring goods to reduce household food waste and improve meal planning efficiency.',
  });

  const user = useAuthStore((s) => s.user);
  const isAuthed = Boolean(user);
  const update = useUpdateProfile();
  const [error, setError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const undo = useUndoToast();

  // Guests use the local guest store (browser only); signed-in users use
  // their profile. Guest cooking history is local too and migrates on
  // sign-in.
  const guestPantry = useGuestStore((s) => s.pantry);
  const guestDietary = useGuestStore((s) => s.dietaryPreferences);
  const guestAllergies = useGuestStore((s) => s.allergies);
  const guestHistory = useGuestStore((s) => s.cookingHistory);
  const guestSetPantry = useGuestStore((s) => s.setPantry);
  const guestRemoveItem = useGuestStore((s) => s.removePantryItem);
  const guestClearPantry = useGuestStore((s) => s.clearPantry);
  const guestAddTag = useGuestStore((s) => s.addTag);
  const guestRemoveTag = useGuestStore((s) => s.removeTag);
  const guestToggleTag = useGuestStore((s) => s.toggleTag);

  const pantry = isAuthed ? (user?.pantry ?? []) : guestPantry;
  const recipeLibrary = useRecipes({ limit: 100 });
  const knownIngredientNames = (recipeLibrary.data?.items ?? []).flatMap((r) =>
    (r.ingredients ?? []).map((i) => i.name).filter(Boolean)
  );
  const dietaryPreferences = isAuthed ? (user?.dietaryPreferences ?? []) : guestDietary;
  const allergies = isAuthed ? (user?.allergies ?? []) : guestAllergies;
  const cookingHistory = isAuthed ? (user?.cookingHistory ?? []) : guestHistory;

  function flashSaved() {
    setSavedFlash(true);
    setTimeout(() => setSavedFlash(false), 1500);
  }

  async function handleAddPantryItem(item: PantryItem) {
    // Same name + unit merges quantities instead of duplicating the row.
    if (!user) {
      guestSetPantry(mergePantryItem(guestPantry, item).items);
      flashSaved();
      return;
    }
    setError(null);
    try {
      // Guard: a freshly signed-in user may carry no pantry field yet
      // (auth responses used to return only id/name/email/role), and the
      // spread must live inside the try so a failure shows an error instead
      // of failing silently with the typed value left in the form.
      const next = mergePantryItem(user.pantry ?? [], item).items;
      await update.mutateAsync({ pantry: next });
      flashSaved();
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not add pantry item'));
    }
  }

  async function handleAddManyPantryItems(newItems: PantryItem[]) {
    // One save for the whole batch; same name + unit merges quantities.
    let next = pantry;
    for (const item of newItems) next = mergePantryItem(next, item).items;
    if (!user) {
      guestSetPantry(next);
      flashSaved();
      return;
    }
    setError(null);
    try {
      await update.mutateAsync({ pantry: next });
      flashSaved();
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not add pantry items'));
    }
  }

  async function handleRemovePantryItem(idx: number) {
    const previous = pantry;
    const removed = previous[idx];
    const restore = () => {
      if (!user) guestSetPantry(previous);
      else void update.mutateAsync({ pantry: previous }).catch(() => setError('Could not undo. Please add the item again.'));
    };
    if (!user) {
      guestRemoveItem(idx);
      flashSaved();
      if (removed) undo.showUndo(`Removed ${removed.ingredient} from your pantry`, restore);
      return;
    }
    setError(null);
    try {
      const next = (user.pantry ?? []).filter((_, i) => i !== idx);
      await update.mutateAsync({ pantry: next });
      flashSaved();
      if (removed) undo.showUndo(`Removed ${removed.ingredient} from your pantry`, restore);
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not remove item'));
    }
  }

  async function handleUpdatePantryItem(idx: number, item: PantryItem) {
    const next = pantry.map((existing, i) => (i === idx ? item : existing));
    if (!user) {
      guestSetPantry(next);
      flashSaved();
      return;
    }
    setError(null);
    try {
      await update.mutateAsync({ pantry: next });
      flashSaved();
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not save your changes'));
      throw err;
    }
  }

  async function handleReplacePantry(next: PantryItem[]) {
    if (!user) {
      guestSetPantry(next);
      flashSaved();
      return;
    }
    setError(null);
    try {
      await update.mutateAsync({ pantry: next });
      flashSaved();
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not merge duplicates'));
      throw err;
    }
  }

  async function handleClearAllPantry() {
    const previous = pantry;
    const restore = () => {
      if (!user) guestSetPantry(previous);
      else void update.mutateAsync({ pantry: previous }).catch(() => setError('Could not undo. Please add the items again.'));
    };
    if (!user) {
      guestClearPantry();
      flashSaved();
      if (previous.length > 0) undo.showUndo('Cleared your pantry', restore);
      return;
    }
    setError(null);
    try {
      await update.mutateAsync({ pantry: [] });
      flashSaved();
      if (previous.length > 0) undo.showUndo('Cleared your pantry', restore);
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not clear pantry'));
    }
  }

  async function handleAddTag(field: 'dietaryPreferences' | 'allergies', value: string) {
    if (!user) {
      guestAddTag(field, value);
      flashSaved();
      return;
    }
    setError(null);
    const cleaned = value.trim().toLowerCase();
    if (!cleaned) return;
    const current = user[field] ?? [];
    if (current.some((v) => v.toLowerCase() === cleaned)) return;
    try {
      await update.mutateAsync({ [field]: [...current, cleaned] });
      flashSaved();
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not save preference'));
    }
  }

  async function handleRemoveTag(field: 'dietaryPreferences' | 'allergies', value: string) {
    if (!user) {
      guestRemoveTag(field, value);
      flashSaved();
      return;
    }
    setError(null);
    const cleaned = value.trim().toLowerCase();
    const current = user[field] ?? [];
    const next = current.filter((v) => v.toLowerCase() !== cleaned);
    try {
      await update.mutateAsync({ [field]: next });
      flashSaved();
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not remove preference'));
    }
  }

  async function handleToggleTag(field: 'dietaryPreferences' | 'allergies', value: string) {
    if (!user) {
      guestToggleTag(field, value);
      flashSaved();
      return;
    }
    setError(null);
    const cleaned = value.trim().toLowerCase();
    if (!cleaned) return;
    const current = user[field] ?? [];
    const isPresent = current.some((v) => v.toLowerCase() === cleaned);
    const next = isPresent
      ? current.filter((v) => v.toLowerCase() !== cleaned)
      : [...current, cleaned];

    try {
      await update.mutateAsync({ [field]: next });
      flashSaved();
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not save preference'));
    }
  }

  return (
    <div className="space-y-6 pb-10">

      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-5">
        <div>
          <h1 className="mt-2 font-serif text-3xl font-semibold text-ink">
            Pantry &amp; preferences
          </h1>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-soft">
            Add what you already have. MealMate uses it to suggest recipes and mark those items as “In pantry” on your grocery list.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {savedFlash && (
            <span className="inline-flex min-h-[40px] items-center rounded-full border border-line bg-card px-3 text-xs font-medium text-ink-soft">
              {isAuthed ? 'Saved to profile' : 'Saved in this browser'}
            </span>
          )}
          <Link
            to="/recipes"
            className="inline-flex min-h-[44px] items-center rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-canvas transition-colors hover:bg-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
          >
            {pantry.length > 0 ? 'Find recipes' : 'Browse recipes'}
          </Link>
        </div>
      </header>

      {!isAuthed && (
        <div className="rounded-xl border border-line bg-card px-4 py-3.5 text-sm text-ink-soft">
          You&apos;re trying MealMate as a guest — items you add here are saved
          in this browser only, and move to your account when you{' '}
          <Link to="/login" className="font-medium text-brand-700 hover:underline">
            sign in
          </Link>
          .
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-brand-300 bg-brand-50 px-4 py-3 text-sm text-brand-900"
        >
          {error}
        </div>
      )}

      <PantryInventorySection
        items={pantry}
        onAdd={handleAddPantryItem}
        onAddMany={handleAddManyPantryItems}
        recipes={recipeLibrary.data?.items ?? []}
        onRemove={handleRemovePantryItem}
        onUpdate={handleUpdatePantryItem}
        onClearAll={handleClearAllPantry}
        onReplace={handleReplacePantry}
        isUpdating={update.isPending}
        knownNames={knownIngredientNames}
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <DietaryPreferencesSection
          preferences={dietaryPreferences}
          onToggle={(val) => handleToggleTag('dietaryPreferences', val)}
          onAdd={(val) => handleAddTag('dietaryPreferences', val)}
          onRemove={(val) => handleRemoveTag('dietaryPreferences', val)}
          isUpdating={update.isPending}
        />

        <AllergiesSection
          allergies={allergies}
          onToggle={(val) => handleToggleTag('allergies', val)}
          onAdd={(val) => handleAddTag('allergies', val)}
          onRemove={(val) => handleRemoveTag('allergies', val)}
          isUpdating={update.isPending}
        />
      </div>

      <section aria-labelledby="pantry-shortcuts-heading" className="space-y-4">
        <div>
          <h2
            id="pantry-shortcuts-heading"
            className="font-serif text-xl font-semibold text-ink"
          >
            Optional shortcuts
          </h2>
          <p className="mt-1 text-sm text-ink-soft">
            Add several items at once, or get recipe ideas from what you have.
          </p>
        </div>

        {isAuthed ? (
          <>
            <div className="grid gap-5 lg:grid-cols-2">
              <SmartPantryPaste
                existing={pantry}
                onAdd={async (next) => {
                  await update.mutateAsync({ pantry: mergeAllPantryDuplicates(next).items });
                  flashSaved();
                }}
              />
              <FridgePhotoUploader
                existing={pantry}
                onAdd={async (next) => {
                  await update.mutateAsync({ pantry: mergeAllPantryDuplicates(next).items });
                  flashSaved();
                }}
              />
            </div>
            <RagRecipeSuggester
              pantry={pantry}
              dietaryPreferences={dietaryPreferences}
              allergies={allergies}
            />
          </>
        ) : (
          <div className="rounded-xl border border-line bg-card px-4 py-3.5 text-sm text-ink-soft">
            Adding items from a list or photo needs an account, and so do AI recipe suggestions —{' '}
            <Link to="/login" className="font-medium text-brand-700 hover:underline">
              sign in
            </Link>{' '}
            to use them. Everything above works as a guest.
          </div>
        )}
      </section>

      <CookingHistorySection history={cookingHistory} />
      <UndoToast toast={undo.toast} onDismiss={undo.dismiss} />
    </div>
  );
}
