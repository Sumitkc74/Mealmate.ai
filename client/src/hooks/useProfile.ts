import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { MeResponse, PantryItem, User, CookingHistoryEntry } from '@/types';

interface UpdateProfileInput {
  name?: string;
  pantry?: PantryItem[];
  cookingHistory?: CookingHistoryEntry[];
  dietaryPreferences?: string[];
  allergies?: string[];
  dismissedHints?: string[];
  householdSize?: number | null;
}

/**
 * Optimistic-concurrency precondition for PATCH /auth/me: the profile
 * payload already carries `updatedAt` (and may carry `version`), so send
 * what this tab based its edit on. If the server enforces it, a stale
 * tab gets a 409 instead of silently overwriting a newer profile
 * (lost update); if it does not enforce it yet, the extra field is
 * ignored by the current schema — see report note for the server side.
 */
export function profilePrecondition(
  user: User | null | undefined
): { expectedUpdatedAt?: string; expectedVersion?: number | string } {
  if (!user) return {};
  return {
    ...(user.updatedAt ? { expectedUpdatedAt: user.updatedAt } : {}),
    ...(user.version !== undefined ? { expectedVersion: user.version } : {}),
  };
}

function isConflict(err: unknown): boolean {
  return (
    (err as { response?: { status?: unknown } } | null)?.response?.status === 409
  );
}

/**
 * Inputs that can be safely retried once after a 409 refetch: a name
 * change (scalar, last-writer-wins is the user's intent) and dismissed
 * hints (union-merged with the fresh copy). Whole-array replacements
 * (pantry, allergies, dietary, history) are NOT retried: re-sending the
 * stale array would recreate the lost update the 409 just prevented.
 * Those surface the error with the fresh profile adopted, so the UI
 * shows current state and the user re-applies their edit.
 */
function retryableAfterConflict(
  input: UpdateProfileInput,
  fresh: User
): UpdateProfileInput | null {
  const keys = Object.keys(input);
  if (!keys.every((k) => k === 'name' || k === 'dismissedHints' || k === 'householdSize')) return null;
  const next: UpdateProfileInput = { ...input };
  if (input.dismissedHints) {
    next.dismissedHints = [
      ...new Set([...(fresh.dismissedHints ?? []), ...input.dismissedHints]),
    ];
  }
  return next;
}

export function useUpdateProfile() {
  const setUser = useAuthStore((s) => s.setUser);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: UpdateProfileInput): Promise<User> => {
      const startUser = useAuthStore.getState().user;
      try {
        const { data } = await api.patch<{ user: User }>('/auth/me', {
          ...input,
          ...profilePrecondition(startUser),
        });
        return data.user;
      } catch (err) {
        if (!isConflict(err) || !startUser) throw err;
        // Refetch the current profile; adopt it only if it is still
        // the same account this edit started as.
        const { data: me } = await api.get<MeResponse>('/auth/me');
        if (!me.user || me.user.id !== startUser.id) throw err;
        if (useAuthStore.getState().user?.id === startUser.id) {
          setUser(me.user);
        }
        const retry = retryableAfterConflict(input, me.user);
        if (!retry) throw err;
        const { data } = await api.patch<{ user: User }>('/auth/me', {
          ...retry,
          ...profilePrecondition(me.user),
        });
        return data.user;
      }
    },
    onMutate: () => ({ userId: useAuthStore.getState().user?.id }),
    onSuccess: (user, _vars, context) => {
      // Do not adopt the result if the account switched mid-flight.
      if (useAuthStore.getState().user?.id !== context?.userId) return;
      if (user.id !== context?.userId) return;
      setUser(user);
      // Keep the ['me'] cache shape ({ user, scheduledDeletion }): a
      // bare user here would drop the scheduled deletion the banner
      // reads until the next refetch.
      const prev = qc.getQueryData<MeResponse>(['me']);
      qc.setQueryData<MeResponse>(['me'], {
        user,
        scheduledDeletion: prev?.scheduledDeletion ?? null,
      });
    },
  });
}
