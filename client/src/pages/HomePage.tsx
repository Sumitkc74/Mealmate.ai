import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { useUpdateProfile } from '@/hooks/useProfile';
import { categorizeIngredient } from '@/lib/guestPlan';
import { extractErrorMessage } from '@/lib/api';
import { SuggestedRecipes } from '@/components/recipes/SuggestedRecipes';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { useRecipes } from '@/hooks/useRecipes';
import { resolveImageUrl } from '@/lib/api';
import { wikimediaSrcSet, wikimediaThumbUrl } from '@/lib/imageSrcset';
import { buttonClasses } from '@/components/ui/Button';
import { WorkflowSteps } from '@/components/ui/WorkflowSteps';

interface InteractiveRecipe {
  id: string;
  title: string;
  prepTime: string;
  required: string[];
}

const DEMO_RECIPES: InteractiveRecipe[] = [
  {
    id: 'pasta',
    title: 'Garlic Butter Spaghetti',
    prepTime: '15 min',
    required: ['Spaghetti', 'Garlic', 'Butter', 'Olive Oil', 'Parmesan'],
  },
  {
    id: 'shakshuka',
    title: 'Skillet Shakshuka',
    prepTime: '25 min',
    required: ['Eggs', 'Canned Tomatoes', 'Garlic', 'Olive Oil'],
  },
  {
    id: 'frittata',
    title: 'Spinach & Herb Frittata',
    prepTime: '20 min',
    required: ['Eggs', 'Spinach', 'Parmesan', 'Olive Oil'],
  },
  {
    id: 'stew',
    title: 'Tuscan Tomato Bean Stew',
    prepTime: '20 min',
    required: ['Black Beans', 'Canned Tomatoes', 'Garlic', 'Spinach'],
  },
];

const AVAILABLE_STAPLES = [
  'Eggs',
  'Garlic',
  'Spaghetti',
  'Canned Tomatoes',
  'Olive Oil',
  'Spinach',
  'Parmesan',
  'Butter',
  'Black Beans',
];

export function HomePage() {
  usePageMetadata({
    title: 'MealMate | Plan meals from your pantry',
    description:
      'Add what you have, choose recipes, build your week, and shop only for what is missing with MealMate.',
  });

  const user = useAuthStore((s) => s.user);
  const isAuthed = Boolean(user);
  const navigate = useNavigate();
  const updateProfile = useUpdateProfile();
  const guestPantry = useGuestStore((s) => s.pantry);
  const guestAddItem = useGuestStore((s) => s.addPantryItem);
  // Hero collage uses real recipe photos from the library — no new assets.
  const heroRecipes = useRecipes({ limit: 8 });
  const collageLoading = heroRecipes.isLoading;
  const collage = (heroRecipes.data?.items ?? [])
    .filter((r) => r.imageUrl)
    .slice(0, 3);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [confirmingHandoff, setConfirmingHandoff] = useState(false);
  const handoffButtonRef = useRef<HTMLButtonElement>(null);
  const handoffHeadingRef = useRef<HTMLHeadingElement>(null);
  // Start from the real pantry, not a preset: an empty pantry shows
  // nothing selected instead of pretending ingredients are there.
  const [selectedIngredients, setSelectedIngredients] = useState<string[]>(() => {
    const pantry = isAuthed ? (user?.pantry ?? []) : guestPantry;
    const names = new Set(pantry.map((i) => i.ingredient.trim().toLowerCase()));
    return AVAILABLE_STAPLES.filter((s) => names.has(s.toLowerCase()));
  });

  const existingNames = new Set(
    (isAuthed ? (user?.pantry ?? []) : guestPantry).map((i) =>
      i.ingredient.trim().toLowerCase()
    )
  );
  const handoffAdditions = selectedIngredients.filter(
    (name) => !existingNames.has(name.toLowerCase())
  );
  const handoffAlreadyThere = selectedIngredients.filter((name) =>
    existingNames.has(name.toLowerCase())
  );

  useEffect(() => {
    if (confirmingHandoff) {
      handoffHeadingRef.current?.focus();
    }
  }, [confirmingHandoff]);

  function openHandoffConfirmation() {
    setConfirmingHandoff(true);
    // If the confirmation is already open, the effect above will not run
    // again, so move focus back to its heading explicitly.
    handoffHeadingRef.current?.focus();
  }

  function cancelHandoffConfirmation() {
    setConfirmingHandoff(false);
    handoffButtonRef.current?.focus();
  }

  // Carry the preview selections into the real pantry (guest local
  // store, or the signed-in account), skipping anything already there.
  async function carryToPantry() {
    const existing = new Set(
      (isAuthed ? (user?.pantry ?? []) : guestPantry).map((i) =>
        i.ingredient.trim().toLowerCase()
      )
    );
    const additions = selectedIngredients
      .filter((name) => !existing.has(name.toLowerCase()))
      .map((name) => ({
        ingredient: name,
        category: categorizeIngredient(name),
        addedAt: new Date().toISOString(),
      }));
    setHandoffError(null);
    if (!isAuthed) {
      additions.forEach((item) => guestAddItem(item));
      navigate('/pantry');
      return;
    }
    try {
      if (additions.length > 0) {
        await updateProfile.mutateAsync({
          pantry: [...(user?.pantry ?? []), ...additions],
        });
      }
      navigate('/pantry');
    } catch (err) {
      setHandoffError(
        extractErrorMessage(err, 'Could not add these to your pantry')
      );
    }
  }

  function toggleStaple(item: string) {
    setConfirmingHandoff(false);
    setSelectedIngredients((prev) =>
      prev.includes(item) ? prev.filter((i) => i !== item) : [...prev, item]
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 sm:space-y-8">
      <header className="pt-1 md:pt-4">
        <div className={collage.length > 0 || collageLoading ? 'grid items-center gap-5 lg:grid-cols-2 lg:gap-8' : undefined}>
        <div>
        <p className="mm-eyebrow">Meal planning without the guesswork</p>
        <h1 className="mt-2 max-w-3xl font-serif text-4xl leading-tight tracking-tight text-ink md:text-5xl">
          From what&apos;s in your kitchen to a week of meals.
        </h1>
        <p className="mt-3 max-w-2xl text-base leading-relaxed text-ink-soft md:text-lg">
          Add your pantry, choose recipes, plan the week, and shop only for
          what&apos;s missing.
        </p>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Link
            to={isAuthed ? '/planner' : '/pantry'}
            className={buttonClasses('primary', 'lg', 'font-semibold')}
          >
            {isAuthed ? 'Plan my week' : 'Start with my pantry'}
          </Link>
          <Link
            to="/recipes"
            className={buttonClasses('secondary', 'lg', 'font-semibold')}
          >
            Browse recipes
          </Link>
        </div>
        {!isAuthed && (
          <p className="mt-3 text-sm text-ink-mute">
            No account needed. Sign in only for AI and syncing.
          </p>
        )}
        <nav aria-label="AI features" className="mt-4 grid grid-cols-3 gap-2 text-sm">
          {[
            { to: '/planner', label: 'AI fill my week' },
            { to: '/recipes', label: 'AI recipe ideas' },
            { to: '/pantry', label: 'AI fridge photo' },
          ].map((item) => (
            <Link
              key={item.label}
              to={item.to}
              className="flex min-h-[44px] items-center justify-center rounded-full border border-brand-200 bg-card px-2 text-center text-[13px] font-medium leading-tight text-brand-800 transition-colors hover:bg-brand-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <WorkflowSteps className="mt-1" />
        </div>

        {collageLoading && collage.length === 0 && (
          // Reserve the collage's exact box while recipes load: the
          // photos arriving used to push the demo section down
          // (home CLS 0.088). Same aspect/gap classes as the real
          // collage, so nothing moves when it swaps in.
          <div
            aria-hidden="true"
            className="grid aspect-[4/3] grid-cols-3 grid-rows-2 gap-2.5 sm:aspect-[16/10] sm:gap-3"
          >
            <div className="col-span-2 row-span-2 animate-pulse rounded-2xl border border-line bg-card" />
            <div className="animate-pulse rounded-2xl border border-line bg-card" />
            <div className="animate-pulse rounded-2xl border border-line bg-card" />
          </div>
        )}
        {collage.length > 0 && (
          <div
            aria-label="Recipes from the MealMate library"
            className="grid aspect-[4/3] grid-cols-3 grid-rows-2 gap-2.5 sm:aspect-[16/10] sm:gap-3"
          >
            {collage.map((recipe, i) => {
              // One featured photo beside two stacked ones: the hero
              // stays compact on a phone instead of a tall stack of
              // tiles pushing the interactive demo far down.
              const featured = i === 0;
              const span =
                collage.length === 1
                  ? 'col-span-3 row-span-2'
                  : featured
                    ? 'col-span-2 row-span-2'
                    : collage.length === 2
                      ? 'row-span-2'
                      : '';
              return (
              <Link
                key={recipe.id}
                to={`/recipes/${recipe.id}`}
                className={`group relative overflow-hidden rounded-2xl border border-line bg-card shadow-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ${span}`}
              >
                <img
                  src={wikimediaThumbUrl(recipe.imageUrl, featured ? 960 : 500) ?? resolveImageUrl(recipe.imageUrl)}
                  srcSet={wikimediaSrcSet(recipe.imageUrl, [250, 330, 500, 960])}
                  sizes={featured ? '(min-width: 1024px) 320px, 66vw' : '(min-width: 1024px) 160px, 33vw'}
                  alt=""
                  loading={featured ? 'eager' : 'lazy'}
                  fetchPriority={featured ? 'high' : 'auto'}
                  decoding="async"
                  className="absolute inset-0 h-full w-full object-cover transition-transform group-hover:scale-[1.02]"
                />
                <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-ink/70 via-ink/40 to-transparent px-3 pb-2 pt-6 text-left text-xs font-medium text-canvas">
                  {recipe.title}
                </span>
              </Link>
              );
            })}
          </div>
        )}
        </div>
      </header>

      <section
        aria-label="Interactive pantry matching demo"
        className="rounded-2xl border border-line bg-card p-4 shadow-soft sm:p-6"
      >
        <div className="flex flex-col gap-2 border-b border-line pb-4 md:flex-row md:items-end md:justify-between">
          <div>
            <span className="text-xs font-medium uppercase tracking-wider text-brand-700">
              Sample — try it
            </span>
            <h2 className="mt-1 font-serif text-2xl font-semibold text-ink">
              See what you can cook already
            </h2>
          </div>
          <p className="max-w-sm text-sm text-ink-soft">
            Tap what you have. See what you can cook and what is missing.
          </p>
        </div>

        <div className="mt-5">
          <p className="mb-2 text-sm font-medium text-ink-soft">
            What&apos;s in your kitchen?
          </p>
          <div className="flex flex-wrap gap-2">
            {AVAILABLE_STAPLES.map((staple) => {
              const active = selectedIngredients.includes(staple);
              return (
                <button
                  key={staple}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleStaple(staple)}
                  className={`min-h-[44px] rounded-full border px-3.5 py-2 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card ${
                    active
                      ? 'border-brand-600 bg-brand-600 text-white'
                      : 'border-line bg-canvas text-ink-soft hover:border-brand-300 hover:text-ink'
                  }`}
                >
                  {active ? `✓ ${staple}` : staple}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          {DEMO_RECIPES.map((recipe) => {
            const matches = recipe.required.filter((i) =>
              selectedIngredients.includes(i)
            );
            const missing = recipe.required.filter(
              (i) => !selectedIngredients.includes(i)
            );
            const pct = Math.round((matches.length / recipe.required.length) * 100);
            const isFullMatch = missing.length === 0;

            return (
              <article
                key={recipe.id}
                className="flex flex-col justify-between rounded-xl border border-line bg-canvas p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="font-serif text-base font-semibold text-ink">
                      {recipe.title}
                    </h3>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-semibold ${
                        isFullMatch
                          ? 'border-sage-500/40 bg-sage-50 text-sage-700'
                          : 'border-line bg-card text-ink-soft'
                      }`}
                    >
                      {pct}% ready
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-ink-mute">{recipe.prepTime}</p>

                  <div className="mt-3 space-y-1.5 text-sm">
                    <p>
                      <span className="text-ink-mute">You have: </span>
                      <span className="font-medium text-ink">
                        {matches.length > 0 ? matches.join(', ') : 'None yet'}
                      </span>
                    </p>
                    {missing.length > 0 && (
                      <p>
                        <span className="text-brand-700">Still need: </span>
                        <span className="text-ink-soft">{missing.join(', ')}</span>
                      </p>
                    )}
                  </div>
                </div>

                <p className="mt-4 border-t border-line pt-3 text-xs font-medium text-ink-soft">
                  {missing.length === 0
                    ? 'Ready to cook now'
                    : `${missing.length} ingredient${missing.length === 1 ? '' : 's'} to buy`}
                </p>
              </article>
            );
          })}
        </div>
        <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <button
            ref={handoffButtonRef}
            type="button"
            disabled={selectedIngredients.length === 0 || updateProfile.isPending}
            onClick={openHandoffConfirmation}
            className="inline-flex min-h-[48px] items-center rounded-full bg-ink px-6 py-3 text-sm font-semibold text-canvas shadow-soft transition-colors hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
          >
            Use these ingredients in my pantry
          </button>
          <p className="text-sm text-ink-mute">
            {selectedIngredients.length === 0
              ? 'Select at least one ingredient first.'
              : `${selectedIngredients.length} selected. Items already in your pantry will not be added again.`}
          </p>
          {handoffError && (
            <p role="alert" className="text-sm font-medium text-brand-800">
              {handoffError}
            </p>
          )}
        </div>
        {confirmingHandoff && (
          <div
            role="alertdialog"
            aria-labeledby="pantry-handoff-heading"
            className="mt-4 rounded-xl border border-line bg-canvas p-4"
          >
            <h3
              id="pantry-handoff-heading"
              ref={handoffHeadingRef}
              tabIndex={-1}
              className="rounded font-semibold text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
            >
              {handoffAdditions.length > 0
                ? 'Add these to your pantry?'
                : 'Nothing new to add'}
            </h3>
            {handoffAdditions.length > 0 ? (
              <>
                <p className="mt-1 text-sm text-ink-soft">
                  Exactly these {handoffAdditions.length} ingredient
                  {handoffAdditions.length === 1 ? '' : 's'} will be added:
                </p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink">
                  {handoffAdditions.map((name) => (
                    <li key={name}>{name}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="mt-1 text-sm text-ink-soft">
                Everything selected is already in your pantry.
              </p>
            )}
            {handoffAlreadyThere.length > 0 && handoffAdditions.length > 0 && (
              <p className="mt-2 text-sm text-ink-mute">
                Already in your pantry (not added again):{' '}
                {handoffAlreadyThere.join(', ')}
              </p>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={updateProfile.isPending}
                onClick={() => void carryToPantry()}
                className="inline-flex min-h-[44px] items-center rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-canvas transition-colors hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                {handoffAdditions.length > 0
                  ? `Add ${handoffAdditions.length} to my pantry`
                  : 'Go to my pantry'}
              </button>
              <button
                type="button"
                onClick={cancelHandoffConfirmation}
                className="inline-flex min-h-[44px] items-center rounded-full border border-line-strong bg-card px-5 py-2.5 text-sm font-semibold text-ink transition-colors hover:bg-canvas-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>

      <section aria-labeledby="ai-features-heading" className="border-t border-line pt-6">
        <span className="text-xs font-medium uppercase tracking-wider text-brand-700">
          With AI
        </span>
        <h2 id="ai-features-heading" className="mt-1 font-serif text-2xl font-semibold text-ink">
          Let AI help with planning
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-ink-soft">
          AI features need a free account. Everything else works as a guest.
        </p>
        <div className="mt-5 grid gap-3 md:grid-cols-3">
          <Link to="/planner" className="rounded-2xl border border-line bg-card p-5 transition-colors hover:bg-canvas-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas">
            <p className="text-sm font-semibold text-brand-700">AI week planner</p>
            <h3 className="mt-2 font-serif text-lg font-semibold text-ink">Fill my week for me</h3>
            <p className="mt-2 text-sm leading-relaxed text-ink-soft">
              Pick the days and meals, and AI drafts a week around your pantry, diet, and allergies.
            </p>
          </Link>
          <Link to="/recipes" className="rounded-2xl border border-line bg-card p-5 transition-colors hover:bg-canvas-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas">
            <p className="text-sm font-semibold text-brand-700">AI recipe ideas</p>
            <h3 className="mt-2 font-serif text-lg font-semibold text-ink">Cook from what you have</h3>
            <p className="mt-2 text-sm leading-relaxed text-ink-soft">
              Get recipe ideas matched to your pantry, or generate a new recipe from a few words.
            </p>
          </Link>
          <Link to="/pantry" className="rounded-2xl border border-line bg-card p-5 transition-colors hover:bg-canvas-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas">
            <p className="text-sm font-semibold text-brand-700">Smart pantry import</p>
            <h3 className="mt-2 font-serif text-lg font-semibold text-ink">Paste a list or snap your fridge</h3>
            <p className="mt-2 text-sm leading-relaxed text-ink-soft">
              AI reads a pasted list or fridge photo and turns it into pantry items for you.
            </p>
          </Link>
        </div>
      </section>

      <section className="border-t border-line pt-6">
        <SuggestedRecipes />
      </section>

      <section className="border-t border-line pt-6">
        <span className="text-xs font-medium uppercase tracking-wider text-brand-700">
          Why it helps
        </span>
        <h2 className="mt-1 font-serif text-2xl font-semibold text-ink">
          Less deciding. Less waste. A shorter shopping list.
        </h2>

        <div className="mt-6 grid gap-4 md:grid-cols-3">
          <div className="rounded-2xl border border-line bg-card p-5">
            <p className="text-sm font-semibold text-brand-700">1. Use what you have</p>
            <h3 className="mt-2 font-serif text-lg font-semibold text-ink">
              Start from your pantry
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-ink-soft">
              Recipes are matched against ingredients already at home, with
              your diet and allergies taken into account.
            </p>
          </div>
          <div className="rounded-2xl border border-line bg-card p-5">
            <p className="text-sm font-semibold text-brand-700">2. Plan once</p>
            <h3 className="mt-2 font-serif text-lg font-semibold text-ink">
              See the whole week
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-ink-soft">
              Fill breakfast, lunch, dinner, and snacks in one place, or let MealMate
              plan the week for you.
            </p>
          </div>
          <div className="rounded-2xl border border-line bg-card p-5">
            <p className="text-sm font-semibold text-brand-700">3. Shop once</p>
            <h3 className="mt-2 font-serif text-lg font-semibold text-ink">
              Buy only the gaps
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-ink-soft">
              Ingredients are combined across meals. What you already
              have stays labeled “In pantry”, so you only buy the gaps.
            </p>
          </div>
        </div>
      </section>

      <section className="border-t border-line pb-2 pt-8">
        <div className="rounded-2xl border border-line bg-canvas-soft p-6 text-center">
          <p className="mx-auto max-w-2xl font-serif text-lg italic text-ink">
            Built as an applied research project on practical, transparent
            household meal planning.
          </p>
          <p className="mt-3 text-xs font-medium uppercase tracking-wider text-ink-mute">
            CS628 Software Architecture · City University of Seattle
          </p>
        </div>
      </section>
    </div>
  );
}
