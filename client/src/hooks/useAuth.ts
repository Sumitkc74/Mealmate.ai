import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { clearGroceryCache } from '@/lib/offlineSync';
import { clearAccountQueryCache } from '@/lib/accountScope';
import { disconnectRealtimeSocket } from '@/lib/realtime';
import type { AuthResponse, MeResponse } from '@/types';

interface LoginInput {
  email: string;
  password: string;
}

interface RegisterInput {
  name: string;
  email: string;
  password: string;
  termsAccepted?: boolean;
  dietaryConsent?: boolean;
  marketingOptIn?: boolean;
}

export function useLogin() {
  const setAuth = useAuthStore((s) => s.setAuth);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: LoginInput): Promise<AuthResponse> => {
      const { data } = await api.post<AuthResponse>('/auth/login', input);
      return data;
    },
    onSuccess: (data) => {
      // Drop every cached query/grocery list from the previous identity
      // (guest or another account) before the new user lands, so nothing
      // from the old identity is served to this account. The offline
      // queue is retained, scoped to its owning account.
      clearAccountQueryCache(queryClient);
      clearGroceryCache();
      disconnectRealtimeSocket();
      setAuth(data);
      queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function useRegister() {
  const setAuth = useAuthStore((s) => s.setAuth);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: RegisterInput): Promise<AuthResponse> => {
      const { data } = await api.post<AuthResponse>('/auth/register', input);
      return data;
    },
    onSuccess: (data) => {
      // Drop every cached query/grocery list from the previous identity
      // (guest or another account) before the new user lands, so nothing
      // from the old identity is served to this account. The offline
      // queue is retained, scoped to its owning account.
      clearAccountQueryCache(queryClient);
      clearGroceryCache();
      disconnectRealtimeSocket();
      setAuth(data);
      queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function useForgotPassword() {
  return useMutation({
    mutationFn: async (input: { email: string }): Promise<{ success: boolean; message: string }> => {
      const { data } = await api.post<{ success: boolean; message: string }>(
        '/auth/forgot-password',
        input
      );
      return data;
    },
  });
}

export function useResetPassword() {
  return useMutation({
    mutationFn: async (input: {
      token: string;
      password: string;
    }): Promise<{ success: boolean; message: string }> => {
      const { data } = await api.post<{ success: boolean; message: string }>(
        '/auth/reset-password',
        input
      );
      return data;
    },
  });
}

/** The grace period the delete page promises. Public — the number is
 * already disclosed in the deletion emails. */
export interface DeletionPolicy {
  graceDays: number;
}

/** Read the public deletion-policy grace period for the delete page. */
export function useDeletionPolicy() {
  return useQuery({
    queryKey: ['deletion-policy'],
    queryFn: async (): Promise<DeletionPolicy> => {
      const { data } = await api.get<{ policy: DeletionPolicy }>(
        '/auth/deletion-policy'
      );
      return data.policy;
    },
    retry: false,
    staleTime: 5 * 60_000,
  });
}

/** A scheduled self-deletion, as GET /auth/me reports it. Re-exported
 * from the shared types so the store and the banner use one shape. */
export type { ScheduledDeletion } from '@/types';
export type { MeResponse } from '@/types';

export function useMe() {
  const setUser = useAuthStore((s) => s.setUser);
  const setScheduledDeletion = useAuthStore((s) => s.setScheduledDeletion);
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ['me'],
    // Always re-validate the session on app load: the httpOnly cookie is
    // sent automatically, and a 200 restores the user even when local state
    // was cleared (e.g. by a transient 401). A 401 just means guest — the
    // api interceptor only clears local state, it never deletes the cookie,
    // so a later reload can still restore the session. No retry: a guest's
    // 401 is the expected answer, not a failure worth repeating.
    retry: false,
    queryFn: async (): Promise<MeResponse> => {
      const { data } = await api.get<MeResponse>('/auth/me');
      // The cookie may hold a different account than this tab shows
      // (switched in another tab, or restored after sign-out): drop the
      // previous identity's caches before adopting the fetched user.
      // Keep ['me'] itself — this fetch is resolving it.
      if ((useAuthStore.getState().user?.id ?? null) !== (data.user?.id ?? null)) {
        clearAccountQueryCache(queryClient, { keepMe: true });
        clearGroceryCache();
        disconnectRealtimeSocket();
      }
      setUser(data.user);
      setScheduledDeletion(data.scheduledDeletion);
      return data;
    },
    staleTime: 5 * 60_000,
  });
}

/**
 * Recover the caller's own scheduled deletion (the Recover button in the
 * banner and on the Privacy page). Invalidates ['me'] so the banner
 * disappears and the Privacy page updates.
 */
export function useCancelOwnDeletion() {
  const setScheduledDeletion = useAuthStore((s) => s.setScheduledDeletion);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<{ success: boolean; message: string }> => {
      const { data } = await api.post<{ success: boolean; message: string }>(
        '/auth/cancel-deletion'
      );
      return data;
    },
    onSuccess: () => {
      setScheduledDeletion(null);
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
}

export function useLogout() {
  const logout = useAuthStore((s) => s.logout);
  const queryClient = useQueryClient();
  return async () => {
    // Await the server logout (which clears the httpOnly cookie) BEFORE
    // clearing local state and the query cache. Previously the POST was
    // fire-and-forget, so the useMe refetch triggered by queryClient.clear()
    // could run while the cookie was still valid, and a 200 would restore
    // the user right after sign-out (seen live: an SPA navigation after
    // sign-out resurrected the session; a second sign-out + full load was
    // needed to show the guest state).
    try {
      await api.post('/auth/logout');
    } catch {
      // Local state is cleared regardless: a failed logout call must not
      // leave the user stuck signed in.
    }
    logout();
    queryClient.clear();
    disconnectRealtimeSocket();
    // Drop every cached grocery list so a cached copy from this account can
    // never be served to the next account (or a guest) on this browser.
    // The offline queue is NOT cleared: unsynced edits must survive sign-out.
    clearGroceryCache();
  };
}
