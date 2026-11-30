import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { clearGroceryCache } from '@/lib/offlineSync';
import type { AuthResponse, User } from '@/types';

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

export interface RequestDeletionInput {
  email: string;
  contactEmail: string;
  name: string;
  recipe?: string;
  deleteRecipes: boolean;
  cannotAccessEmail: boolean;
}

export interface DeletionTokenResponse {
  success: boolean;
  message: string;
  deleteAt?: string;
}

/** Locked-out account deletion request (public, no sign-in needed). */
export function useRequestDeletion() {
  return useMutation({
    mutationFn: async (
      input: RequestDeletionInput
    ): Promise<{ success: boolean; message: string }> => {
      const { data } = await api.post<{ success: boolean; message: string }>(
        '/auth/request-deletion',
        input
      );
      return data;
    },
  });
}

/** What the server returns about the request whose contact was verified. */
export interface ContactVerifyDetails {
  /** Null when the account is already gone. */
  accountEmail: string | null;
  contactEmail: string;
  status: string;
  nextStep: string;
}

/** Verify the contact email on a deletion request. */
export function useVerifyContactEmail() {
  return useMutation({
    mutationFn: async (input: {
      token: string;
    }): Promise<{ success: boolean; details?: ContactVerifyDetails }> => {
      const { data } = await api.post<{
        success: boolean;
        details?: ContactVerifyDetails;
      }>('/auth/verify-contact-email', input);
      return data;
    },
  });
}

/** Confirm a deletion request from the email-access link. */
export function useConfirmDeletion() {
  return useMutation({
    mutationFn: async (input: { token: string }): Promise<DeletionTokenResponse> => {
      const { data } = await api.post<DeletionTokenResponse>(
        '/auth/confirm-deletion',
        input
      );
      return data;
    },
  });
}

/** Approve a deletion request from the owner's review email. */
export function useApproveDeletion() {
  return useMutation({
    mutationFn: async (input: { token: string }): Promise<DeletionTokenResponse> => {
      const { data } = await api.post<DeletionTokenResponse>(
        '/auth/approve-deletion',
        input
      );
      return data;
    },
  });
}

/** Details of a lost-email deletion request, for the owner's review page. */
export interface DeletionRequestPreview {
  accountEmail: string;
  accountName: string;
  createdAt: string;
  lastSignInAt?: string;
  recipeCount: number;
  recipeTitles: string[];
  mealPlanCount: number;
  groceryListCount: number;
  pantryItemCount: number;
  claimedName: string;
  claimedRecipe?: string;
  contactEmail: string;
  /** Whether the requester proved they control the contact email. */
  contactEmailVerified?: boolean;
  deleteRecipes: boolean;
  /**
   * The signed-in account that submitted the request, when the form was
   * submitted with a session — and its email. Both absent for signed-out
   * submissions.
   */
  requesterId?: string;
  requesterEmail?: string;
  /** Abuse flags this requester earned before this request. */
  priorFlags?: number;
  /** Deletion requests this contact email submitted before this one. */
  priorRequests?: number;
  /** Live policy values, so the page never hardcodes a day count. */
  graceDays: number;
  tokenTtlDays: number;
  flagThreshold: number;
  suspensionDays: number;
}

export interface DeletionRequestPreviewResponse {
  success: boolean;
  request: DeletionRequestPreview;
}

/** Load a deletion request's details for review — nothing is decided yet. */
export function useDeletionRequestPreview() {
  return useMutation({
    mutationFn: async (
      input: { token: string }
    ): Promise<DeletionRequestPreviewResponse> => {
      const { data } = await api.post<DeletionRequestPreviewResponse>(
        '/auth/deletion-request-preview',
        input
      );
      return data;
    },
  });
}

/** Decline a deletion request from the owner's review page. */
export function useRejectDeletion() {
  return useMutation({
    mutationFn: async (input: { token: string }): Promise<DeletionTokenResponse> => {
      const { data } = await api.post<DeletionTokenResponse>(
        '/auth/reject-deletion',
        input
      );
      return data;
    },
  });
}

export interface FlagDeletionResponse {
  success: boolean;
  message: string;
  /** True when this flag suspended the requester's account. */
  suspended?: boolean;
  /** Live policy values, for the suspension outcome text. */
  flagThreshold?: number;
  suspensionDays?: number;
}

/** Flag a deletion request as abuse from the owner's review page. */
export function useFlagDeletion() {
  return useMutation({
    mutationFn: async (input: { token: string }): Promise<FlagDeletionResponse> => {
      const { data } = await api.post<FlagDeletionResponse>(
        '/auth/flag-deletion',
        input
      );
      return data;
    },
  });
}

/** Details of a lost-email deletion request, for the victim's report page.
 * Same shape as the owner's review — the victim sees their own account
 * before deciding whether to report the request as false. */
export type ReportDeletionPreview = DeletionRequestPreview;

export interface ReportDeletionPreviewResponse {
  success: boolean;
  request: ReportDeletionPreview;
}

/** Load a deletion request's details for the victim's report page — nothing
 * is decided yet. */
export function useReportDeletionPreview() {
  return useMutation({
    mutationFn: async (
      input: { token: string }
    ): Promise<ReportDeletionPreviewResponse> => {
      const { data } = await api.post<ReportDeletionPreviewResponse>(
        '/auth/deletion-report-preview',
        input
      );
      return data;
    },
  });
}

export interface ReportDeletionResponse {
  success: boolean;
  message: string;
  /** True when this report suspended the requester's account. */
  suspended?: boolean;
  /** Live policy values, for the suspension outcome text. */
  flagThreshold?: number;
  suspensionDays?: number;
}

/** Report a deletion request as false from the victim's report page. */
export function useReportDeletion() {
  return useMutation({
    mutationFn: async (input: { token: string }): Promise<ReportDeletionResponse> => {
      const { data } = await api.post<ReportDeletionResponse>(
        '/auth/report-deletion',
        input
      );
      return data;
    },
  });
}

/** The day values the public deletion pages promise. Public — the
 * numbers are already disclosed in the deletion emails. */
export interface DeletionPolicy {
  graceDays: number;
  tokenTtlDays: number;
}

/** Read the public deletion-policy day values for the request page. */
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

export function useMe() {
  const setUser = useAuthStore((s) => s.setUser);
  return useQuery({
    queryKey: ['me'],
    // Always re-validate the session on app load: the httpOnly cookie is
    // sent automatically, and a 200 restores the user even when local state
    // was cleared (e.g. by a transient 401). A 401 just means guest — the
    // api interceptor only clears local state, it never deletes the cookie,
    // so a later reload can still restore the session. No retry: a guest's
    // 401 is the expected answer, not a failure worth repeating.
    retry: false,
    queryFn: async (): Promise<User> => {
      const { data } = await api.get<{ user: User }>('/auth/me');
      setUser(data.user);
      return data.user;
    },
    staleTime: 5 * 60_000,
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
    // Drop every cached grocery list so a cached copy from this account can
    // never be served to the next account (or a guest) on this browser.
    // The offline queue is NOT cleared: unsynced edits must survive sign-out.
    clearGroceryCache();
  };
}
