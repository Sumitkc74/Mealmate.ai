import { useState } from 'react';
import { useAuthStore } from '@/stores/authStore';
import { useUpdateProfile } from '@/hooks/useProfile';

/**
 * First-time hint state, keyed by a stable hint id. The hint shows until
 * the user dismisses it; the dismissal is stored on the account (PATCH
 * /auth/me) so it stays hidden on every browser and device afterwards.
 * Guests have no account, so closing only hides it for the session.
 * A failed PATCH brings the hint back.
 */
export function useDismissibleHint(key: string) {
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();
  const [localDismissed, setLocalDismissed] = useState(false);

  const dismissed =
    localDismissed || (user?.dismissedHints ?? []).includes(key);

  function dismiss() {
    setLocalDismissed(true);
    if (user) {
      const next = [...(user.dismissedHints ?? []), key];
      updateProfile.mutate(
        { dismissedHints: next },
        { onError: () => setLocalDismissed(false) }
      );
    }
  }

  return { visible: !dismissed, dismiss };
}
