import { useState } from 'react';
import { useAuthStore } from '@/stores/authStore';
import { useCancelOwnDeletion } from '@/hooks/useAuth';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { extractErrorMessage } from '@/lib/api';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

/**
 * App-wide banner shown whenever the signed-in account has a scheduled
 * deletion (GET /auth/me reports it). The owner signed in, so the app
 * asks first instead of assuming: recover the account, or keep the
 * deletion scheduled.
 *
 * "Keep deletion scheduled" dismisses for this session only — the banner
 * shows again on the next sign-in. Recovering cancels the deletion and
 * the banner disappears for good (with a success notice).
 */
const DISMISSED_KEY = 'mealmate.deletionBannerDismissed';

export function ScheduledDeletionBanner() {
  const scheduledDeletion = useAuthStore((s) => s.scheduledDeletion);
  const cancelDeletion = useCancelOwnDeletion();
  // Session-scoped: dismissing on one page hides it on every page
  // until the next sign-in (the layout remounts between routes).
  const [dismissed, setDismissed] = useState(
    () => sessionStorage.getItem(DISMISSED_KEY) === '1'
  );
  const [recovered, setRecovered] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (recovered) {
    return (
      <Alert variant="success" className="mb-4">
        Your account has been recovered — the scheduled deletion was
        cancelled. Nothing will be deleted.
      </Alert>
    );
  }

  if (!scheduledDeletion || dismissed) return null;

  async function handleRecover() {
    setError(null);
    try {
      await cancelDeletion.mutateAsync();
      setRecovered(true);
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not recover your account. Please try again.'));
    }
  }

  return (
    <Alert variant="warning" className="mb-4">
      <div className="space-y-3">
        <p>
          Your account was requested for deletion on{' '}
          {formatDate(scheduledDeletion.requestedAt)} and will be permanently
          deleted on {formatDate(scheduledDeletion.deleteAt)}. Would you like
          to recover it?
        </p>
        {error && (
          <p role="alert" className="text-sm font-medium">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            loading={cancelDeletion.isPending}
            onClick={handleRecover}
          >
            Recover my account
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => { sessionStorage.setItem(DISMISSED_KEY, '1'); setDismissed(true); }}
          >
            Keep deletion scheduled
          </Button>
        </div>
      </div>
    </Alert>
  );
}
