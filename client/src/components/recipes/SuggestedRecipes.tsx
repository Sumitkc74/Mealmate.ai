import { lazy, Suspense, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { useRecommendations } from '@/hooks/useRecommendations';
import { useGuestStore } from '@/stores/guestStore';
import type { RecommendStrategy } from '@/hooks/useAiPlanner';
import { extractErrorMessage } from '@/lib/api';
import { freshPantryNames } from '@/lib/pantryItems';
import { findAllergyConflict } from '@/lib/allergens';
import { findDietaryConflict } from '@/lib/dietary';
import { recipeTotalMinutes } from '@/lib/recipeFilters';
const AddRecipeModal = lazy(() =>
  import('./AddRecipeModal').then((m) => ({ default: m.AddRecipeModal }))
);

const STRATEGIES: { value: RecommendStrategy; label: string; hint: string }[] = [
  { value: 'hybrid', label: 'Best match', hint: 'Recommended' },
  { value: 'tfidf', label: 'Ingredient match', hint: 'Closest ingredients' },
  { value: 'lsa', label: 'Similar dishes', hint: 'Similar style and flavors' },
  { value: 'collab', label: 'Often paired', hint: 'Recipes that go together' },
];

const QUICK_INSPIRATION = ['Garlic', 'Tomato', 'Pasta', 'Eggs', 'Chicken', 'Rice', 'Cheese', 'Onion'];

const AI_DISH_SUGGESTIONS = [
  'Garlic Butter Tuscan Salmon',
  '15-Min Thai Basil Chicken',
  'Creamy Lemon Ricotta Pasta',
  'Crispy Sesame Peanut Noodles',
  'Moroccan Chickpea Sweet Potato Tagine',
  'Spicy Chipotle Black Bean Bowls',
];

// Compact by default: 3 cards fit in one row, so the recipe list below stays
// visible without scrolling past the panel. "Show all" reveals the rest.
const COMPACT_COUNT = 3;

interface Props {
  onGenerateNew?: () => void;
  className?: string;
}

/**
 * Relevance ("Match") and pantry availability ("In pantry") are
 * different questions, so they get separate labelled badges instead
 * of one blended percent. Either is hidden when not computed.
 */
export function ScoreBadges({
  relevance,
  availability,
}: {
  relevance?: number | null;
  availability?: number | null;
}) {
  if (relevance == null && availability == null) return null;
  return (
    <span className="flex shrink-0 flex-col items-end gap-1.5">
      {relevance != null && (
        <span
          className="rounded border border-line bg-canvas px-2 py-0.5 text-[11px] font-semibold text-text"
          title="How well this matches your pantry and preferences"
        >
          Match {Math.round(Math.min(Math.max(relevance, 0), 1) * 100)}%
        </span>
      )}
      {availability != null && (
        <span
          className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-900 border border-emerald-200"
          title="Share of its ingredients already in your pantry — same calculation as the recipe card"
        >
          In pantry {Math.round(Math.min(Math.max(availability, 0), 1) * 100)}%
        </span>
      )}
    </span>
  );
}

/**
 * "Suggested for you" panel — displays suggestions from recipes present in the
 * system first. If the user is not happy with existing recipes, they get to
 * decide whether they want an AI-generated option not yet in the system.
 */
export function SuggestedRecipes({ onGenerateNew, className = '' }: Props = {}) {
  const user = useAuthStore((s) => s.user);
  const isAuthed = Boolean(user);
  const navigate = useNavigate();
  const location = useLocation();
  const [strategy, setStrategy] = useState<RecommendStrategy>('hybrid');
  const [viewMode, setViewMode] = useState<'existing' | 'ai_option'>('existing');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalPrompt, setModalPrompt] = useState('');
  const [customPrompt, setCustomPrompt] = useState('');
  const [showAll, setShowAll] = useState(false);

  const guestPantry = useGuestStore((s) => s.pantry);
  const guestAllergies = useGuestStore((s) => s.allergies);
  // Guests keep their pantry locally, so send it explicitly; a signed-in
  // user's pantry is read server-side.
  const guestIngredients = isAuthed ? undefined : freshPantryNames(guestPantry);
  const guestPantryItems = isAuthed
    ? undefined
    : guestPantry.map((p) => ({
        ingredient: p.ingredient,
        quantity: p.quantity,
        unit: p.unit,
        expiresAt: p.expiresAt,
      }));
  // Saved exclusions apply to suggestions too, not just search: send
  // allergies AND dietary preferences (guest local values, or the
  // signed-in profile's) so the server screens before ranking.
  const guestDietary = useGuestStore((s) => s.dietaryPreferences);
  const savedAllergies = isAuthed ? (user?.allergies ?? []) : guestAllergies;
  const savedDietary = isAuthed ? (user?.dietaryPreferences ?? []) : guestDietary;
  const hasExclusions = savedAllergies.length > 0 || savedDietary.length > 0;
  // Defence in depth: also drop anything that slips through, checking
  // the title plus every ingredient the response names.
  const clashesWithExclusions = (names: string[]) =>
    Boolean(
      findAllergyConflict(names, savedAllergies) ||
        findDietaryConflict(names, savedDietary)
    );
  // Empty pantry (guest local pantry counts): no starter cards — the panel
  // just points at AI ideas instead.
  const pantryEmpty = isAuthed ? !(user?.pantry?.length) : guestPantry.length === 0;

  // Mode 1: Suggest items present in database comparing user pantry and recipe ingredients list
  const {
    data: dbData,
    isLoading: isLoadingDb,
    isError: isErrorDb,
    error: dbError,
  } = useRecommendations(
    { top_k: 6, scope: 'database', ingredients: guestIngredients, pantry: guestPantryItems, allergies: savedAllergies, dietary_preferences: savedDietary },
    !pantryEmpty
  );

  // Mode 2: For AI generated recipes, use the recommendation implemented previously (ML recommender)
  const {
    data: aiData,
    isLoading: isLoadingAi,
    isError: isErrorAi,
    error: aiError,
  } = useRecommendations(
    { top_k: 6, strategy, scope: 'ai', ingredients: guestIngredients, allergies: savedAllergies, dietary_preferences: savedDietary },
    viewMode === 'ai_option' && isAuthed
  );

  const isExisting = viewMode === 'existing';
  const data = isExisting ? dbData : aiData;
  const isLoading = isExisting ? isLoadingDb : isLoadingAi;
  const isError = isExisting ? isErrorDb : isErrorAi;
  const error = isExisting ? dbError : aiError;
  // "From your pantry" excludes 0%-availability recipes (server does
  // this too; guard here so a stale/other response cannot show them).
  // Null availability (not computed) is not 0% and stays.
  const allResults = (data?.results ?? []).filter(
    (r) =>
      !clashesWithExclusions([
        r.title,
        ...(r.matched_ingredients ?? []),
        ...(r.missing_ingredients ?? []),
      ]) &&
      (!isExisting ||
        pantryEmpty ||
        (r.availability_score ?? r.coverage) == null ||
        (r.availability_score ?? r.coverage)! > 0)
  );
  // The fixed idea chips are suggestions too: hide any that clash
  // (e.g. peanut noodles for a peanut allergy, salmon when vegan).
  const quickInspiration = QUICK_INSPIRATION.filter(
    (ing) => !clashesWithExclusions([ing])
  ).slice(0, 5);
  const aiDishSuggestions = AI_DISH_SUGGESTIONS.filter(
    (dish) => !clashesWithExclusions([dish])
  );
  const visibleResults = showAll ? allResults : allResults.slice(0, COMPACT_COUNT);
  const switchMode = (mode: 'existing' | 'ai_option') => {
    setViewMode(mode);
    setShowAll(false);
  };

  const handleLookIntoAiIdeas = () => {
    // AI ideas need an account, same gating as generating with AI.
    if (!isAuthed) {
      navigate('/login', {
        state: { from: location.pathname, message: 'Sign in to see AI ideas.' },
      });
      return;
    }
    switchMode('ai_option');
  };

  const handleOpenAiGenerator = (initialPrompt = '') => {
    // Generating (and saving) a new recipe needs an account.
    if (!isAuthed) {
      navigate('/login', {
        state: { from: location.pathname, message: 'Sign in to generate recipes with AI.' },
      });
      return;
    }
    if (onGenerateNew && !initialPrompt) {
      onGenerateNew();
      return;
    }
    setModalPrompt(initialPrompt);
    setIsModalOpen(true);
  };

  const handleFormGenerate = (e: React.FormEvent) => {
    e.preventDefault();
    if (customPrompt.trim()) {
      handleOpenAiGenerator(customPrompt.trim());
    } else {
      handleOpenAiGenerator();
    }
  };

  return (
    <section
      aria-label="Suggested for you"
      className={`rounded-lg border border-line bg-card p-4 sm:p-5 ${className}`}
    >
      {/* ─── Header & Strategy & View Toggle ─── */}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-line pb-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h2 className="text-lg font-serif font-bold text-text flex items-center gap-1.5">
            <span>Suggested for you</span>
          </h2>
          {!isAuthed && (
            <span className="text-xs text-text-muted">
              AI ideas need an account — sign in to use them.
            </span>
          )}
          {hasExclusions && (
            <span className="text-xs text-text-muted">
              Suggestions hide recipes that clash with your saved
              allergies or dietary rules.
            </span>
          )}
          {!(pantryEmpty && isExisting) && (
            <span
              className="rounded border border-line bg-canvas px-2.5 py-0.5 text-[10px] font-mono uppercase tracking-wider text-text-muted"
              title="Current view"
            >
              {isExisting ? 'From your pantry' : 'New ideas'}
            </span>
          )}
        </div>

        {/* Action controls: Mode switcher and Strategy selector */}
        {!(pantryEmpty && isExisting) && (
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Mode Switcher: Present in database vs AI generated */}
          <div className="inline-flex rounded border border-line bg-canvas p-0.5">
            <button
              type="button"
              aria-pressed={isExisting}
              onClick={() => switchMode('existing')}
              className={`min-h-[44px] rounded px-3 py-1 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
                isExisting
                  ? 'bg-ink text-canvas font-semibold'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              From your pantry
            </button>
            <button
              type="button"
              aria-pressed={!isExisting}
              onClick={handleLookIntoAiIdeas}
              className={`min-h-[44px] rounded px-3 py-1 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
                !isExisting
                  ? 'bg-ink text-canvas font-semibold'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              New AI ideas
            </button>
          </div>

          {!isExisting && (
            <div className="flex items-center gap-1.5">
              <label htmlFor="recommender-strategy-select" className="text-xs text-brand-700">
                Matching style
              </label>
              <select
                id="recommender-strategy-select"
                value={strategy}
                onChange={(e) => setStrategy(e.target.value as RecommendStrategy)}
                className="h-11 rounded-md border border-brand-200 bg-card px-3 text-base font-medium sm:text-sm text-brand-800 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-200"
                aria-label="Matching style"
              >
                {STRATEGIES.map((s) => (
                  <option key={s.value} value={s.value} title={s.hint}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        )}
      </div>

      {/* ─── Empty pantry: no starter cards, just point at AI ideas ─── */}
      {isExisting && pantryEmpty && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <p className="text-sm text-text">
            Your pantry is empty. Would you like to see AI ideas?
          </p>
          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              to="/pantry"
              className="inline-flex min-h-[44px] items-center rounded bg-ink px-4 py-2 text-xs font-semibold text-canvas transition hover:bg-terracotta"
            >
              Add pantry items
            </Link>
            <Link
              to="/recipes"
              className="inline-flex min-h-[44px] items-center rounded border border-line bg-card px-4 py-2 text-xs font-semibold text-text transition hover:bg-canvas"
            >
              Browse recipes
            </Link>
            <button
              type="button"
              onClick={handleLookIntoAiIdeas}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded border border-line bg-card px-4 py-2 text-xs font-semibold text-text transition hover:bg-canvas"
            >
              <span>See AI ideas</span>
            </button>
          </div>
        </div>
      )}

      {/* ─── Mode 1: Present on Database (Pantry vs Recipe Ingredients Comparison) ─── */}
      {isExisting && !pantryEmpty && (
        <div className="space-y-4">
          {isLoading && (
            <div aria-busy="true" className="flex min-h-[180px] items-center gap-2 p-6 text-sm text-brand-700">
              <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" />
              <span>Finding recipes that match your pantry…</span>
            </div>
          )}

          {isError && (
            <div className="rounded-xl border border-brand-200 bg-card p-4">
              <p className="text-xs text-brand-800">
                {extractErrorMessage(error, '').toLowerCase().includes('pantry')
                  ? 'Add ingredients to your pantry to get personalized recipe suggestions.'
                  : 'Suggestions are temporarily unavailable.'}
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                <Link
                  to="/pantry"
                  className="inline-flex min-h-[44px] items-center rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  Update pantry
                </Link>
                <div className="flex flex-wrap items-center gap-2 text-xs text-brand-700">
                  <span className="text-ink-mute">Popular items:</span>
                  {quickInspiration.map((ing) => (
                    <Link
                      key={ing}
                      to={`/recipes?q=${encodeURIComponent(ing)}`}
                      className="inline-flex min-h-[44px] items-center rounded-full bg-card px-3 py-0.5 text-[11px] text-brand-800 shadow-xs ring-1 ring-brand-200 hover:bg-brand-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                    >
                      {ing}
                    </Link>
                  ))}
                </div>
              </div>
            </div>
          )}

          {!isLoading && !isError && allResults.length === 0 && (
            <div className="rounded-xl border border-dashed border-brand-200 bg-card p-6 text-center text-xs text-ink-soft">
              <p className="font-medium text-brand-900">No recipes match your pantry yet.</p>
              <p className="mt-1 text-ink-mute">
                {hasExclusions
                  ? 'Recipes that clash with your saved allergies or dietary rules are hidden. Add more pantry items, or explore new AI ideas.'
                  : 'Add more pantry items, or explore new AI ideas.'}
              </p>
            </div>
          )}

          {/* Database Recipe Cards — compact: title, score, one meta line, one pantry line */}
          {allResults.length > 0 && (
            <div>
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {visibleResults.map((r) => {
                  const totalTime = recipeTotalMinutes(r);
                  const linkTarget = r._id ? `/recipes/${r._id}` : `/recipes?q=${encodeURIComponent(r.title)}`;
                  const matched = r.matched_ingredients ?? [];
                  const missing = r.missing_ingredients ?? [];

                  return (
                    <li
                      key={r.recipe_id}
                      className="group relative rounded-xl border border-brand-200 bg-card p-4 shadow-xs transition hover:border-brand-400 hover:shadow-md"
                    >
                      <Link to={linkTarget} className="block rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card">
                        <div className="flex items-start justify-between gap-3">
                          <h3 className="font-semibold text-sm text-ink transition-colors group-hover:text-brand-700">
                            {r.title}
                          </h3>
                          <ScoreBadges
                            relevance={r.relevance_score}
                            availability={r.availability_score ?? r.coverage}
                          />
                        </div>
                        <p className="mt-1 text-[11px] text-ink-mute">
                          {totalTime > 0 && <span>⏱️ {totalTime}m</span>}
                          {r.cuisine && (
                            <span className="capitalize text-brand-700"> · {r.cuisine}</span>
                          )}
                          {r.difficulty && (
                            <span className="capitalize text-ink-mute"> · {r.difficulty}</span>
                          )}
                        </p>
                        <p className="mt-1.5 text-xs leading-relaxed text-text-muted">
                          <span className="font-semibold text-ink-soft">Why this: </span>
                          {r.reason?.trim()
                            ? r.reason
                            : matched.length > 0
                              ? `Uses ${matched.slice(0, 3).join(', ')}${matched.length > 3 ? ` and ${matched.length - 3} more` : ''} from your pantry.`
                              : 'Matched to your pantry and preferences.'}
                        </p>
                        {missing.length > 0 && (
                          <p className="mt-1 text-xs text-text-muted">
                            <span className="font-medium text-brand-700">Still need: </span>
                            {missing.join(', ')}
                          </p>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
              {allResults.length > COMPACT_COUNT && (
                <button
                  type="button"
                  onClick={() => setShowAll((v) => !v)}
                  className="mt-2 inline-flex min-h-[44px] items-center rounded px-1 text-xs font-medium text-brand-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  {showAll ? 'Show fewer' : `Show all ${allResults.length} suggestions`}
                </button>
              )}
            </div>
          )}

          {/* ─── Decision Block: slim row to the AI-generated option ─── */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-canvas px-4 py-3">
            <p className="text-xs text-text-muted">Not finding what you want?</p>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleLookIntoAiIdeas}
                className="inline-flex min-h-[44px] items-center rounded border border-line bg-card px-3 py-1.5 text-xs font-semibold text-text hover:bg-canvas transition focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                Explore AI ideas
              </button>
              <button
                type="button"
                onClick={() => handleOpenAiGenerator()}
                className="shrink-0 inline-flex min-h-[44px] items-center gap-1.5 rounded bg-ink px-3.5 py-1.5 text-xs font-semibold text-canvas transition hover:bg-terracotta focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <span>Create a recipe with AI</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── Mode 2: AI Generated Option (Using Previously Implemented AI Recommendation) ─── */}
      {!isExisting && (
        <div className="space-y-4 animate-fadeIn">
          <div className="rounded-lg border border-line bg-card p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-text">
                  New recipe ideas
                </h3>
                <p className="mt-1 text-xs text-text-muted max-w-2xl leading-relaxed">
                  Ideas based on your pantry and preferences. Choose one to create, review, and save it.
                </p>
              </div>
              <button
                type="button"
                onClick={() => switchMode('existing')}
                className="inline-flex min-h-[44px] shrink-0 items-center rounded px-1 text-xs font-medium text-terracotta hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                {pantryEmpty ? 'Back' : 'Back to pantry matches'}
              </button>
            </div>

            {/* AI Recommender Results (Using Previously Implemented Recommendation) */}
            {isLoading && (
              <div aria-busy="true" className="flex min-h-[180px] items-center gap-2 p-6 text-sm text-brand-700">
                <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" />
                <span>Finding ideas for you…</span>
              </div>
            )}

            {!isLoading && data && data.results.length > 0 && (
              <div className="mt-4 pt-4 border-t border-line">
                <label className="text-xs font-semibold text-ink-soft block mb-2.5">
                  Ideas for you:
                </label>
                <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {visibleResults.map((r) => {
                    return (
                      <li
                        key={r.recipe_id}
                        className="group relative rounded-xl border border-brand-100 bg-brand-50/30 p-4 shadow-xs transition hover:border-brand-400 hover:bg-card hover:shadow-md"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <h4 className="font-semibold text-sm text-text transition-colors group-hover:text-terracotta">
                              {r.title}
                            </h4>
                            {r.cuisine && (
                              <p className="text-[11px] capitalize text-text-muted mt-0.5">
                                {r.cuisine} cuisine
                              </p>
                            )}
                          </div>
                          <ScoreBadges
                            relevance={r.relevance_score ?? r.score}
                            availability={r.availability_score}
                          />
                        </div>

                        <p className="mt-1.5 text-xs leading-relaxed text-text-muted">
                          <span className="font-semibold text-ink-soft">Why this: </span>
                          {r.reason?.trim()
                            ? r.reason
                            : (r.matched_ingredients ?? []).length > 0
                              ? `Uses ${(r.matched_ingredients ?? []).slice(0, 3).join(', ')} from your pantry.`
                              : 'Matched to your pantry and preferences.'}
                        </p>

                        <div className="mt-3 flex justify-end border-t border-line pt-3">
                          <button
                            type="button"
                            onClick={() => handleOpenAiGenerator(r.title)}
                            className="inline-flex min-h-[44px] items-center gap-1 rounded px-1 text-xs font-semibold text-terracotta hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                          >
                            <span>Generate</span>
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
                {allResults.length > COMPACT_COUNT && (
                  <button
                    type="button"
                    onClick={() => setShowAll((v) => !v)}
                    className="mt-2 inline-flex min-h-[44px] items-center rounded px-1 text-xs font-medium text-brand-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    {showAll ? 'Show fewer' : `Show all ${allResults.length} suggestions`}
                  </button>
                )}
              </div>
            )}

            {/* Quick Inspiration Chips */}
            <div className="mt-4 pt-4 border-t border-line">
              <label className="text-xs font-semibold text-text block mb-2.5">
                More dish ideas:
              </label>
              <div className="flex flex-wrap gap-2.5">
                {aiDishSuggestions.map((dish) => (
                  <button
                    key={dish}
                    type="button"
                    onClick={() => handleOpenAiGenerator(dish)}
                    className="inline-flex min-h-[44px] items-center rounded border border-line bg-canvas px-3 py-1.5 text-xs font-medium text-text hover:border-text transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    <span>{dish}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Custom AI Prompt Form */}
            <form onSubmit={handleFormGenerate} className="mt-4 pt-4 border-t border-line flex flex-col sm:flex-row gap-2.5">
              <input
          name="custom-craving"
                type="text"
                placeholder="Or type what you feel like eating (e.g. 15-min Lemon Herb Salmon)..."
                value={customPrompt}
                onChange={(e) => setCustomPrompt(e.target.value)}
                className="flex-1 h-11 rounded border border-line bg-canvas px-3.5 text-base sm:text-sm text-text placeholder:text-text-muted focus:border-terracotta focus:outline-none"
              />
              <button
                type="submit"
                className="min-h-[44px] rounded bg-ink px-4 py-2 text-xs sm:text-sm font-semibold text-canvas hover:bg-terracotta transition-colors flex items-center justify-center shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <span>Create recipe with AI</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Autonomous AddRecipeModal instance for self-contained operation */}
      {isModalOpen && (
        <Suspense fallback={null}>
          <AddRecipeModal
            open={isModalOpen}
            onClose={() => setIsModalOpen(false)}
            initialPrompt={modalPrompt}
          />
        </Suspense>
      )}
    </section>
  );
}
