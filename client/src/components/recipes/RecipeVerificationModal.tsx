import type { VerifyRecipeResponse } from '@/hooks/useRecipes';
import { Button } from '@/components/ui/Button';

interface RecipeVerificationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirmPublish: () => void;
  confirmLabel?: string;
  isLoading: boolean;
  verification: VerifyRecipeResponse | null;
  recipeTitle?: string;
}

export function RecipeVerificationModal({
  isOpen,
  onClose,
  onConfirmPublish,
  confirmLabel,
  isLoading,
  verification,
  recipeTitle,
}: RecipeVerificationModalProps) {
  if (!isOpen) return null;

  const isVerified = verification?.verdict === 'verified' || (verification?.score ?? 0) >= 80;
  const isRejected = verification?.verdict === 'rejected';
  const isReview = verification?.verdict === 'needs_review';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="verification-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/50"
    >
      <div className="relative w-full max-w-lg rounded-lg bg-card p-5 border sm:p-6 border-line max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line pb-4">
          <div>
            <h2 id="verification-modal-title" className="font-serif text-lg font-bold text-text">
              AI recipe check
            </h2>
            {recipeTitle && (
              <p className="text-xs text-text-muted truncate max-w-xs mt-0.5">
                {recipeTitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-text-muted hover:text-text font-mono text-xs"
            aria-label="Close AI recipe check"
          >
            Close
          </button>
        </div>

        {/* Content */}
        <div className="py-5">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center py-10 space-y-4 text-center">
              <div className="w-8 h-8 rounded border-2 border-line border-t-terracotta animate-spin" />
              <div>
                <p className="font-semibold text-text text-sm">
                  Checking this recipe with AI...
                </p>
                <p className="text-xs text-text-muted mt-1 max-w-xs">
                  Checking the ingredients, amounts, steps, and allergens.
                </p>
              </div>
            </div>
          ) : verification ? (
            <div className="space-y-4">
              {/* Verdict Banner */}
              <div
                className={`rounded border p-4 flex items-start gap-3 ${
                  isVerified
                    ? 'bg-canvas border-line text-text'
                    : isRejected
                    ? 'bg-canvas border-terracotta text-text'
                    : 'bg-canvas border-line text-text'
                }`}
              >
                <div className="flex-1">
                  <div className="flex items-center justify-between">
                    <h3 className="font-bold text-sm">
                      {isVerified
                        ? 'Looks good'
                        : isRejected
                        ? 'Please check these issues'
                        : 'Please review'}
                    </h3>
                    <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded border border-line bg-card">
                      Score: {verification.score}/100
                    </span>
                  </div>
                  <p className="text-xs mt-1 leading-relaxed text-text-muted">
                    {verification.summary}
                  </p>
                </div>
              </div>

              {/* Detected Allergens */}
              {verification.detected_allergens && verification.detected_allergens.length > 0 && (
                <div className="rounded border border-line p-4 bg-canvas">
                  <h4 className="text-xs font-mono uppercase tracking-wider text-text-muted mb-2">
                    Allergens found
                  </h4>
                  <div className="flex flex-wrap gap-2">
                    {verification.detected_allergens.map((allergen) => (
                      <span
                        key={allergen}
                        className="rounded bg-card text-text px-2 py-0.5 text-xs font-mono border border-line capitalize"
                      >
                        {allergen}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Issues List */}
              {verification.issues && verification.issues.length > 0 && (
                <div className="space-y-2.5">
                  <h4 className="text-xs font-mono uppercase tracking-wider text-text-muted">
                    Things to check ({verification.issues.length})
                  </h4>
                  <div className="space-y-2.5 max-h-48 overflow-y-auto pr-1.5">
                    {verification.issues.map((issue, idx) => (
                      <div
                        key={idx}
                        className="rounded p-3.5 text-xs border border-line bg-canvas flex items-start gap-2.5"
                      >
                        <span className="font-mono text-[10px] uppercase shrink-0 mt-0.5 px-1 py-0.5 rounded border border-line bg-card text-text-muted">
                          {issue.category}
                        </span>
                        <span className="flex-1 leading-snug text-text">{issue.message}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Suggestions */}
              {verification.suggestions && verification.suggestions.length > 0 && (
                <div className="rounded border border-line p-4 bg-canvas">
                  <h4 className="text-xs font-mono uppercase tracking-wider text-text-muted mb-1.5">
                    Suggestions
                  </h4>
                  <ul className="list-disc list-inside space-y-1 text-xs text-text-muted">
                    {verification.suggestions.map((sug, idx) => (
                      <li key={idx}>{sug}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Publish-anyway tag notice */}
              {isReview && (
                <div className="rounded border border-line p-4 bg-canvas">
                  <p className="text-xs text-text-muted leading-relaxed">
                    Publishing anyway will add a{' '}
                    <span className="font-mono font-semibold text-text">needs-review</span>{' '}
                    tag to this recipe, so other users know it didn&apos;t fully pass
                    the AI check. Fix the points above and check again to remove it.
                  </p>
                </div>
              )}
            </div>
          ) : (
            <p className="text-center text-sm text-text-muted py-6">
              No AI check results yet.
            </p>
          )}
        </div>

        {/* Footer Actions */}
        <div className="border-t border-line pt-4 flex items-center justify-end gap-2.5">
          <Button type="button" variant="secondary" onClick={onClose} size="sm">
            {isRejected ? 'Close & Edit' : 'Edit Recipe'}
          </Button>

          {!isRejected && (
            <Button
              type="button"
              onClick={onConfirmPublish}
              disabled={isLoading || !verification}
              size="sm"
              className="bg-ink hover:bg-terracotta text-canvas"
            >
              {confirmLabel ?? (isReview ? 'Publish Anyway' : 'Confirm & Publish')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
