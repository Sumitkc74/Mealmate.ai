import { useState } from 'react';
import { AdminNav } from '@/components/admin/AdminNav';
import { Link, Navigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import {
  RECIPE_SUGGESTION_STATUSES,
  useApplyRecipeSuggestion,
  useDiscardRecipeSuggestion,
  useRecipeSuggestions,
  type RecipeSuggestionItem,
} from '@/hooks/useRecipeSuggestions';
import { useAuthStore } from '@/stores/authStore';
import { extractErrorMessage } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

const STATUS_LABELS: Record<string, string> = {
  pending: 'Pending',
  applied: 'Applied',
  discarded: 'Discarded',
};

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

/**
 * Admin-only recipe-suggestion list. Duplicate submissions and
 * regular users' edits land here; the admin either applies one
 * (copying its fields, title included, onto the existing recipe,
 * which keeps its slug and id) or discards it. Either decision is
 * terminal and needs an explicit confirm step.
 *
 * Guard mirrors the other admin pages: a signed-out visitor goes to
 * sign in, and a signed-in non-admin is told the page needs the admin
 * account.
 */
export function AdminRecipeSuggestionsPage() {
  usePageMetadata({
    title: 'Recipe suggestions | MealMate',
    description: 'Admin review of recipe edit suggestions and duplicate submissions.',
  });

  const user = useAuthStore((s) => s.user);
  const [statusFilter, setStatusFilter] = useState<string>('pending');
  const suggestionsQuery = useRecipeSuggestions(statusFilter || undefined);
  const applySuggestion = useApplyRecipeSuggestion();
  const discardSuggestion = useDiscardRecipeSuggestion();
  const [confirmingApply, setConfirmingApply] = useState<string | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (!user) {
    return (
      <Navigate to="/login" replace state={{ from: '/admin/recipe-suggestions' }} />
    );
  }

  if (user.role !== 'admin') {
    return (
      <div className="mx-auto mt-10 w-full max-w-md">
        <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
          <p className="mm-eyebrow">Admin</p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
            Recipe suggestions
          </h1>
          <Alert variant="error" className="mt-6">
            You&apos;re signed in, but the recipe-suggestion list needs the
            admin account. Sign in as the admin account.
          </Alert>
          <Link
            to="/login?returnTo=%2Fadmin%2Frecipe-suggestions"
            className="mt-4 block w-full rounded-xl bg-brand-700 px-4 py-2.5 text-center text-sm font-semibold text-white hover:bg-brand-800"
          >
            Sign in as admin
          </Link>
        </div>
      </div>
    );
  }

  async function confirmApply(item: RecipeSuggestionItem) {
    setActionError(null);
    setNotice(null);
    try {
      await applySuggestion.mutateAsync(item.id);
      setConfirmingApply(null);
      setNotice(
        `Applied — "${item.suggestion.title}" now carries the suggested content.`
      );
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not apply the suggestion.')
      );
    }
  }

  async function confirmDiscard(item: RecipeSuggestionItem) {
    setActionError(null);
    setNotice(null);
    try {
      await discardSuggestion.mutateAsync(item.id);
      setConfirmingDiscard(null);
      setNotice(`Discarded the suggestion for "${item.suggestion.title}".`);
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not discard the suggestion.')
      );
    }
  }

  const suggestions = suggestionsQuery.data ?? [];

  return (
    <div className="mx-auto mt-6 w-full max-w-4xl">
      <AdminNav />
      <div className="rounded-2xl border border-line bg-card p-5 shadow-soft sm:p-8">
        <p className="mm-eyebrow">Admin</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Recipe suggestions
        </h1>
        <p className="mt-2 text-sm text-ink-soft">
          Edit suggestions and duplicate submissions held for your
          decision. Applying one copies its title, ingredients,
          instructions and details onto the existing recipe.
        </p>

        <div className="mt-6 sm:w-56">
          <label
            htmlFor="status-filter"
            className="block text-sm font-medium text-ink"
          >
            Status
          </label>
          <select
            id="status-filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="mt-1 h-11 w-full rounded-xl border border-line bg-canvas px-3 text-base text-ink sm:text-sm"
          >
            <option value="">All statuses</option>
            {RECIPE_SUGGESTION_STATUSES.map((status) => (
              <option key={status} value={status}>
                {statusLabel(status)}
              </option>
            ))}
          </select>
        </div>

        {suggestionsQuery.isPending ? (
          <p className="mt-6 text-sm text-ink-soft">Loading…</p>
        ) : suggestionsQuery.isError ? (
          <Alert variant="error" className="mt-6">
            Could not load recipe suggestions. Please try again.
          </Alert>
        ) : (
          <>
            {notice && (
              <Alert variant="success" className="mt-6">
                {notice}
              </Alert>
            )}
            {actionError && (
              <Alert variant="error" className="mt-6">
                {actionError}
              </Alert>
            )}

            {suggestions.length === 0 ? (
              <p className="mt-6 text-sm text-ink-soft">
                {statusFilter
                  ? 'No suggestions with this status.'
                  : 'No recipe suggestions yet.'}
              </p>
            ) : (
              <ul className="mt-6 flex flex-col gap-3">
                {suggestions.map((item) => (
                  <li
                    key={item.id}
                    className="rounded-xl border border-line bg-canvas-soft px-4 py-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-ink">
                          {item.suggestion.title}
                        </p>
                        <p className="mt-0.5 text-sm text-ink-soft">
                          {statusLabel(item.status)} · suggested{' '}
                          {formatDate(item.createdAt)}
                          {item.suggestedBy
                            ? ` by ${item.suggestedBy.name} (${item.suggestedBy.email})`
                            : ''}
                        </p>
                        <p className="mt-0.5 text-sm text-ink-soft">
                          For{' '}
                          {item.targetRecipe ? (
                            <Link
                              to={`/recipes/${item.targetRecipe._id}`}
                              className="font-semibold text-brand-700 hover:underline"
                            >
                              {item.targetRecipe.title}
                            </Link>
                          ) : (
                            'a recipe that has since been deleted'
                          )}
                        </p>
                        {item.status === 'pending' && item.stale && (
                          <p className="mt-1 text-sm font-medium text-amber-700">
                            Stale — the recipe has changed since this was
                            suggested, so it cannot be applied.
                          </p>
                        )}
                      </div>
                      {item.status === 'pending' && (
                        <div className="flex flex-wrap items-center gap-2">
                          {confirmingApply === item.id ? (
                            <>
                              <Button
                                size="sm"
                                loading={applySuggestion.isPending}
                                onClick={() => void confirmApply(item)}
                              >
                                Confirm apply
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => setConfirmingApply(null)}
                              >
                                Cancel
                              </Button>
                            </>
                          ) : confirmingDiscard === item.id ? (
                            <>
                              <Button
                                size="sm"
                                loading={discardSuggestion.isPending}
                                onClick={() => void confirmDiscard(item)}
                              >
                                Confirm discard
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => setConfirmingDiscard(null)}
                              >
                                Cancel
                              </Button>
                            </>
                          ) : (
                            <>
                              {!item.targetDeleted && !item.stale && (
                                <Button
                                  size="sm"
                                  onClick={() => {
                                    setActionError(null);
                                    setNotice(null);
                                    setConfirmingApply(item.id);
                                  }}
                                >
                                  Apply
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  setActionError(null);
                                  setNotice(null);
                                  setConfirmingDiscard(item.id);
                                }}
                              >
                                Discard
                              </Button>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {confirmingApply === item.id && (
                      <p className="mt-2 text-sm text-ink-soft">
                        Apply this version onto{' '}
                        {item.targetRecipe?.title ?? 'the existing recipe'}?
                        Its title, ingredients, instructions and details
                        replace what is there.
                      </p>
                    )}
                    {confirmingDiscard === item.id && (
                      <p className="mt-2 text-sm text-ink-soft">
                        Discard this suggestion? The existing recipe is left
                        untouched.
                      </p>
                    )}
                    {item.targetDeleted && item.status === 'pending' && (
                      <p className="mt-2 text-sm text-ink-soft">
                        The recipe this was for no longer exists, so it can
                        only be discarded.
                      </p>
                    )}

                    <div className="mt-3 border-t border-line pt-3 text-sm text-ink-soft">
                      <p>
                        {item.suggestion.prepTime + item.suggestion.cookTime}
                        {' min · '}
                        {item.suggestion.cuisine ?? 'no cuisine'}
                        {' · '}
                        {item.suggestion.difficulty}
                        {' · '}
                        {item.suggestion.servings} servings
                      </p>
                      {item.suggestion.description && (
                        <p className="mt-1">{item.suggestion.description}</p>
                      )}
                      <p className="mt-2 font-medium text-ink">Ingredients</p>
                      <ul className="mt-1 list-disc pl-5">
                        {item.suggestion.ingredients.map((ing, i) => (
                          <li key={i}>
                            {ing.name}
                            {ing.quantity !== undefined ? ` — ${ing.quantity}` : ''}
                            {ing.unit ? ` ${ing.unit}` : ''}
                          </li>
                        ))}
                      </ul>
                      <p className="mt-2 font-medium text-ink">Instructions</p>
                      <ol className="mt-1 list-decimal pl-5">
                        {item.suggestion.instructions.map((step, i) => (
                          <li key={i}>{step}</li>
                        ))}
                      </ol>
                      {item.suggestion.tags.length > 0 && (
                        <p className="mt-2">
                          Tags: {item.suggestion.tags.join(', ')}
                        </p>
                      )}
                      {item.suggestion.imageUrl && (
                        <p className="mt-1 break-all">
                          Image:{' '}
                          <a
                            href={item.suggestion.imageUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-brand-700 hover:underline"
                          >
                            {item.suggestion.imageUrl}
                          </a>
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}
